import test from "node:test";
import assert from "node:assert/strict";
import { validateWidgetSettings } from "../../web/src/widget.js";
import { dispatchWidget, verifyWidgetIdentity, widgetProofDeadline } from "../widget.js";

test("Widget forwards canonical contacts and CAPTCHA on a single fixed transport", async () => {
  for (const identifier of ["+916000000081", "customer@example.invalid"]) {
    const client = { captcha: "fixture", tokenAuth: "fixture" };
    let calls = 0;
    const id = await dispatchWidget(identifier, client, async (url, options) => {
      calls++;
      assert.equal(url, "https://control.msg91.com/api/v5/widget/sendOtp");
      assert.equal(options.redirect, "error");
      const body = JSON.parse(options.body);
      assert.equal(body.identifier, identifier.replace(/^\+/, ""));
      assert.equal(body.token, client.captcha);
      return Response.json({ type: "success", message: "request-id" });
    });
    assert.equal(id, "request-id");
    assert.equal(calls, 1);
  }
});

test("provider rejection, malformed responses and non-mobile identities fail closed", async () => {
  for (const body of [null, { type: "error", message: "916000000081" },
    { type: "success", message: "test@example.invalid" }, { type: "success", message: 916000000081 }]) {
    await assert.rejects(verifyWidgetIdentity("test.payload.signature", "+916000000081", "fixture",
      async () => Response.json(body)), { status: 401 });
  }
});

test("Widget rejects incompatible code lengths and retry delays reported by the SDK", () => {
  validateWidgetSettings({ otpLength: "6", retryTime: 30 });
  assert.throws(() => validateWidgetSettings({ otpLength: 4 }), /unavailable/);
  assert.throws(() => validateWidgetSettings({ retryTime: 25 }), /unavailable/);
});

test("Widget waits for a real same-origin CAPTCHA document before loading the SDK", async t => {
  const { openWidget } = await import("../../web/src/widget.js");
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../../web/public/captcha-frame.html", import.meta.url), "utf8");
  const origin = "https://trimtime.pages.dev";
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  t.after(() => {
    for (const key of ["document", "location"]) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });
  globalThis.location = new URL(origin);
  let loaded = false, scripts = 0, removed = 0;
  globalThis.document = {
    createElement: () => ({
      remove() { removed++; },
      contentWindow: { location: new URL("about:blank") },
      contentDocument: {
        getElementById: id => loaded && html.includes('id="' + id + '"'),
        createElement: () => ({}),
        head: { append(script) { scripts++; script.onerror(); } },
      },
    }),
    body: { append(frame) {
      assert.equal(frame.src, "/captcha-frame.html");
      assert.equal(frame.hidden, true);
      frame.contentWindow.location = new URL(frame.src, origin);
      queueMicrotask(() => frame.onload());
    } },
  };
  await assert.rejects(openWidget("fixture"), /unavailable/);
  assert.equal(scripts, 0);
  loaded = true;
  await assert.rejects(openWidget("fixture"), /unavailable/);
  assert.equal(scripts, 2);
  assert.equal(removed, 3);
});

test("Widget recognizes SDK request ID variants without repeating sends", async () => {
  for (const key of ["request_id", "requestId", "reqId"]) {
    const id = "fixture-request";
    for (const fields of [{ [key]: id }, { data: { [key]: id } }]) {
      let calls = 0;
      assert.equal(await dispatchWidget("test@example.invalid", {}, async () => {
        calls++;
        return Response.json({ type: "success", ...fields });
      }), id);
      assert.equal(calls, 1);
    }
  }
});

test("Widget failure diagnostics never include provider or customer values", async t => {
  const log = t.mock.method(console, "warn", () => {});
  for (const [reason, status, response] of [
    ["captcha_rejected", 200, () => Response.json({ type: "error", message: "Invalid Captcha Token private" })],
    ["auth_rejected", 403, () => Response.json({ error: "Invalid Auth Value private" }, { status: 403 })],
    ["invalid_response", 502, () => new Response("private", { status: 502 })],
    ["timeout", 0, () => { throw new DOMException("private", "TimeoutError"); }],
    ["transport", 0, () => { throw new Error("private"); }],
    ["conflicting_ids", 200, () => Response.json({ type: "success", reqId: "private1", requestId: "private2" })],
    ["invalid_request_id", 200, () => Response.json({ type: "success", message: "private value" })],
  ]) {
    const index = log.mock.callCount();
    await assert.rejects(dispatchWidget("private@example.invalid", { tokenAuth: "private", captcha: "private" }, response), { status: 503 });
    assert.equal(log.mock.callCount(), index + 1);
    assert.deepEqual(log.mock.calls[index].arguments, ["MSG91 widget", { action: "sendOtp", status, reason }]);
  }
});

