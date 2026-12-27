export function paymentRuntimeConfig(env = process.env) {
  const readFlag = (name, fallback = false) => {
    const value = env[name] ?? String(fallback);
    if (value !== "true" && value !== "false") {
      throw new Error(`${name} must be true or false`);
    }
    return value === "true";
  };

  const paymentMode = env.PAYMENT_MODE ?? "test";
  if (paymentMode !== "test") throw new Error("PAYMENT_MODE must be test");

  const paymentsEnabled = readFlag("PAYMENTS_ENABLED");
  const customerOnlinePaymentsEnabled = readFlag("CUSTOMER_ONLINE_PAYMENTS_ENABLED");
  const ownerSubscriptionsEnabled = readFlag("OWNER_SUBSCRIPTIONS_ENABLED");
  const razorpaySubscriptionsEnabled = readFlag("RAZORPAY_SUBSCRIPTIONS_ENABLED");
  const subscriptionEnforcementEnabled = readFlag("SUBSCRIPTION_ENFORCEMENT_ENABLED");
  const razorpayRouteEnabled = readFlag("RAZORPAY_ROUTE_ENABLED");
  const anyPaymentsEnabled = paymentsEnabled
    && (customerOnlinePaymentsEnabled || ownerSubscriptionsEnabled);

  if (env.RAZORPAY_KEY_ID?.startsWith("rzp_live_")) {
    throw new Error("Live Razorpay credentials are forbidden in Test Mode");
  }
  if (anyPaymentsEnabled) {
    if (!/^rzp_test_[A-Za-z0-9]+$/.test(env.RAZORPAY_KEY_ID || "")) {
      throw new Error("A Test Mode RAZORPAY_KEY_ID is required when payments are enabled");
    }
    if (!env.RAZORPAY_KEY_SECRET?.trim()) {
      throw new Error("RAZORPAY_KEY_SECRET is required when payments are enabled");
    }
    if (!env.RAZORPAY_WEBHOOK_SECRET?.trim()) {
      throw new Error("RAZORPAY_WEBHOOK_SECRET is required when payments are enabled");
    }
  }
  if (customerOnlinePaymentsEnabled && (!paymentsEnabled || !razorpayRouteEnabled)) {
    throw new Error("Customer online payments require PAYMENTS_ENABLED and RAZORPAY_ROUTE_ENABLED");
  }
  if (ownerSubscriptionsEnabled && !paymentsEnabled) {
    throw new Error("Owner subscriptions require PAYMENTS_ENABLED");
  }
  if (razorpaySubscriptionsEnabled && (!paymentsEnabled || !ownerSubscriptionsEnabled)) {
    throw new Error("Razorpay recurring subscriptions require PAYMENTS_ENABLED and OWNER_SUBSCRIPTIONS_ENABLED");
  }
  if (subscriptionEnforcementEnabled && !ownerSubscriptionsEnabled) {
    throw new Error("Subscription enforcement requires OWNER_SUBSCRIPTIONS_ENABLED");
  }

  return Object.freeze({
    enabled: paymentsEnabled,
    mode: paymentMode,
    customerOnlinePaymentsEnabled,
    ownerSubscriptionsEnabled,
    razorpaySubscriptionsEnabled,
    subscriptionEnforcementEnabled,
    razorpayRouteEnabled,
    keyId: anyPaymentsEnabled ? env.RAZORPAY_KEY_ID : null,
    keySecret: anyPaymentsEnabled ? env.RAZORPAY_KEY_SECRET : null,
    webhookSecret: anyPaymentsEnabled ? env.RAZORPAY_WEBHOOK_SECRET : null,
  });
}
