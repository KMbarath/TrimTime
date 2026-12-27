import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  paymentRuntimeConfig,
  verifyPaymentSignature,
  verifySubscriptionSignature,
  verifyWebhookSignature,
  inrToPaise,
} from "../payments.js";

const enabled = {
  PAYMENTS_ENABLED: "true",
  PAYMENT_MODE: "test",
  CUSTOMER_ONLINE_PAYMENTS_ENABLED: "true",
  OWNER_SUBSCRIPTIONS_ENABLED: "false",
  RAZORPAY_ROUTE_ENABLED: "true",
  RAZORPAY_KEY_ID: "rzp_test_fixture",
  RAZORPAY_KEY_SECRET: "test-secret",
  RAZORPAY_WEBHOOK_SECRET: "webhook-secret",
};

test("payment configuration is safely disabled by default and never allows live mode", () => {
  assert.equal(paymentRuntimeConfig({}).enabled, false);
  assert.equal(paymentRuntimeConfig({}).razorpaySubscriptionsEnabled, false);
  assert.throws(() => paymentRuntimeConfig({ PAYMENT_MODE: "live" }), /must be test/);
  assert.throws(() => paymentRuntimeConfig({ ...enabled, RAZORPAY_KEY_ID: "rzp_live_secret" }), /Live Razorpay/);
  assert.equal(paymentRuntimeConfig(enabled).keyId, enabled.RAZORPAY_KEY_ID);
  assert.throws(() => paymentRuntimeConfig({ ...enabled, RAZORPAY_KEY_ID: "key_test_fixture" }), /Test Mode RAZORPAY_KEY_ID/);
  assert.throws(() => paymentRuntimeConfig({ ...enabled, RAZORPAY_WEBHOOK_SECRET: "" }), /WEBHOOK_SECRET/);
  assert.throws(() => paymentRuntimeConfig({ ...enabled, RAZORPAY_ROUTE_ENABLED: "false" }), /ROUTE_ENABLED/);
  assert.throws(() => paymentRuntimeConfig({ ...enabled, RAZORPAY_SUBSCRIPTIONS_ENABLED: "true" }),
    /OWNER_SUBSCRIPTIONS_ENABLED/);
  assert.equal(paymentRuntimeConfig({
    ...enabled,
    OWNER_SUBSCRIPTIONS_ENABLED: "true",
    RAZORPAY_SUBSCRIPTIONS_ENABLED: "true",
  }).razorpaySubscriptionsEnabled, true);
});

test("Razorpay payment and webhook signatures are exact and timing-safe comparisons reject mismatches", () => {
  const orderId = "order_fixture";
  const paymentId = "pay_fixture";
  const paymentSignature = crypto.createHmac("sha256", enabled.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`).digest("hex");
  assert.equal(verifyPaymentSignature({
    orderId, paymentId, signature: paymentSignature, secret: enabled.RAZORPAY_KEY_SECRET,
  }), true);
  assert.equal(verifyPaymentSignature({
    orderId, paymentId, signature: "0".repeat(64), secret: enabled.RAZORPAY_KEY_SECRET,
  }), false);

  const providerSubscriptionId = "sub_fixture";
  const subscriptionSignature = crypto.createHmac("sha256", enabled.RAZORPAY_KEY_SECRET)
    .update(`${paymentId}|${providerSubscriptionId}`).digest("hex");
  assert.equal(verifySubscriptionSignature({
    subscriptionId: providerSubscriptionId,
    paymentId,
    signature: subscriptionSignature,
    secret: enabled.RAZORPAY_KEY_SECRET,
  }), true);
  assert.equal(verifySubscriptionSignature({
    subscriptionId: providerSubscriptionId,
    paymentId,
    signature: "0".repeat(64),
    secret: enabled.RAZORPAY_KEY_SECRET,
  }), false);

  const rawBody = Buffer.from('{"event":"payment.captured"}');
  const webhookSignature = crypto.createHmac("sha256", enabled.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBody).digest("hex");
  assert.equal(verifyWebhookSignature(rawBody, webhookSignature, enabled.RAZORPAY_WEBHOOK_SECRET), true);
  assert.equal(verifyWebhookSignature(rawBody, "bad", enabled.RAZORPAY_WEBHOOK_SECRET), false);
});

test("INR values are converted to integer paise without floating point arithmetic", () => {
  assert.equal(inrToPaise("125.50"), 12550n);
  assert.equal(inrToPaise("0.01"), 1n);
  assert.throws(() => inrToPaise("1.001"), /valid INR amount/);
});
