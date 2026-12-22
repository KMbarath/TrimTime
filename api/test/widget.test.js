import test from "node:test";
import assert from "node:assert/strict";
import { validateWidgetSettings } from "../../web/src/widget.js";
import { dispatchWidget, verifyWidgetIdentity } from "../widget.js";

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