test("only allowlisted symbolic error codes reach widget diagnostics", async t => {
  const log = t.mock.method(console, "warn", () => {});
  const contact = "synthetic@example.invalid";
  const secrets = { tokenAuth: "fixture-key", captcha: "fixture-captcha" };
  for (const code of ["INVALID_CAPTCHA_TOKEN", "123456", 123456, contact, "+916000000081",
    secrets.tokenAuth, secrets.captcha, "INVALID_CAPTCHA_TOKEN\nprivate"]) {
    const response = () => Response.json({ type: "error", error: { code }, data: secrets, message: contact });
    await assert.rejects(dispatchWidget(contact, secrets, response), { status: 503 });
    const expected = code === "INVALID_CAPTCHA_TOKEN"
      ? { reason: "captcha_rejected", providerCode: "INVALID_CAPTCHA_TOKEN" }
      : { reason: "unexpected_response" };
    assert.deepEqual(log.mock.calls.at(-1).arguments,
      ["MSG91 widget", { action: "sendOtp", status: 200, ...expected }]);
  }
  assert.equal(log.mock.callCount(), 8);
});

test("Widget rejects conflicting top-level and nested request IDs", async t => {
  t.mock.method(console, "warn", () => {});
  await assert.rejects(dispatchWidget("synthetic@example.invalid", {}, async () =>
    Response.json({ type: "success", requestId: "request-first", data: { reqId: "request-second" } })),
  { status: 503 });
});

test("browser SDK owns send and verification in one frame, with no automatic retries", async () => {
  const { browserSession } = await import("../../web/src/widget.js");
  for (const contact of ["+916000000081", "test@example.invalid"]) {
    const frame = { isConnected: true, remove() { this.isConnected = false; } };
    const calls = [];
    const session = browserSession({
      isCaptchaVerified: () => true,
      sendOtp(value, ok) { calls.push(value); ok({ type: "success", message: "fixture-id" }); },
      verifyOtp(code, ok) { calls.push("verify"); ok({ type: "success", message: "test.payload.signature" }); },
    }, frame);
    await session.send(contact);
    assert.equal(frame.isConnected, true);
    await assert.rejects(session.send(contact));
    assert.equal(await session.verify("012345"), "test.payload.signature");
    assert.deepEqual(calls, [contact.replace(/^\+/, ""), "verify"]);
    assert.equal(frame.isConnected, false);
  }
});

