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
