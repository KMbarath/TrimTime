import test from "node:test";
import assert from "node:assert/strict";
import { AuthError } from "../errors.js";
import { createOtpProvider, HttpOtpDeliveryProvider } from "../otp-providers.js";

function providerResponse(status, retryAfter = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => name === "retry-after" ? retryAfter : null },
  };
}

test("development OTP provider returns a code only through the development response", async () => {
  const provider = createOtpProvider({ developmentEnvironment: true, devAuth: true });
  assert.deepEqual(await provider.deliver({ phone: "+14155550123", code: "123456" }), {
    developmentCode: "123456",
  });
});

test("HTTP OTP provider sends idempotency metadata and retries one rate-limited request", async () => {
  const requests = [];
  const provider = new HttpOtpDeliveryProvider({
    url: "https://otp-gateway.example/send",
    token: "secret-token",
    fetchImplementation: async (_url, options) => {
      requests.push(options);
      return providerResponse(requests.length === 1 ? 429 : 202, "0");
    },
  });
  const result = await provider.deliver({
    phone: "+14155550123",
    code: "123456",
    expiresInSeconds: 300,
    idempotencyKey: "otp-record-id",
  });

  assert.deepEqual(result, {});
  assert.equal(requests.length, 2);
  assert.equal(requests[0].headers["idempotency-key"], "otp-record-id");
  assert.deepEqual(JSON.parse(requests[0].body), {
    phone: "+14155550123",
    code: "123456",
    expiresInSeconds: 300,
  });
});

test("HTTP OTP provider rejects insecure endpoints and reports provider errors without response details", async () => {
  assert.throws(() => new HttpOtpDeliveryProvider({
    url: "http://otp-gateway.example/send",
    token: "secret-token",
  }), /must use HTTPS/);

  const provider = new HttpOtpDeliveryProvider({
    url: "https://otp-gateway.example/send",
    token: "secret-token",
    fetchImplementation: async () => providerResponse(401),
  });
  await assert.rejects(
    provider.deliver({
      phone: "+14155550123",
      code: "123456",
      expiresInSeconds: 300,
      idempotencyKey: "otp-record-id",
    }),
    (error) => error instanceof AuthError &&
      error.status === 503 &&
      !error.message.includes("secret-token") &&
      !error.message.includes("123456"),
  );
});

test("staging email only accepts the reserved number and cannot be selected in production", async () => {
  let calls = 0;
  const settings = {
    environment: "staging", provider: "staging-email", stagingTestPhone: "+916000000001",
    url: "https://trimtime-otp-relay.uzhavan-udhavi.workers.dev/", token: "fixture",
    fetchImplementation: async () => { calls++; return Response.json({ message: "Email accepted" }); },
  };
  const provider = createOtpProvider(settings);
  await assert.rejects(provider.deliver({ phone: "+916000000002" }), { status: 503 });
  assert.equal(calls, 0);
  await provider.deliver({ phone: settings.stagingTestPhone, code: "000000", idempotencyKey: "fixture" });
  assert.equal(calls, 1);
  assert.throws(() => createOtpProvider({ ...settings, environment: "production" }), /msg91/);
});

test("relay credentials alone cannot enable email and staging requires a canonical allowlist", async () => {
  let calls = 0;
  const relay = {
    url: "https://trimtime-otp-relay.uzhavan-udhavi.workers.dev/", token: "fixture",
    fetchImplementation: async () => { calls++; },
  };
  const disabled = createOtpProvider({ ...relay, developmentEnvironment: true });
  await assert.rejects(disabled.deliver({}), { status: 503 });
  assert.throws(() => new HttpOtpDeliveryProvider(relay), /STAGING_OTP_TEST_PHONE/);
  const stage = { ...relay, environment: "staging", provider: "staging-email" };
  assert.throws(() => createOtpProvider(stage), /msg91/);
  assert.throws(() => createOtpProvider({ ...stage, stagingTestPhone: "*" }), /STAGING_OTP_TEST_PHONE/);
  assert.equal(calls, 0);
});

test("SMS ignores stale relay settings even on ambiguous failure", async () => {
  const requests = [];
  const provider = createOtpProvider({
    environment: "production", provider: "msg91", authKey: "fixture", templateId: "fixture",
    url: "https://trimtime-otp-relay.uzhavan-udhavi.workers.dev/", token: "fixture",
    stagingTestPhone: "+916000000001",
    fetchImplementation: async (url, options) => {
      requests.push([url, JSON.parse(options.body).recipients[0].mobiles]);
      if (requests.length === 2) throw new Error("timeout");
      return Response.json({ type: "success", message: "accepted" });
    },
  });
  await provider.deliver({ phone: "+916000000002", code: "000000" });
  await assert.rejects(provider.deliver({ phone: "+916000000003", code: "000000" }), { status: 503 });
  const endpoint = "https://control.msg91.com/api/v5/flow";
  assert.deepEqual(requests, [[endpoint, "916000000002"], [endpoint, "916000000003"]]);
});