test("verification 401s log only fixed reasons and preserve the public error", async t => {
  const log = t.mock.method(console, "warn", () => {});
  const phone = "+916000000081", email = "private@example.invalid";
  for (const [reason, body, identifier = phone] of [
    ["invalid_token_format", undefined],
    ["provider_token_invalid", { type: "error", message: "Invalid Access Token" }],
    ["provider_token_invalid", { type: "error", message: "  invalid access token. " }],
    ["provider_token_missing", { type: "error", message: "Access Token Field is Required" }],
    ["provider_already_verified", { type: "error", message: "Token has been already verified!" }],
    ["provider_auth_rejected", { type: "error", message: "AuthenticationFailure" }],
    ["provider_auth_rejected", { type: "error", message: "Authentication Failure - Invalid Auth Value" }],
    ["provider_auth_rejected", { type: "error", message: "Invalid authkey" }],
    ["provider_rejected", { type: "error", message: "AuthenticationFailure: private" }],
    ["provider_rejected", { type: "error", message: "Invalid Access Token: private" }],
    ["provider_rejected", { type: "error", message: "private Access Token Field is Required" }],
    ["provider_rejected", { type: "error", message: ["Invalid Access Token"] }],
    ["provider_rejected", { type: "error" }],
    ["provider_rejected", { type: "error", message: "private", details: email }],
    ["provider_already_verified", { type: "error", message: "Access Token Already Verified" }],
    ["provider_rejected", { type: "error", message: "Token already verified: private" }],
    ["unexpected_response_shape", null],
    ["unexpected_response_shape", { type: "success", message: 916000000081 }],
    ["unexpected_response_shape", { type: "private", message: phone }],
    ["identifier_format_invalid", { type: "success", message: phone.slice(3) }],
    ["identifier_format_invalid", { type: "success", message: phone }, email],
    ["identifier_mismatch", { type: "success", message: "+916000000082" }],
    ["identifier_mismatch", { type: "success", message: "other@example.invalid" }, email],
  ]) {
    const before = log.mock.callCount();
    let calls = 0;
    const token = body === undefined ? "private" : "private.payload.signature";
    await assert.rejects(verifyWidgetIdentity(token, identifier, "private-key", async () => {
      calls++;
      return Response.json(body);
    }), { status: 401, message: "Verification expired or invalid. Request a new code." });
    assert.equal(calls, body === undefined ? 0 : 1);
    assert.equal(log.mock.callCount(), before + 1);
    assert.deepEqual(log.mock.calls[before].arguments, ["MSG91 widget", { action: "verifyAccessToken", reason }]);
  }
});

test("widget token exchange matches the dashboard server-side contract", async () => {
  const token = "fixture.payload.signature";
  const key = "fixture-private-key";
  for (const [identifier, verified] of [["+916000000081", "916000000081"], ["customer@example.invalid", "customer@example.invalid"]]) {
    let calls = 0;
    const result = await verifyWidgetIdentity(token, identifier, " " + key + " ", async (url, options) => {
      calls++;
      assert.equal(url, "https://control.msg91.com/api/v5/widget/verifyAccessToken");
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers["content-type"], "application/json");
      assert.equal(options.headers.authkey, undefined);
      assert.deepEqual(JSON.parse(options.body), { authkey: key, "access-token": token });
      assert.ok(options.signal instanceof AbortSignal);
      return Response.json({ type: "success", message: verified });
    });
    assert.equal(result.message, verified);
    assert.equal(calls, 1);
  }
});

test("verified contacts stay silent and service failures remain 503", async t => {
  const log = t.mock.method(console, "warn", () => {});
  const phone = "+916000000081", email = "private@example.invalid";
  const verify = (id, transport) => verifyWidgetIdentity("private.payload.signature", id, "private-key", transport);
  for (const [id, message] of [[phone, phone], [phone, phone.slice(1)], [email, " PRIVATE@example.invalid "]]) {
    const body = { type: "success", message };
    assert.deepEqual(await verify(id, async () => Response.json(body)), body);
  }
  for (const failure of [() => new Response("private", { status: 403 }),
    () => new Response("private"), () => { throw new Error("private"); }]) {
    await assert.rejects(verify(phone, failure), { status: 503 });
  }
  assert.equal(log.mock.callCount(), 0);
});

test("verified Widget tokens without timing claims use a bounded local deadline", () => {
  const now = 1800000000, lifetime = 300;
  const token = claims => "test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".signature";
  assert.equal(widgetProofDeadline(token({}), lifetime, now), now + lifetime);
  assert.equal(widgetProofDeadline(token({ exp: now + 60 }), lifetime, now), now + 60);
  assert.equal(widgetProofDeadline(token({ iat: now - 60 }), lifetime, now), now + 240);
  assert.equal(widgetProofDeadline(token({ exp: now + 900, iat: now }), lifetime, now), now + lifetime);
  for (const claims of [
    { exp: now }, { exp: now - 1 }, { exp: null }, { exp: String(now + 60) },
    { iat: now - 300 }, { iat: now + 31 }, { iat: null }, { iat: String(now) },
    null, [], 1, "not an object",
  ]) {
    assert.throws(() => widgetProofDeadline(token(claims), lifetime, now), { status: 401 });
  }
  assert.throws(() => widgetProofDeadline("test.not-json.signature", lifetime, now), { status: 401 });
});
