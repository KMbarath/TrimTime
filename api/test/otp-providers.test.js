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
