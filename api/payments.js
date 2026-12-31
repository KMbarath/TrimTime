import crypto from "node:crypto";
import { paymentRuntimeConfig } from "./payment-config.js";

export { paymentRuntimeConfig };

function fail(message, status) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const idempotencyPattern = /^[A-Za-z0-9._:-]{16,128}$/;

function razorpayRefundIdempotencyKey(idempotencyKey) {
  return crypto.createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 32);
}

async function submitRazorpayRefund({ fetchImpl, keyId, keySecret, paymentId, amountPaise, idempotencyKey, refundId }) {
  const response = await fetchImpl(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`,
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
        "Content-Type": "application/json",
        "X-Refund-Idempotency": razorpayRefundIdempotencyKey(idempotencyKey),
      },
      body: JSON.stringify({ amount: amountPaise, notes: { trimtime_refund_id: refundId } }),
    },
  );
  let result;
  try {
    result = await response.json();
  } catch {
    const error = new Error("Razorpay returned an unreadable refund response");
    error.statusCode = response.status;
    throw error;
  }
  if (!response.ok) {
    const error = new Error("Razorpay refund request failed");
    error.statusCode = response.status;
    error.error = {
      code: /^[A-Za-z0-9_-]{1,64}$/.test(result?.error?.code || "")
        ? result.error.code : undefined,
    };
    throw error;
  }
  return result;
}

export function inrToPaise(value) {
  const text = String(value ?? "");
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new TypeError("Invalid INR amount");
  return BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0") || "0");
}

function amountToInr(amountPaise) {
  return `${amountPaise / 100n}.${String(amountPaise % 100n).padStart(2, "0")}`;
}

function percentageToBasisPoints(value) {
  const text = String(value ?? "");
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match || Number(text) > 100) fail("Invalid salon advance percentage", 500);
  return BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0") || "0");
}

function constantTimeHexEqual(expectedHex, actualHex) {
  if (typeof actualHex !== "string" || !/^[a-f\d]{64}$/i.test(actualHex)) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const actual = Buffer.from(actualHex, "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function verifyPaymentSignature({ orderId, paymentId, signature, secret }) {
  if (![orderId, paymentId, secret].every((value) => typeof value === "string" && value.length)) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  return constantTimeHexEqual(expected, signature);
}

export function verifySubscriptionSignature({ subscriptionId, paymentId, signature, secret }) {
  if (![subscriptionId, paymentId, secret].every((value) => typeof value === "string" && value.length)) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${paymentId}|${subscriptionId}`).digest("hex");
  return constantTimeHexEqual(expected, signature);
}

export function verifyWebhookSignature(rawBody, signature, secret) {
  if (!Buffer.isBuffer(rawBody) || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return constantTimeHexEqual(expected, signature);
}

function bookingRequestHash(input) {
  const canonical = JSON.stringify({
    salonId: input.salonId,
    branchId: input.branchId || null,
    serviceIds: [...input.serviceIds].sort(),
    offerId: input.offerId || null,
    barberId: input.barberId || null,
    paymentOption: input.paymentOption,
    startAt: new Date(input.startAt).toISOString(),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function publicAttempt(row, keyId) {
  return {
    id: row.id,
    appointmentId: row.appointment_id,
    capturedAt: row.captured_at,
    orderId: row.provider_order_id,
    amount: Number(row.amount_paise),
    totalAmount: Number(row.service_total_paise ?? row.amount_paise),
    remainingAmount: Number(row.remaining_paise ?? 0),
    currency: row.currency,
    purpose: row.purpose,
    status: row.status,
    expiresAt: row.expires_at,
    keyId,
    testMode: true,
  };
}

const razorpaySubscriptionIdPattern = /^sub_[A-Za-z0-9]+$/;
const razorpayPlanIdPattern = /^plan_[A-Za-z0-9]{6,64}$/;

function providerSubscriptionStatus(status) {
  return ({
    created: "authorization_pending",
    authenticated: "authenticated",
    active: "active",
    pending: "pending",
    halted: "halted",
    cancelled: "cancelled",
    completed: "completed",
    expired: "expired",
  })[status] || null;
}

function providerDate(seconds) {
  const timestamp = Number(seconds);
  return Number.isSafeInteger(timestamp) && timestamp > 0
    ? new Date(timestamp * 1000)
    : null;
}

function recurringSubscriptionResponse(row, plan, keyId, { duplicate = false, reconciliationRequired = false } = {}) {
  return {
    id: row.id,
    subscriptionId: row.id,
    providerSubscriptionId: row.provider_subscription_id || null,
    planId: row.plan_id,
    planName: plan.name,
    amount: Number(plan.price_paise),
    currency: "INR",
    status: row.status,
    shortUrl: row.provider_authorization_url || null,
    keyId,
    autoRenew: row.auto_renew,
    testMode: true,
    ...(duplicate && { duplicate: true }),
    ...(reconciliationRequired && { reconciliationRequired: true }),
  };
}

export function createPaymentService({
  pool,
  appointments,
  razorpay,
  config,
  clock = () => new Date(),
  fetchImpl = globalThis.fetch,
}) {
  if (!pool || !appointments) throw new TypeError("Payment persistence is required");
  const now = () => clock();

  async function requirePaymentAttempt(attemptId, customerId, client = pool) {
    const result = await client.query(
      `SELECT attempt.*, appointment.status AS appointment_status
       FROM payment_attempts attempt
       LEFT JOIN appointments appointment ON appointment.id=attempt.appointment_id
       WHERE attempt.id=$1 AND attempt.customer_id=$2`,
      [attemptId, customerId],
    );
    if (!result.rowCount) fail("Payment attempt not found", 404);
    return result.rows[0];
  }

  async function bookingQuote(input, account) {
    if (!Array.isArray(input.serviceIds) || !input.serviceIds.length ||
      input.serviceIds.some(id => !uuid.test(id)) || new Set(input.serviceIds).size !== input.serviceIds.length) {
      fail("Invalid service selection", 400);
    }
    const services = await pool.query(
      `SELECT id,name,price_inr
       FROM services
       WHERE salon_id=$1 AND active=true AND id=ANY($2::uuid[])
         AND (branch_id IS NULL OR branch_id IS NOT DISTINCT FROM $3::uuid)`,
      [input.salonId, input.serviceIds, input.branchId || null],
    );
    if (services.rowCount !== input.serviceIds.length) {
      fail("One or more services are not available at this salon location", 400);
    }
    const regularTotalPaise = services.rows.reduce((sum, service) => sum + inrToPaise(service.price_inr), 0n);
    let offerSnapshot = null;
    if (input.offerId) {
      if (!uuid.test(input.offerId)) fail("Invalid combo offer", 400);
      const result = await pool.query(
        `SELECT id,salon_id,branch_id,name,category,service_ids,offer_price_inr
         FROM offers WHERE id=$1 AND salon_id=$2 AND active=true
           AND (branch_id IS NULL OR branch_id IS NOT DISTINCT FROM $3::uuid)
           AND (valid_from IS NULL OR valid_from<=CURRENT_DATE)
           AND (valid_until IS NULL OR valid_until>=CURRENT_DATE)`,
        [input.offerId, input.salonId, input.branchId || null],
      );
      const offer = result.rows[0];
      if (!offer || offer.service_ids.length !== input.serviceIds.length
        || offer.service_ids.some((serviceId) => !input.serviceIds.includes(serviceId))) {
        fail("This combo offer is unavailable for the selected services or branch", 409);
      }
      const offerPricePaise = inrToPaise(offer.offer_price_inr);
      if (offerPricePaise <= 0n || offerPricePaise >= regularTotalPaise) {
        fail("This combo offer no longer has a discount; contact the salon", 409);
      }
      offerSnapshot = {
        id: offer.id,
        name: offer.name,
        category: offer.category,
        serviceIds: [...offer.service_ids],
        regularPriceInr: Number(regularTotalPaise) / 100,
        offerPriceInr: Number(offerPricePaise) / 100,
      };
    }
    const totalPaise = offerSnapshot
      ? inrToPaise(offerSnapshot.offerPriceInr)
      : regularTotalPaise;
    if (totalPaise <= 0n || totalPaise > 999999999999n) fail("The calculated service amount is invalid", 400);

    let amountPaise = totalPaise;
    if (account.advance_required) {
      if (account.advance_type === "percent") {
        amountPaise = (totalPaise * percentageToBasisPoints(account.advance_value) + 9999n) / 10000n;
      } else {
        amountPaise = inrToPaise(account.advance_value);
      }
    }
    return { totalPaise, amountPaise, offerSnapshot };
  }

  async function createBookingOrder(input) {
    if (!config.enabled || !config.customerOnlinePaymentsEnabled || !config.razorpayRouteEnabled) {
      fail("Online customer payments are not enabled", 503);
    }
    if (!razorpay?.orders?.create || !config.keyId || !config.keySecret) {
      fail("Razorpay Test Mode is unavailable", 503);
    }
    if (!uuid.test(input.customerId || "") || !uuid.test(input.salonId || "")
      || !Array.isArray(input.serviceIds) || input.serviceIds.length === 0
      || input.serviceIds.some((serviceId) => !uuid.test(serviceId))
      || new Set(input.serviceIds).size !== input.serviceIds.length
      || !input.startAt || Number.isNaN(new Date(input.startAt).getTime())) {
      fail("A salon, services and valid appointment time are required", 400);
    }
    if (!idempotencyPattern.test(input.idempotencyKey || "")) {
      fail("A valid Idempotency-Key header is required", 400);
    }

    const hash = bookingRequestHash(input);
    const settings = await pool.query(
      `SELECT settings.online_payments_enabled, settings.advance_required,
              settings.advance_type, settings.advance_value,
              account.provider_account_id, account.verification_status,
              account.settlement_eligible
       FROM salon_payment_settings settings
       LEFT JOIN salon_payment_accounts account
         ON account.salon_id=settings.salon_id AND account.provider='razorpay'
       WHERE settings.salon_id=$1`,
      [input.salonId],
    );
    if (!settings.rowCount || !settings.rows[0].online_payments_enabled) {
      fail("This salon does not accept online payments", 409);
    }
    const account = settings.rows[0];
    if (account.verification_status !== "verified" || account.settlement_eligible !== true
      || !account.provider_account_id) {
      fail("This salon is not yet eligible for Razorpay Route settlement", 409);
    }

    const { totalPaise, amountPaise: configuredAmount, offerSnapshot } = await bookingQuote(input, account);
    if (input.paymentOption !== undefined && !["online", "advance"].includes(input.paymentOption)) {
      fail("Invalid online payment option", 400);
    }
    if (input.paymentOption === "advance" && (!account.advance_required || configuredAmount >= totalPaise)) {
      fail("Advance unavailable. Refresh payment options.", 409);
    }
    // Older clients omit the choice and retain the salon's configured charge.
    const amountPaise = input.paymentOption === "online" ? totalPaise : configuredAmount;
    if (amountPaise <= 0n || amountPaise > totalPaise) {
      fail("Salon advance configuration must be greater than zero and no more than the service total", 409);
    }

    const client = await pool.connect();
    let attempt;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `booking-payment:${input.customerId}`,
      ]);
      const previous = await client.query(
        "SELECT * FROM payment_attempts WHERE customer_id=$1 AND idempotency_key=$2 FOR UPDATE",
        [input.customerId, input.idempotencyKey],
      );
      if (previous.rowCount) {
        if (previous.rows[0].request_hash !== hash) fail("Idempotency key was reused with different booking details", 409);
        if (previous.rows[0].status === "created") {
          await client.query("COMMIT");
          return publicAttempt(previous.rows[0], config.keyId);
        }
        if (["captured","failed","expired","late_capture","refund_pending","refunded",
          "order_unknown","capture_reconciliation_required"].includes(previous.rows[0].status)) {
          await client.query("COMMIT");
          return publicAttempt(previous.rows[0], config.keyId);
        }
        fail("A payment request with this idempotency key is still being processed", 409);
      }
      // A second checkout tab may submit the same reservation under a fresh key.
      const pending = await client.query(
        `SELECT 1 FROM payment_attempts WHERE customer_id=$1 AND purpose='booking'
           AND status IN ('creating','created','authorized') AND expires_at>now() LIMIT 1`,
        [input.customerId],
      );
      if (pending.rowCount) fail("A booking payment is already pending", 409);
      const created = await client.query(
        `INSERT INTO payment_attempts(
           customer_id,salon_id,branch_id,purpose,idempotency_key,request_hash,
           amount_paise,service_total_paise,remaining_paise,currency,status,expires_at,
           offer_id,offer_snapshot
         ) VALUES($1,$2,$3,'booking',$4,$5,$6,$7,$8,'INR','creating',now()+interval '10 minutes',$9,$10)
         RETURNING *`,
        [input.customerId, input.salonId, input.branchId || null, input.idempotencyKey, hash,
          amountPaise.toString(), totalPaise.toString(), (totalPaise - amountPaise).toString(),
          input.offerId || null, offerSnapshot],
      );
      attempt = created.rows[0];
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (!attempt) return null;

    let providerOrderRequestStarted = false;
    try {
      const appointment = await appointments.create({
        salonId: input.salonId,
        branchId: input.branchId || null,
        barberId: input.barberId || null,
        customer: String(input.customerName || "").trim() || "Customer",
        customerId: input.customerId,
        serviceIds: input.serviceIds,
        offerId: input.offerId || null,
        offerPriceInr: offerSnapshot?.offerPriceInr ?? null,
        offerSnapshot,
        startAt: input.startAt,
        status: "payment_pending",
        paymentPending: true,
        paymentAttemptId: attempt.id,
      });
      await pool.query(
        "UPDATE payment_attempts SET appointment_id=$2,updated_at=now() WHERE id=$1",
        [attempt.id, appointment.id],
      );
      providerOrderRequestStarted = true;
      const providerOrder = await razorpay.orders.create({
        amount: Number(attempt.amount_paise),
        currency: "INR",
        receipt: attempt.id,
        notes: { payment_attempt_id: attempt.id, salon_id: input.salonId },
      });
      if (!providerOrder?.id) throw new Error("provider_order_response_missing_id");
      const saved = await pool.query(
        `UPDATE payment_attempts SET provider_order_id=$2,status='created',updated_at=now()
         WHERE id=$1 AND status='creating' RETURNING *`,
        [attempt.id, providerOrder.id],
      );
      if (!saved.rowCount) fail("Payment attempt state changed before the order was recorded", 409);
      return publicAttempt(saved.rows[0], config.keyId);
    } catch (error) {
      const safeCode = /^[A-Za-z0-9_-]{1,64}$/.test(error?.error?.code || error?.code || "")
        ? (error.error?.code || error.code) : "provider_unavailable";
      const providerStatus = Number(error?.statusCode || error?.status);
      const definitiveProviderRejection = providerOrderRequestStarted
        && providerStatus >= 400 && providerStatus < 500
        && providerStatus !== 408 && providerStatus !== 409;
      const unknownOrderOutcome = providerOrderRequestStarted && !definitiveProviderRejection;
      await pool.query(
        `UPDATE payment_attempts SET status=$2,failure_code=$3,updated_at=now()
         WHERE id=$1 AND status='creating'`,
        [attempt.id, unknownOrderOutcome ? "order_unknown" : "failed",
          unknownOrderOutcome ? "provider_order_outcome_unknown" : safeCode],
      );
      if (!unknownOrderOutcome) {
        const reserved = await pool.query(
          "SELECT appointment_id FROM payment_attempts WHERE id=$1",
          [attempt.id],
        );
        if (reserved.rows[0]?.appointment_id) {
        try {
          await appointments.cancel(reserved.rows[0].appointment_id, input.customerId);
        } catch (cleanupError) {
          console.error("payment_reservation_cleanup_failed", {
            attemptId: attempt.id,
            code: /^[A-Za-z0-9_-]{1,64}$/.test(cleanupError?.code || "") ? cleanupError.code : "unknown",
          });
        }
        }
      }
      if (error.status) throw error;
      if (unknownOrderOutcome) {
        const current = await pool.query("SELECT * FROM payment_attempts WHERE id=$1", [attempt.id]);
        return { ...publicAttempt(current.rows[0], config.keyId), reconciliationRequired: true };
      }
      fail("Razorpay order could not be created; no payment was taken", 503);
    }
  }

  async function createSubscriptionOrder(input) {
    if (!config.enabled || !config.ownerSubscriptionsEnabled) {
      fail("Owner subscriptions are not enabled", 503);
    }
    if (!razorpay?.orders?.create || !config.keyId) fail("Razorpay Test Mode is unavailable", 503);
    if (!uuid.test(input.customerId || "") || !uuid.test(input.salonId || "")
      || !uuid.test(input.planId || "") || !idempotencyPattern.test(input.idempotencyKey || "")) {
      fail("A salon, plan and valid Idempotency-Key header are required", 400);
    }
    const planResult = await pool.query(
      `SELECT id,name,price_paise,billing_interval,trial_duration_days,grace_period_days,
              beta_access,recurring_enabled,recurring_total_count,razorpay_plan_id
       FROM subscription_plans WHERE id=$1 AND active=true`,
      [input.planId],
    );
    if (!planResult.rowCount) fail("Subscription plan is unavailable", 404);
    const plan = planResult.rows[0];
    const beta = await pool.query("SELECT beta_access_enabled FROM platform_payment_settings WHERE id=1");
    if (BigInt(plan.price_paise || 0) === 0n || (plan.beta_access && beta.rows[0]?.beta_access_enabled)) {
      const client = await pool.connect();
      let result;
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          `salon-subscription:${input.salonId}`,
        ]);
        result = await client.query(
          `SELECT id,status,starts_at,ends_at FROM subscriptions
           WHERE salon_id=$1 AND status='active' ORDER BY ends_at DESC NULLS FIRST
           LIMIT 1 FOR UPDATE`,
          [input.salonId],
        );
        if (!result.rowCount) {
          result = await client.query(
            `INSERT INTO subscriptions(id,salon_id,plan_id,status,starts_at,ends_at,auto_renew,updated_at)
             VALUES(gen_random_uuid(),$1,$2,'active',now(),NULL,false,now())
             RETURNING id,status,starts_at,ends_at`,
            [input.salonId, plan.id],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return {
        subscriptionId: result.rows[0].id,
        status: result.rows[0].status,
        startsAt: result.rows[0].starts_at,
        endsAt: result.rows[0].ends_at,
        betaAccess: true,
      };
    }
    const amountPaise = BigInt(plan.price_paise);
    if (amountPaise < 1n || amountPaise > 999999999999n) fail("Subscription plan price is invalid", 409);
    const hash = crypto.createHash("sha256")
      .update(JSON.stringify({ salonId: input.salonId, planId: plan.id }))
      .digest("hex");
    const client = await pool.connect();
    let attempt;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `subscription-payment:${input.customerId}:${input.idempotencyKey}`,
      ]);
      const previous = await client.query(
        "SELECT * FROM payment_attempts WHERE customer_id=$1 AND idempotency_key=$2 FOR UPDATE",
        [input.customerId, input.idempotencyKey],
      );
      if (previous.rowCount) {
        if (previous.rows[0].request_hash !== hash) fail("Idempotency key was reused with different subscription details", 409);
        if (previous.rows[0].status === "created") {
          await client.query("COMMIT");
          return publicAttempt(previous.rows[0], config.keyId);
        }
        fail("A payment request with this idempotency key is already recorded", 409);
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `salon-subscription:${input.salonId}`,
      ]);
      const current = await client.query(
        `SELECT id,plan_id,auto_renew,provider_subscription_id,status FROM subscriptions
         WHERE salon_id=$1 AND (status IN
           ('active','pending','authorization_pending','authenticated','halted','past_due','grace')
           OR provider_subscription_id IS NOT NULL)
         ORDER BY ends_at DESC NULLS FIRST
         LIMIT 1 FOR UPDATE`,
        [input.salonId],
      );
      if (current.rowCount && (current.rows[0].auto_renew || current.rows[0].provider_subscription_id)) {
        fail("Cancel the existing recurring subscription before creating a one-time subscription payment", 409);
      }
      if (current.rowCount && current.rows[0].plan_id !== plan.id) {
        fail("An existing subscription must end before this salon can switch plans", 409);
      }
      const pending = await client.query(
        `SELECT * FROM payment_attempts WHERE salon_id=$1 AND purpose='subscription'
           AND status IN ('creating','created','authorized','order_unknown') AND expires_at>now()
           LIMIT 1 FOR UPDATE`, [input.salonId],
      );
      if (pending.rowCount) {
        const prior = pending.rows[0];
        if (prior.customer_id !== input.customerId || prior.request_hash !== hash || prior.status !== "created") {
          fail("A subscription payment is still pending. Check billing before trying again.", 409);
        }
        await client.query("COMMIT");
        return publicAttempt(prior, config.keyId);
      }
      const subscription = current.rowCount
        ? current.rows[0]
        : (await client.query(
          "INSERT INTO subscriptions(id,salon_id,plan_id,status,auto_renew,updated_at) VALUES(gen_random_uuid(),$1,$2,'pending',false,now()) RETURNING id",
          [input.salonId, plan.id],
        )).rows[0];
      const created = await client.query(
        `INSERT INTO payment_attempts(
           customer_id,salon_id,subscription_id,purpose,idempotency_key,request_hash,
           amount_paise,service_total_paise,remaining_paise,currency,status,expires_at
         ) VALUES($1,$2,$3,'subscription',$4,$5,$6,$6,0,'INR','creating',now()+interval '10 minutes')
         RETURNING *`,
        [input.customerId, input.salonId, subscription.id, input.idempotencyKey, hash, amountPaise.toString()],
      );
      attempt = created.rows[0];
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    let providerOrderRequestStarted = false;
    try {
      providerOrderRequestStarted = true;
      const providerOrder = await razorpay.orders.create({
        amount: Number(attempt.amount_paise),
        currency: "INR",
        receipt: attempt.id,
        notes: { payment_attempt_id: attempt.id, salon_id: input.salonId, purpose: "subscription" },
      });
      if (!providerOrder?.id) throw new Error("provider_order_response_missing_id");
      const saved = await pool.query(
        `UPDATE payment_attempts SET provider_order_id=$2,status='created',updated_at=now()
         WHERE id=$1 AND status='creating' RETURNING *`,
        [attempt.id, providerOrder.id],
      );
      if (!saved.rowCount) fail("Subscription payment state changed before the order was recorded", 409);
      return publicAttempt(saved.rows[0], config.keyId);
    } catch (error) {
      const providerStatus = Number(error?.statusCode || error?.status);
      const definitiveProviderRejection = providerOrderRequestStarted
        && providerStatus >= 400 && providerStatus < 500
        && providerStatus !== 408 && providerStatus !== 409;
      const unknownOrderOutcome = providerOrderRequestStarted && !definitiveProviderRejection;
      await pool.query(
        `UPDATE payment_attempts SET status=$2,
           failure_code=$3,updated_at=now() WHERE id=$1 AND status='creating'`,
        [attempt.id, unknownOrderOutcome ? "order_unknown" : "failed",
          unknownOrderOutcome ? "provider_order_outcome_unknown" : "provider_unavailable"],
      );
      if (error.status) throw error;
      if (unknownOrderOutcome) {
        const current = await pool.query("SELECT * FROM payment_attempts WHERE id=$1", [attempt.id]);
        return { ...publicAttempt(current.rows[0], config.keyId), reconciliationRequired: true };
      }
      fail("Razorpay subscription order could not be created", 503);
    }
  }

  async function createRecurringSubscription(input) {
    if (!config.enabled || !config.ownerSubscriptionsEnabled || !config.razorpaySubscriptionsEnabled) {
      fail("Recurring subscriptions are not enabled", 503);
    }
    if (!razorpay?.subscriptions?.create || !config.keyId) {
      fail("Razorpay subscription checkout is unavailable", 503);
    }
    if (!uuid.test(input.customerId || "") || !uuid.test(input.salonId || "")
      || !uuid.test(input.planId || "") || !idempotencyPattern.test(input.idempotencyKey || "")
      || input.autoRenew !== true || input.consentVersion !== "recurring-v1") {
      fail("A valid plan, idempotency key and explicit recurring billing consent are required", 400);
    }
    const planResult = await pool.query(
      `SELECT id,name,price_paise,billing_interval,grace_period_days,beta_access,
              recurring_enabled,recurring_total_count,razorpay_plan_id
       FROM subscription_plans WHERE id=$1 AND active=true`,
      [input.planId],
    );
    if (!planResult.rowCount) fail("Subscription plan is unavailable", 404);
    const plan = planResult.rows[0];
    if (!plan.recurring_enabled || plan.beta_access || BigInt(plan.price_paise || 0) <= 0n
      || !razorpayPlanIdPattern.test(plan.razorpay_plan_id || "")) {
      fail("This plan is not configured for recurring billing", 409);
    }

    const client = await pool.connect();
    let subscription;
    let duplicate = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `salon-subscription:${input.salonId}`,
      ]);
      const previous = await client.query(
        `SELECT * FROM subscriptions
         WHERE salon_id=$1 AND provider_request_key=$2 FOR UPDATE`,
        [input.salonId, input.idempotencyKey],
      );
      if (previous.rowCount) {
        subscription = previous.rows[0];
        duplicate = true;
        if (subscription.plan_id !== plan.id || subscription.consent_user_id !== input.customerId
          || subscription.consent_version !== input.consentVersion) {
          fail("Idempotency key was reused with different subscription details", 409);
        }
      } else {
        const current = await client.query(
          `SELECT id FROM subscriptions
           WHERE salon_id=$1 AND status IN
             ('pending','active','authorization_pending','authenticated','halted','past_due','grace')
           ORDER BY ends_at DESC NULLS FIRST LIMIT 1 FOR UPDATE`,
          [input.salonId],
        );
        if (current.rowCount) fail("This salon already has an active or pending subscription", 409);
        const created = await client.query(
          `INSERT INTO subscriptions(
             id,salon_id,plan_id,status,auto_renew,provider_request_key,
             consented_at,consent_version,consent_user_id,updated_at
           ) VALUES(gen_random_uuid(),$1,$2,'authorization_pending',true,$3,
                    now(),$4,$5,now())
           RETURNING *`,
          [input.salonId, plan.id, input.idempotencyKey, input.consentVersion, input.customerId],
        );
        subscription = created.rows[0];
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    if (duplicate) {
      return recurringSubscriptionResponse(subscription, plan, config.keyId, {
        duplicate: true,
        reconciliationRequired: !subscription.provider_subscription_id,
      });
    }

    let providerSubscription;
    try {
      providerSubscription = await razorpay.subscriptions.create({
        plan_id: plan.razorpay_plan_id,
        total_count: plan.recurring_total_count,
        customer_notify: 1,
        notes: {
          trimtime_subscription_id: subscription.id,
          salon_id: input.salonId,
        },
      });
    } catch (error) {
      const providerStatus = Number(error?.statusCode || error?.status);
      const rejected = providerStatus >= 400 && providerStatus < 500
        && providerStatus !== 408 && providerStatus !== 409;
      const status = rejected ? "failed" : "authorization_pending";
      await pool.query(
        `UPDATE subscriptions SET status=$2,auto_renew=CASE WHEN $2='failed' THEN false ELSE auto_renew END,
           provider_status_updated_at=now(),updated_at=now()
         WHERE id=$1 AND provider_subscription_id IS NULL`,
        [subscription.id, status],
      );
      await pool.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'recurring_subscription_creation_uncertain','subscription',$3,$4)`,
        [input.salonId, input.customerId, subscription.id, { providerRejected: rejected, status }],
      );
      if (rejected) fail("Razorpay rejected the recurring subscription request", 503);
      const saved = await pool.query("SELECT * FROM subscriptions WHERE id=$1", [subscription.id]);
      return recurringSubscriptionResponse(saved.rows[0], plan, config.keyId, {
        reconciliationRequired: true,
      });
    }

    const mappedStatus = providerSubscriptionStatus(providerSubscription?.status);
    if (!razorpaySubscriptionIdPattern.test(providerSubscription?.id || "")
      || providerSubscription.plan_id !== plan.razorpay_plan_id || !mappedStatus) {
      await pool.query(
        `UPDATE subscriptions SET status='authorization_pending',provider_status_updated_at=now(),updated_at=now()
         WHERE id=$1 AND provider_subscription_id IS NULL`,
        [subscription.id],
      );
      await pool.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'recurring_subscription_response_uncertain','subscription',$3,$4)`,
        [input.salonId, input.customerId, subscription.id, { responseReceived: Boolean(providerSubscription?.id) }],
      );
      const saved = await pool.query("SELECT * FROM subscriptions WHERE id=$1", [subscription.id]);
      return recurringSubscriptionResponse(saved.rows[0], plan, config.keyId, {
        reconciliationRequired: true,
      });
    }

    const savedResult = await pool.query(
      `UPDATE subscriptions SET provider_subscription_id=$2,provider_authorization_url=$3,
         status=$4,starts_at=COALESCE(to_timestamp($5),starts_at),
         ends_at=COALESCE(to_timestamp($6),ends_at),provider_status_updated_at=now(),updated_at=now()
       WHERE id=$1 AND provider_subscription_id IS NULL
       RETURNING *`,
      [subscription.id, providerSubscription.id, providerSubscription.short_url || null,
        mappedStatus, Number(providerSubscription.current_start) || null,
        Number(providerSubscription.current_end) || null],
    );
    if (!savedResult.rowCount) {
      fail("Recurring subscription state changed and requires reconciliation", 409);
    }
    await pool.query(
      `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
       VALUES(gen_random_uuid(),$1,$2,'recurring_subscription_created','subscription',$3,$4)`,
      [input.salonId, input.customerId, subscription.id, {
        providerStatus: providerSubscription.status,
        planId: plan.id,
        autoRenew: true,
      }],
    );
    return recurringSubscriptionResponse(savedResult.rows[0], plan, config.keyId);
  }

  async function verifyRecurringAuthorization(input) {
    if (!config.razorpaySubscriptionsEnabled || !razorpay?.subscriptions?.fetch
      || !verifySubscriptionSignature({
        subscriptionId: input.providerSubscriptionId,
        paymentId: input.paymentId,
        signature: input.signature,
        secret: config.keySecret,
      })) {
      fail("Recurring subscription authorization could not be verified", 400);
    }
    if (!uuid.test(input.subscriptionId || "") || !uuid.test(input.salonId || "")
      || !uuid.test(input.actorId || "")
      || !razorpaySubscriptionIdPattern.test(input.providerSubscriptionId || "")
      || !/^pay_[A-Za-z0-9]+$/.test(input.paymentId || "")) {
      fail("Invalid recurring subscription authorization details", 400);
    }
    const current = await pool.query(
      `SELECT subscription.*,plan.name AS plan_name,plan.price_paise,
              plan.razorpay_plan_id,plan.grace_period_days
       FROM subscriptions subscription
       JOIN subscription_plans plan ON plan.id=subscription.plan_id
       WHERE subscription.id=$1 AND subscription.salon_id=$2
         AND subscription.consent_user_id=$3 AND subscription.provider_subscription_id=$4`,
      [input.subscriptionId, input.salonId, input.actorId, input.providerSubscriptionId],
    );
    if (!current.rowCount) fail("Recurring subscription was not found", 404);
    if (!current.rows[0].auto_renew || !current.rows[0].consented_at) {
      fail("Recurring billing consent is no longer active", 409);
    }
    const providerSubscription = await razorpay.subscriptions.fetch(input.providerSubscriptionId);
    if (providerSubscription?.id !== input.providerSubscriptionId
      || providerSubscription.plan_id !== current.rows[0].razorpay_plan_id) {
      fail("Razorpay subscription details do not match the selected plan", 409);
    }
    const mappedStatus = providerSubscriptionStatus(providerSubscription.status);
    if (!mappedStatus) fail("Razorpay returned an unsupported subscription status", 409);
    const terminal = ["cancelled", "completed", "expired"].includes(mappedStatus);
    const cancellationScheduled = providerSubscription.cancel_at_cycle_end === true;
    const updated = await pool.query(
      `UPDATE subscriptions SET status=$2::varchar,
         auto_renew=CASE WHEN $6 OR $7 THEN false ELSE auto_renew END,
         cancel_at_cycle_end=CASE WHEN $6 THEN false ELSE COALESCE($7,cancel_at_cycle_end) END,
         cancelled_at=CASE WHEN $6 THEN COALESCE(cancelled_at,now()) ELSE cancelled_at END,
         starts_at=COALESCE(to_timestamp($3),starts_at),
         ends_at=COALESCE(to_timestamp($4),ends_at),grace_ends_at=CASE
           WHEN $2::varchar IN ('halted','past_due') THEN now()+($5::integer * interval '1 day')
           ELSE grace_ends_at END,
         provider_status_updated_at=now(),updated_at=now()
       WHERE id=$1 AND auto_renew=true RETURNING *`,
      [input.subscriptionId, mappedStatus,
        Number(providerSubscription.current_start) || null,
        Number(providerSubscription.current_end) || null,
        current.rows[0].grace_period_days, terminal, cancellationScheduled],
    );
    if (!updated.rowCount) fail("Recurring subscription changed before authorization was saved", 409);
    await pool.query(
      `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
       VALUES(gen_random_uuid(),$1,$2,'recurring_subscription_authorization_verified','subscription',$3,$4)`,
      [input.salonId, input.actorId, input.subscriptionId, { providerStatus: providerSubscription.status }],
    );
    return {
      subscriptionId: input.subscriptionId,
      status: updated.rows[0].status,
      autoRenew: updated.rows[0].auto_renew,
      endsAt: updated.rows[0].ends_at,
    };
  }

  async function reconcileRecurringSubscription(input) {
    if (!config.razorpaySubscriptionsEnabled || !razorpay?.subscriptions?.fetch) {
      fail("Recurring subscription reconciliation is unavailable", 503);
    }
    if (!uuid.test(input.subscriptionId || "") || !uuid.test(input.salonId || "")
      || !uuid.test(input.actorId || "")) {
      fail("Invalid recurring subscription details", 400);
    }
    const current = await pool.query(
      `SELECT subscription.*,plan.name AS plan_name,plan.price_paise,
              plan.razorpay_plan_id,plan.grace_period_days
       FROM subscriptions subscription
       JOIN subscription_plans plan ON plan.id=subscription.plan_id
       WHERE subscription.id=$1 AND subscription.salon_id=$2
         AND subscription.consent_user_id=$3`,
      [input.subscriptionId, input.salonId, input.actorId],
    );
    if (!current.rowCount) fail("Recurring subscription was not found", 404);
    if (!current.rows[0].auto_renew || !current.rows[0].consented_at) {
      fail("Recurring billing consent is no longer active", 409);
    }
    let providerSubscription;
    if (current.rows[0].provider_subscription_id) {
      providerSubscription = await razorpay.subscriptions.fetch(current.rows[0].provider_subscription_id);
    } else {
      if (typeof razorpay.subscriptions.all !== "function") {
        fail("Razorpay cannot search for an uncertain subscription; manual reconciliation is required", 503);
      }
      const recent = await razorpay.subscriptions.all({
        count: 100,
        from: Math.floor(new Date(current.rows[0].consented_at).getTime() / 1000),
        to: Math.floor(Date.now() / 1000),
      });
      const items = Array.isArray(recent?.items) ? recent.items : [];
      providerSubscription = items.find((item) =>
        item?.notes?.trimtime_subscription_id === input.subscriptionId);
      if (!providerSubscription) {
        return {
          subscriptionId: input.subscriptionId,
          status: current.rows[0].status,
          reconciliationRequired: true,
        };
      }
    }
    if ((current.rows[0].provider_subscription_id
        && providerSubscription?.id !== current.rows[0].provider_subscription_id)
      || providerSubscription?.plan_id !== current.rows[0].razorpay_plan_id
      || !razorpaySubscriptionIdPattern.test(providerSubscription?.id || "")) {
      fail("Razorpay subscription does not match the saved plan", 409);
    }
    const mappedStatus = providerSubscriptionStatus(providerSubscription.status);
    if (!mappedStatus) fail("Razorpay returned an unsupported subscription status", 409);
    const terminal = ["cancelled", "completed", "expired"].includes(mappedStatus);
    const cancellationScheduled = providerSubscription.cancel_at_cycle_end === true;
    const updated = await pool.query(
      `UPDATE subscriptions SET provider_subscription_id=$2,
         provider_authorization_url=COALESCE($3,provider_authorization_url),
         status=$4::varchar,auto_renew=CASE WHEN $8 OR $9 THEN false ELSE auto_renew END,
         cancel_at_cycle_end=CASE WHEN $8 THEN false ELSE COALESCE($9,cancel_at_cycle_end) END,
         cancelled_at=CASE WHEN $8 THEN COALESCE(cancelled_at,now()) ELSE cancelled_at END,
         starts_at=COALESCE(to_timestamp($5),starts_at),
         ends_at=COALESCE(to_timestamp($6),ends_at),
         grace_ends_at=CASE WHEN $4::varchar IN ('halted','past_due')
           THEN now()+($7::integer * interval '1 day') ELSE grace_ends_at END,
         provider_status_updated_at=now(),updated_at=now()
       WHERE id=$1 AND auto_renew=true RETURNING *`,
      [input.subscriptionId, providerSubscription.id, providerSubscription.short_url || null,
        mappedStatus, Number(providerSubscription.current_start) || null,
        Number(providerSubscription.current_end) || null, current.rows[0].grace_period_days,
        terminal, cancellationScheduled],
    );
    if (!updated.rowCount) fail("Recurring subscription changed during reconciliation", 409);
    await pool.query(
      `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
       VALUES(gen_random_uuid(),$1,$2,'recurring_subscription_reconciled','subscription',$3,$4)`,
      [input.salonId, input.actorId, input.subscriptionId, { providerStatus: providerSubscription.status }],
    );
    return {
      subscriptionId: input.subscriptionId,
      providerSubscriptionId: updated.rows[0].provider_subscription_id,
      status: updated.rows[0].status,
      autoRenew: updated.rows[0].auto_renew,
      endsAt: updated.rows[0].ends_at,
      shortUrl: updated.rows[0].provider_authorization_url,
    };
  }

  async function cancelRecurringSubscription(input) {
    if (!config.razorpaySubscriptionsEnabled || !razorpay?.subscriptions?.cancel) {
      fail("Recurring subscription cancellation is unavailable", 503);
    }
    if (!uuid.test(input.subscriptionId || "") || !uuid.test(input.salonId || "")
      || !uuid.test(input.actorId || "") || typeof input.cancelAtCycleEnd !== "boolean") {
      fail("Invalid recurring subscription cancellation details", 400);
    }
    const client = await pool.connect();
    let current;
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `SELECT * FROM subscriptions
         WHERE id=$1 AND salon_id=$2 AND consent_user_id=$3 FOR UPDATE`,
        [input.subscriptionId, input.salonId, input.actorId],
      );
      if (!result.rowCount) fail("Recurring subscription was not found", 404);
      current = result.rows[0];
      if (!current.provider_subscription_id || !current.auto_renew) {
        if (current.cancel_at_cycle_end && !current.auto_renew) {
          await client.query("COMMIT");
          return {
            subscriptionId: current.id,
            status: current.status,
            autoRenew: false,
            cancelAtCycleEnd: true,
            endsAt: current.ends_at,
            duplicate: true,
          };
        }
        if (current.status === "cancelled" || current.status === "completed" || current.status === "expired") {
          await client.query("COMMIT");
          return { subscriptionId: current.id, status: current.status, autoRenew: false, duplicate: true };
        }
        fail("Recurring subscription is not authorized for cancellation", 409);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    let providerResponse;
    try {
      providerResponse = await razorpay.subscriptions.cancel(
        current.provider_subscription_id,
        input.cancelAtCycleEnd ? 1 : 0,
      );
    } catch {
      const latest = await pool.query("SELECT * FROM subscriptions WHERE id=$1", [current.id]);
      await pool.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'recurring_subscription_cancellation_uncertain','subscription',$3,$4)`,
        [input.salonId, input.actorId, current.id, { providerResponseUnknown: true }],
      );
      return {
        subscriptionId: current.id,
        status: latest.rows[0].status,
        autoRenew: latest.rows[0].auto_renew,
        reconciliationRequired: true,
      };
    }
    if (providerResponse?.id !== current.provider_subscription_id
      || !providerSubscriptionStatus(providerResponse.status)) {
      fail("Razorpay cancellation response could not be verified", 503);
    }
    const immediate = !input.cancelAtCycleEnd || providerResponse.status === "cancelled";
    const updated = await pool.query(
      `UPDATE subscriptions SET status=$2,auto_renew=$3,cancel_at_cycle_end=$4,
         cancelled_at=CASE WHEN $6 THEN COALESCE(cancelled_at,now()) ELSE cancelled_at END,
         provider_status_updated_at=now(),updated_at=now()
       WHERE id=$1 AND provider_subscription_id=$5 RETURNING *`,
      [current.id, providerSubscriptionStatus(providerResponse.status),
        false, input.cancelAtCycleEnd, current.provider_subscription_id, immediate],
    );
    if (!updated.rowCount) fail("Recurring subscription changed before cancellation was saved", 409);
    await pool.query(
      `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
       VALUES(gen_random_uuid(),$1,$2,'recurring_subscription_cancelled','subscription',$3,$4)`,
      [input.salonId, input.actorId, current.id, { cancelAtCycleEnd: input.cancelAtCycleEnd }],
    );
    return {
      subscriptionId: current.id,
      status: updated.rows[0].status,
      autoRenew: updated.rows[0].auto_renew,
      cancelAtCycleEnd: updated.rows[0].cancel_at_cycle_end,
      endsAt: updated.rows[0].ends_at,
    };
  }

  async function transferCapturedPayment({
    paymentId, providerPaymentId, salonId, attemptId, amountPaise, transferId,
  }) {
    if (!razorpay?.payments?.transfer) {
      await pool.query(
        "UPDATE payment_transfers SET status='failed',failure_code='route_transfer_unavailable',updated_at=now() WHERE id=$1",
        [transferId],
      );
      return { transferStatus: "failed", settlementStatus: "pending" };
    }
    const linkedAccount = await pool.query(
      `SELECT provider_account_id FROM salon_payment_accounts
       WHERE salon_id=$1 AND provider='razorpay' AND verification_status='verified'
         AND settlement_eligible=true`,
      [salonId],
    );
    if (!linkedAccount.rowCount) {
      await pool.query(
        "UPDATE payment_transfers SET status='failed',failure_code='linked_account_unavailable',updated_at=now() WHERE id=$1",
        [transferId],
      );
      return { transferStatus: "failed", settlementStatus: "pending" };
    }
    let response;
    try {
      response = await razorpay.payments.transfer(providerPaymentId, {
        transfers: [{
          account: linkedAccount.rows[0].provider_account_id,
          amount: Number(amountPaise),
          currency: "INR",
          notes: { trimtime_payment_attempt_id: attemptId },
        }],
      });
    } catch (error) {
      const providerStatus = Number(error?.statusCode || error?.status);
      const definitiveFailure = providerStatus >= 400 && providerStatus < 500
        && providerStatus !== 408 && providerStatus !== 409;
      const status = definitiveFailure ? "failed" : "reconciliation_required";
      const code = /^[A-Za-z0-9_-]{1,64}$/.test(error?.error?.code || error?.code || "")
        ? (error.error?.code || error.code) : "route_transfer_failed";
      await pool.query(
        "UPDATE payment_transfers SET status=$2,failure_code=$3,updated_at=now() WHERE id=$1",
        [transferId, status, code],
      );
      console.error("razorpay_route_transfer_failed", { paymentAttemptId: attemptId, code, status });
      return { transferStatus: status, settlementStatus: "pending" };
    }
    const transfer = response.items?.[0] || response;
    if (!transfer?.id) {
      await pool.query(
        "UPDATE payment_transfers SET status='reconciliation_required',failure_code='provider_response_missing_id',updated_at=now() WHERE id=$1",
        [transferId],
      );
      return { transferStatus: "reconciliation_required", settlementStatus: "pending" };
    }
    const status = transfer.status === "processed" ? "processed"
      : transfer.status === "failed" ? "failed"
        : transfer.status === "reversed" ? "reversed" : "pending";
    const settlementStatus = ["on_hold", "settled", "failed"].includes(transfer.settlement_status)
      ? transfer.settlement_status : "pending";
    try {
      await pool.query(
        `UPDATE payment_transfers SET provider_transfer_id=$2,status=$3,
           settlement_status=$4,provider_settlement_id=$5,failure_code=NULL,updated_at=now()
         WHERE id=$1`,
        [transferId, transfer.id, status, settlementStatus,
          transfer.recipient_settlement_id || null],
      );
    } catch (error) {
      console.error("razorpay_route_transfer_response_unstored", {
        paymentAttemptId: attemptId,
        code: /^[A-Za-z0-9_-]{1,64}$/.test(error?.code || "") ? error.code : "database_error",
      });
      throw error;
    }
    return { transferStatus: status, settlementStatus };
  }

  async function insertReconciliationCase(client, attempt, providerPaymentId, reason, status, lastErrorCode = null) {
    const refundKey = `trimtime-reconcile-${crypto.createHash("sha256").update(providerPaymentId).digest("hex").slice(0, 32)}`;
    const result = await client.query(
      `INSERT INTO payment_reconciliation_cases(
         payment_attempt_id,salon_id,customer_id,amount_paise,provider_payment_id,reason,status,
         refund_idempotency_key,last_error_code
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT(provider_payment_id) DO NOTHING
       RETURNING id`,
      [attempt.id, attempt.salon_id, attempt.customer_id, attempt.amount_paise,
        providerPaymentId, reason, status, refundKey, lastErrorCode],
    );
    if (result.rowCount) return result.rows[0].id;
    const existing = await client.query(
      "SELECT id FROM payment_reconciliation_cases WHERE provider_payment_id=$1",
      [providerPaymentId],
    );
    return existing.rows[0]?.id || null;
  }

  async function persistReconciliationCase({ attemptId, providerPayment, reason, status, errorCode, source }) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT * FROM payment_attempts WHERE id=$1 FOR UPDATE",
        [attemptId],
      );
      if (!found.rowCount) {
        await client.query("COMMIT");
        return null;
      }
      const safeCode = /^[A-Za-z0-9_-]{1,64}$/.test(errorCode || "") ? errorCode : "confirmation_failed";
      const caseId = await insertReconciliationCase(
        client, found.rows[0], providerPayment.id, reason, status, safeCode,
      );
      await client.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'payment_reconciliation_case_created','payment_attempt',$3,$4)`,
        [found.rows[0].salon_id, found.rows[0].customer_id, found.rows[0].id,
          { source, reason, reconciliationCaseId: caseId, code: safeCode }],
      );
      await client.query("COMMIT");
      return caseId;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function finalizeCapturedPayment(attemptId, providerPayment, source) {
    const client = await pool.connect();
    let clientReleased = false;
    try {
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT * FROM payment_attempts WHERE id=$1 FOR UPDATE",
        [attemptId],
      );
      if (!found.rowCount) fail("Payment attempt not found", 404);
      const attempt = found.rows[0];
      if (!providerPayment || typeof providerPayment.id !== "string" || !providerPayment.id
        || !attempt.provider_order_id || providerPayment.order_id !== attempt.provider_order_id
        || providerPayment.currency !== "INR"
        || String(providerPayment.amount) !== String(attempt.amount_paise)
        || providerPayment.status !== "captured"
        || providerPayment.captured !== true) {
        fail("Razorpay payment details do not match the stored order", 409);
      }
      if (attempt.status === "captured") {
        const duplicateCapture = attempt.provider_payment_id !== providerPayment.id;
        const caseId = duplicateCapture
          ? await insertReconciliationCase(
            client, attempt, providerPayment.id, "duplicate_capture", "refund_pending",
          )
          : null;
        if (duplicateCapture) {
          await client.query(
            `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
             VALUES(gen_random_uuid(),$1,$2,'booking_payment_duplicate_capture','payment_attempt',$3,$4)`,
            [attempt.salon_id, attempt.customer_id, attempt.id,
              { source, reconciliationCaseId: caseId }],
          );
        }
        await client.query("COMMIT");
        client.release();
        clientReleased = true;
        const payment = await pool.query(
          "SELECT id FROM payments WHERE payment_attempt_id=$1",
          [attempt.id],
        );
        const transfer = payment.rowCount
          ? await pool.query("SELECT status,settlement_status FROM payment_transfers WHERE payment_id=$1", [payment.rows[0].id])
          : { rows: [] };
        return {
          status: "captured",
          appointmentId: attempt.appointment_id,
          duplicate: true,
          reconciliationRequired: duplicateCapture,
          reconciliationCaseId: caseId,
          transferStatus: transfer.rows[0]?.status || "pending",
          settlementStatus: transfer.rows[0]?.settlement_status || "pending",
        };
      }
      if (attempt.status === "late_capture" && attempt.provider_payment_id === providerPayment.id) {
        await client.query("COMMIT");
        return { status: "late_capture", appointmentId: attempt.appointment_id, duplicate: true, refundStatus: "reconciliation_required" };
      }
      if (attempt.status === "late_capture" && attempt.provider_payment_id !== providerPayment.id) {
        const caseId = await insertReconciliationCase(
          client, attempt, providerPayment.id, "duplicate_capture", "refund_pending",
        );
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'booking_payment_duplicate_capture','payment_attempt',$3,$4)`,
          [attempt.salon_id, attempt.customer_id, attempt.id,
            { source, reconciliationCaseId: caseId }],
        );
        await client.query("COMMIT");
        return {
          status: "late_capture",
          appointmentId: attempt.appointment_id,
          duplicate: false,
          reconciliationRequired: true,
          reconciliationCaseId: caseId,
        };
      }
      if (attempt.status === "failed" || attempt.status === "expired"
        || new Date(attempt.expires_at).getTime() <= now().getTime()) {
        await client.query(
          `UPDATE payment_attempts SET status='late_capture',provider_payment_id=$2,
             captured_at=now(),updated_at=now() WHERE id=$1`,
          [attempt.id, providerPayment.id],
        );
        await client.query(
          "UPDATE appointments SET status='cancelled',updated_at=now() WHERE id=$1 AND status='payment_pending'",
          [attempt.appointment_id],
        );
        await client.query(
          `INSERT INTO payments(
             id,salon_id,customer_id,amount_inr,status,provider_ref,metadata,
             amount_paise,currency,payment_attempt_id,payment_type,payment_method
           ) VALUES(gen_random_uuid(),$1,$2,$3,'late_capture',$4,$5,$6,'INR',$7,'booking','razorpay')`,
          [attempt.salon_id, attempt.customer_id, amountToInr(BigInt(attempt.amount_paise)),
            providerPayment.id, { paymentAttemptId: attempt.id, reconciliationRequired: true },
            attempt.amount_paise, attempt.id],
        );
        const caseId = await insertReconciliationCase(
          client, attempt, providerPayment.id, "late_capture", "refund_pending",
        );
        await client.query(
          "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'booking_payment_late_capture','payment_attempt',$3,$4)",
          [attempt.salon_id, attempt.customer_id, attempt.id, { source, reconciliationCaseId: caseId }],
        );
        await client.query("COMMIT");
        client.release();
        clientReleased = true;
        return {
          status: "late_capture",
          appointmentId: attempt.appointment_id,
          refundStatus: "reconciliation_required",
          reconciliationCaseId: caseId,
        };
      }
      if (attempt.status !== "created" && attempt.status !== "authorized") {
        fail("Payment attempt is not eligible for confirmation", 409);
      }
      if (attempt.purpose === "subscription") {
        const subscription = await client.query(
          `SELECT subscription.id,subscription.ends_at,plan.billing_interval
           FROM subscriptions subscription
           JOIN subscription_plans plan ON plan.id=subscription.plan_id
           WHERE subscription.id=$1 AND subscription.salon_id=$2
           FOR UPDATE`,
          [attempt.subscription_id, attempt.salon_id],
        );
        if (!subscription.rowCount) fail("Subscription record is unavailable", 409);
        await client.query(
          `UPDATE subscriptions SET
             starts_at=CASE WHEN ends_at IS NULL OR ends_at<=now() THEN now() ELSE starts_at END,
             ends_at=GREATEST(COALESCE(ends_at,now()),now())
               + CASE WHEN $2='year' THEN interval '1 year' ELSE interval '1 month' END,
             status='active',auto_renew=false,updated_at=now()
           WHERE id=$1`,
          [attempt.subscription_id, subscription.rows[0].billing_interval],
        );
        await client.query(
          `INSERT INTO subscription_transactions(
             subscription_id,salon_id,customer_id,payment_attempt_id,amount_paise,currency,status,provider_payment_id
           ) VALUES($1,$2,$3,$4,$5,'INR','paid',$6)`,
          [attempt.subscription_id, attempt.salon_id, attempt.customer_id,
            attempt.id, attempt.amount_paise, providerPayment.id],
        );
        await client.query(
          `UPDATE payment_attempts SET status='captured',provider_payment_id=$2,
             captured_at=now(),updated_at=now() WHERE id=$1`,
          [attempt.id, providerPayment.id],
        );
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'subscription_payment_captured','subscription',$3,$4)`,
          [attempt.salon_id, attempt.customer_id, attempt.subscription_id,
            { paymentAttemptId: attempt.id, amountPaise: attempt.amount_paise, source }],
        );
        await client.query("COMMIT");
        return { status: "captured", subscriptionId: attempt.subscription_id };
      }
      const appointmentResult = await client.query(
        "SELECT * FROM appointments WHERE id=$1 FOR UPDATE",
        [attempt.appointment_id],
      );
      const appointment = appointmentResult.rows[0];
      if (!appointment || appointment.status !== "payment_pending") {
        fail("The reserved appointment is no longer available; payment requires reconciliation", 409);
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `salon:${appointment.salon_id}:queue`,
      ]);
      const insertedVisit = await client.query(
        `INSERT INTO visits(
           id,salon_id,branch_id,appointment_id,customer_id,customer_name,channel,status,
           assigned_barber_id,appointment_at,physical_checked_in,offer_id,offer_price_inr,offer_snapshot
         ) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'appointment','requested',$6,$7,false,$8,$9,$10)
         RETURNING id`,
        [appointment.salon_id, appointment.branch_id, appointment.id, attempt.customer_id,
          appointment.customer_name, appointment.barber_id, appointment.starts_at,
          appointment.offer_id, appointment.offer_price_inr, appointment.offer_snapshot],
      );
      for (const serviceId of appointment.service_ids || []) {
        await client.query("INSERT INTO visit_services(visit_id,service_id) VALUES($1,$2)", [
          insertedVisit.rows[0].id, serviceId,
        ]);
      }
      const position = await client.query(
        `SELECT COALESCE(max(queue.position),0)+1 AS next_position
         FROM queue_entries queue JOIN visits visit ON visit.id=queue.visit_id
         WHERE queue.salon_id=$1 AND visit.branch_id IS NOT DISTINCT FROM $2`,
        [appointment.salon_id, appointment.branch_id],
      );
      await client.query(
        "INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes) VALUES($1,$2,$3,0)",
        [insertedVisit.rows[0].id, appointment.salon_id, position.rows[0].next_position],
      );
      await client.query(
        "UPDATE appointments SET status='confirmed',updated_at=now() WHERE id=$1",
        [appointment.id],
      );
      const paid = await client.query(
        `INSERT INTO payments(
           id,salon_id,branch_id,visit_id,customer_id,amount_inr,status,provider_ref,
           metadata,amount_paise,currency,payment_attempt_id,payment_type,payment_method
         ) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'paid',$6,$7,$8,'INR',$9,'booking','razorpay')
         RETURNING id`,
        [attempt.salon_id, appointment.branch_id, insertedVisit.rows[0].id, attempt.customer_id,
          amountToInr(BigInt(attempt.amount_paise)), providerPayment.id,
          { paymentAttemptId: attempt.id }, attempt.amount_paise, attempt.id],
      );
      await client.query(
        `UPDATE payment_attempts SET status='captured',provider_payment_id=$2,
           captured_at=now(),updated_at=now() WHERE id=$1`,
        [attempt.id, providerPayment.id],
      );
      await client.query(
        "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'booking_payment_captured','payment_attempt',$3,$4)",
        [attempt.salon_id, attempt.customer_id, attempt.id,
          { paymentId: paid.rows[0].id, appointmentId: appointment.id, source }],
      );
      const transferRecord = await client.query(
        "INSERT INTO payment_transfers(payment_id,salon_id,amount_paise,status) VALUES($1,$2,$3,'pending') RETURNING id",
        [paid.rows[0].id, attempt.salon_id, attempt.amount_paise],
      );
      await client.query("COMMIT");
      client.release();
      clientReleased = true;
      const transfer = await transferCapturedPayment({
        paymentId: paid.rows[0].id,
        providerPaymentId: providerPayment.id,
        salonId: attempt.salon_id,
        attemptId: attempt.id,
        amountPaise: attempt.amount_paise,
        transferId: transferRecord.rows[0].id,
      });
      return {
        status: "captured",
        appointmentId: appointment.id,
        visitId: insertedVisit.rows[0].id,
        ...transfer,
      };
    } catch (error) {
      if (!clientReleased) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      if (!clientReleased) client.release();
    }
  }

  async function verifyPayment({ customerId, attemptId, orderId, paymentId, signature }) {
    const attempt = await requirePaymentAttempt(attemptId, customerId);
    if (!["booking", "subscription"].includes(attempt.purpose) || attempt.provider_order_id !== orderId) {
      fail("Payment attempt does not match this customer or order", 404);
    }
    if (!verifyPaymentSignature({ orderId, paymentId, signature, secret: config.keySecret })) {
      fail("Razorpay payment signature is invalid", 400);
    }
    if (!razorpay?.payments?.fetch) fail("Razorpay payment verification is unavailable", 503);
    let payment;
    try {
      payment = await razorpay.payments.fetch(paymentId);
    } catch {
      fail("Razorpay could not verify this payment yet", 503);
    }
    try {
      return await finalizeCapturedPayment(attempt.id, payment, "checkout");
    } catch (error) {
      const currentAttempt = await requirePaymentAttempt(attempt.id, customerId);
      if (payment?.status === "captured" && payment.captured === true
        && payment.order_id === attempt.provider_order_id
        && String(payment.amount) === String(attempt.amount_paise)
        && payment.currency === "INR" && typeof payment.id === "string"
        && currentAttempt.status !== "captured") {
        await persistReconciliationCase({
          attemptId: attempt.id,
          providerPayment: payment,
          reason: "confirmation_failed",
          status: "manual_review",
          errorCode: error?.code || error?.error?.code,
          source: "checkout",
        });
      }
      throw error;
    }
  }

  async function getPaymentStatus(attemptId, customerId) {
    let attempt = await requirePaymentAttempt(attemptId, customerId);
    if (["created","authorized","failed","expired"].includes(attempt.status)
      && attempt.provider_order_id && razorpay?.orders?.fetchPayments) {
      let result;
      try {
        result = await razorpay.orders.fetchPayments(attempt.provider_order_id);
      } catch {
        fail("Razorpay payment status is temporarily unavailable", 503);
      }
      const payments = result.items || [];
      const captured = payments.find((payment) => payment.status === "captured" && payment.captured === true);
      if (captured) {
        await finalizeCapturedPayment(attempt.id, captured, "reconciliation");
        attempt = await requirePaymentAttempt(attemptId, customerId);
      } else if (payments.some((payment) => payment.status === "authorized")) {
        await pool.query(
          "UPDATE payment_attempts SET status='authorized',updated_at=now() WHERE id=$1 AND status='created'",
          [attempt.id],
        );
        attempt = await requirePaymentAttempt(attemptId, customerId);
      } else if (payments.some((payment) => payment.status === "failed")) {
        await pool.query(
          `UPDATE payment_attempts SET status='failed',failure_code='provider_payment_failed',updated_at=now()
           WHERE id=$1 AND status IN ('created','authorized')`,
          [attempt.id],
        );
        await pool.query(
          "UPDATE appointments SET status='cancelled',updated_at=now() WHERE id=$1 AND status='payment_pending'",
          [attempt.appointment_id],
        );
        attempt = await requirePaymentAttempt(attemptId, customerId);
      }
    }
    return { ...publicAttempt(attempt, config.keyId), subscriptionId: attempt.subscription_id };
  }

  async function cancelPaymentAttempt({ attemptId, customerId }) {
    let attempt = await requirePaymentAttempt(attemptId, customerId);
    if (["captured","late_capture","refunded"].includes(attempt.status)) {
      return { status: attempt.status, cancelled: false };
    }
    if (attempt.provider_order_id && razorpay?.orders?.fetchPayments
      && ["created","authorized"].includes(attempt.status)) {
      let result;
      try {
        result = await razorpay.orders.fetchPayments(attempt.provider_order_id);
      } catch {
        fail("Razorpay payment status is unavailable; the reservation was not released", 503);
      }
      const captured = (result.items || []).find((payment) => payment.status === "captured" && payment.captured === true);
      if (captured) {
        return { ...(await finalizeCapturedPayment(attempt.id, captured, "cancellation_check")), cancelled: false };
      }
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query(
        "SELECT * FROM payment_attempts WHERE id=$1 AND customer_id=$2 FOR UPDATE",
        [attemptId, customerId],
      );
      if (!locked.rowCount) fail("Payment attempt not found", 404);
      attempt = locked.rows[0];
      if (["captured","late_capture","refunded"].includes(attempt.status)) {
        await client.query("COMMIT");
        return { status: attempt.status, cancelled: false };
      }
      if (["creating","created","authorized","order_unknown"].includes(attempt.status)) {
        await client.query(
          "UPDATE payment_attempts SET status='expired',updated_at=now() WHERE id=$1",
          [attempt.id],
        );
        await client.query(
          "UPDATE appointments SET status='cancelled',updated_at=now() WHERE id=$1 AND status='payment_pending'",
          [attempt.appointment_id],
        );
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'payment_reservation_cancelled','payment_attempt',$3,'{}')`,
          [attempt.salon_id, attempt.customer_id, attempt.id],
        );
      }
      await client.query("COMMIT");
      return { status: "expired", cancelled: true };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function refundPayment({ paymentId, salonId, actorId, amountPaise, idempotencyKey }) {
    if (!config.enabled || !config.keyId || !config.keySecret || typeof fetchImpl !== "function") {
      fail("Razorpay refunds are unavailable", 503);
    }
    if (!uuid.test(paymentId || "") || !uuid.test(salonId || "") || !uuid.test(actorId || "")
      || !Number.isSafeInteger(amountPaise) || amountPaise < 1
      || !idempotencyPattern.test(idempotencyKey || "")) {
      fail("A payment, positive integer amount in paise and Idempotency-Key are required", 400);
    }
    const client = await pool.connect();
    let refund;
    let providerPaymentId;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`refund:${paymentId}`]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`refund-key:${idempotencyKey}`]);
      const paymentResult = await client.query(
        `SELECT id,salon_id,amount_paise,status,provider_ref,payment_method
         FROM payments WHERE id=$1 AND salon_id=$2 FOR UPDATE`,
        [paymentId, salonId],
      );
      if (!paymentResult.rowCount) fail("Payment not found", 404);
      const payment = paymentResult.rows[0];
      const reconciliation = await client.query(
        `SELECT id FROM payment_reconciliation_cases
         WHERE provider_payment_id=$1 AND status IN ('refund_pending','manual_review')
           AND refund_status <> 'processed'`,
        [payment.provider_ref],
      );
      if (reconciliation.rowCount) {
        fail("This payment is reserved for reconciliation; use its payment reconciliation case", 409);
      }
      const previous = await client.query(
        `SELECT id,payment_id,amount_paise,status,provider_ref
         FROM refunds WHERE idempotency_key=$1 FOR UPDATE`,
        [idempotencyKey],
      );
      if (previous.rowCount) {
        const existing = previous.rows[0];
        if (existing.payment_id !== paymentId || Number(existing.amount_paise) !== amountPaise) {
          fail("Idempotency key was reused with different refund details", 409);
        }
        if (existing.provider_ref || !["pending", "reconciliation_required"].includes(existing.status)) {
          await client.query("COMMIT");
          return {
            id: existing.id,
            status: existing.status,
            providerRefundId: existing.provider_ref,
            duplicate: true,
          };
        }
        refund = existing;
        providerPaymentId = payment.provider_ref;
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'payment_refund_retry_requested','refund',$3,'{}')`,
          [salonId, actorId, refund.id],
        );
      } else {
        if (!["paid", "late_capture"].includes(payment.status)
          || payment.payment_method !== "razorpay" || !payment.provider_ref) {
          fail("Only captured Razorpay payments can be refunded online", 409);
        }
        const refunded = await client.query(
          `SELECT COALESCE(sum(amount_paise),0)::bigint AS total
           FROM refunds WHERE payment_id=$1 AND status NOT IN ('failed','cancelled')`,
          [paymentId],
        );
        if (BigInt(refunded.rows[0].total) + BigInt(amountPaise) > BigInt(payment.amount_paise)) {
          fail("Refund exceeds the remaining captured amount", 409);
        }
        const inserted = await client.query(
          `INSERT INTO refunds(payment_id,amount_inr,amount_paise,status,idempotency_key)
           VALUES($1,$2,$3,'pending',$4)
           RETURNING id,payment_id,amount_paise,status,provider_ref`,
          [paymentId, amountToInr(BigInt(amountPaise)), amountPaise, idempotencyKey],
        );
        refund = inserted.rows[0];
        providerPaymentId = payment.provider_ref;
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'payment_refund_requested','refund',$3,$4)`,
          [salonId, actorId, refund.id, { amountPaise }],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    let providerRefund;
    try {
      providerRefund = await submitRazorpayRefund({
        fetchImpl,
        keyId: config.keyId,
        keySecret: config.keySecret,
        paymentId: providerPaymentId,
        amountPaise,
        idempotencyKey,
        refundId: refund.id,
      });
    } catch (error) {
      const statusCode = Number(error?.statusCode);
      const definitiveFailure = statusCode >= 400 && statusCode < 500
        && statusCode !== 408 && statusCode !== 409;
      const status = definitiveFailure ? "failed" : "reconciliation_required";
      await pool.query(
        "UPDATE refunds SET status=$2 WHERE id=$1 AND status IN ('pending','reconciliation_required')",
        [refund.id, status],
      );
      await pool.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,$3,'refund',$4,$5)`,
        [salonId, actorId, definitiveFailure ? "payment_refund_provider_failed" : "payment_refund_reconciliation_required",
          refund.id, { providerStatusCode: Number.isInteger(statusCode) ? statusCode : null }],
      );
      const code = /^[A-Za-z0-9_-]{1,64}$/.test(error?.error?.code || error?.code || "")
        ? (error.error?.code || error.code) : "provider_refund_failed";
      console.error("razorpay_refund_request_failed", { paymentId, refundId: refund.id, code, status });
      fail(definitiveFailure
        ? "Razorpay rejected the refund request"
        : "Razorpay refund outcome is unknown; retry with the same Idempotency-Key after checking the refund status", 503);
    }
    if (!providerRefund?.id) {
      console.error("razorpay_refund_response_missing_id", { paymentId, refundId: refund.id });
      await pool.query(
        "UPDATE refunds SET status='reconciliation_required' WHERE id=$1 AND status='pending'",
        [refund.id],
      );
      fail("Razorpay accepted an unconfirmed refund response; manual reconciliation is required", 503);
    }
    try {
      const status = providerRefund.status === "processed" ? "processed"
        : providerRefund.status === "failed" ? "failed" : "pending";
      const updated = await pool.query(
        `UPDATE refunds SET provider_ref=$2,status=$3
         WHERE id=$1 RETURNING id,status,provider_ref`,
        [refund.id, providerRefund.id, status],
      );
      await pool.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'payment_refund_provider_response','refund',$3,$4)`,
        [salonId, actorId, refund.id, { providerStatus: status }],
      );
      return {
        id: updated.rows[0].id,
        status: updated.rows[0].status,
        providerRefundId: updated.rows[0].provider_ref,
        duplicate: false,
      };
    } catch (error) {
      const code = /^[A-Za-z0-9_-]{1,64}$/.test(error?.error?.code || error?.code || "")
        ? (error.error?.code || error.code) : "provider_refund_failed";
      console.error("razorpay_refund_reconciliation_required", { paymentId, refundId: refund.id, code });
      fail("Razorpay accepted the refund but confirmation could not be stored; manual reconciliation is required", 503);
    }
  }

  async function refundReconciliationCase({ caseId, actorId }) {
    if (!config.enabled || !config.keyId || !config.keySecret || typeof fetchImpl !== "function") {
      fail("Razorpay refunds are unavailable", 503);
    }
    if (!uuid.test(caseId || "") || !uuid.test(actorId || "")) {
      fail("A valid reconciliation case and actor are required", 400);
    }
    const client = await pool.connect();
    let reconciliation;
    let paymentId;
    try {
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT * FROM payment_reconciliation_cases WHERE id=$1 FOR UPDATE",
        [caseId],
      );
      if (!found.rowCount) fail("Payment reconciliation case not found", 404);
      reconciliation = found.rows[0];
      if (reconciliation.refund_status === "processed") {
        await client.query("COMMIT");
        return { id: reconciliation.id, status: reconciliation.status, refundStatus: "processed", duplicate: true };
      }
      if (reconciliation.refund_status === "failed") {
        fail("Razorpay rejected this refund; manual review is required", 409);
      }
      if (reconciliation.status !== "refund_pending") {
        fail("This reconciliation case is not eligible for an online refund", 409);
      }

      const linkedPayment = await client.query(
        `SELECT id,amount_paise FROM payments
         WHERE salon_id=$1 AND provider_ref=$2 AND payment_method='razorpay'
         FOR UPDATE`,
        [reconciliation.salon_id, reconciliation.provider_payment_id],
      );
      if (linkedPayment.rowCount) {
        paymentId = linkedPayment.rows[0].id;
        const existing = await client.query(
          "SELECT id,amount_paise FROM refunds WHERE idempotency_key=$1 FOR UPDATE",
          [reconciliation.refund_idempotency_key],
        );
        if (existing.rowCount && Number(existing.rows[0].amount_paise) !== Number(reconciliation.amount_paise)) {
          fail("Stored reconciliation refund amount does not match the payment", 409);
        }
        if (!existing.rowCount) {
          const refunded = await client.query(
            `SELECT COALESCE(sum(amount_paise),0)::bigint AS total
             FROM refunds WHERE payment_id=$1 AND status NOT IN ('failed','cancelled')`,
            [paymentId],
          );
          if (BigInt(refunded.rows[0].total) + BigInt(reconciliation.amount_paise)
            > BigInt(linkedPayment.rows[0].amount_paise)) {
            fail("Other refunds already consume the remaining captured amount", 409);
          }
          await client.query(
            `INSERT INTO refunds(payment_id,amount_inr,amount_paise,status,idempotency_key)
             VALUES($1,$2,$3,'reconciliation_required',$4)`,
            [paymentId, amountToInr(BigInt(reconciliation.amount_paise)),
              reconciliation.amount_paise, reconciliation.refund_idempotency_key],
          );
        }
      }
      await client.query(
        `UPDATE payment_reconciliation_cases SET
           refund_status='reconciliation_required',attempt_count=attempt_count+1,updated_at=now()
         WHERE id=$1`,
        [caseId],
      );
      await client.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'payment_reconciliation_refund_requested','payment_reconciliation_case',$3,$4)`,
        [reconciliation.salon_id, actorId, caseId,
          { providerPaymentId: reconciliation.provider_payment_id, amountPaise: reconciliation.amount_paise }],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    let providerRefund;
    try {
      providerRefund = await submitRazorpayRefund({
        fetchImpl,
        keyId: config.keyId,
        keySecret: config.keySecret,
        paymentId: reconciliation.provider_payment_id,
        amountPaise: Number(reconciliation.amount_paise),
        idempotencyKey: reconciliation.refund_idempotency_key,
        refundId: reconciliation.id,
      });
    } catch (error) {
      const statusCode = Number(error?.statusCode);
      const definitiveFailure = statusCode >= 400 && statusCode < 500
        && statusCode !== 408 && statusCode !== 409;
      const refundStatus = definitiveFailure ? "failed" : "reconciliation_required";
      await pool.query(
        `UPDATE payment_reconciliation_cases SET refund_status=$2,
           status=CASE WHEN $2='failed' THEN 'manual_review' ELSE 'refund_pending' END,
           last_error_code=$3,updated_at=now() WHERE id=$1`,
        [caseId, refundStatus,
          /^[A-Za-z0-9_-]{1,64}$/.test(error?.error?.code || error?.code || "")
            ? (error.error?.code || error.code) : "provider_refund_failed"],
      );
      if (paymentId) {
        await pool.query(
          "UPDATE refunds SET status=$2 WHERE payment_id=$1 AND idempotency_key=$3",
          [paymentId, refundStatus, reconciliation.refund_idempotency_key],
        );
      }
      fail(definitiveFailure
        ? "Razorpay rejected this refund; manual review is required"
        : "Razorpay refund outcome is unknown; retry this reconciliation case to safely check it", 503);
    }
    if (!providerRefund?.id) {
      await pool.query(
        `UPDATE payment_reconciliation_cases SET refund_status='reconciliation_required',
           status='refund_pending',last_error_code='provider_response_missing_id',updated_at=now()
         WHERE id=$1`,
        [caseId],
      );
      if (paymentId) {
        await pool.query(
          "UPDATE refunds SET status='reconciliation_required' WHERE payment_id=$1 AND idempotency_key=$2",
          [paymentId, reconciliation.refund_idempotency_key],
        );
      }
      fail("Razorpay accepted an unconfirmed refund response; retry this reconciliation case", 503);
    }
    const refundStatus = providerRefund.status === "processed" ? "processed"
      : providerRefund.status === "failed" ? "failed" : "pending";
    const caseStatus = refundStatus === "processed" ? "refunded"
      : refundStatus === "failed" ? "manual_review" : "refund_pending";
    const updateClient = await pool.connect();
    try {
      await updateClient.query("BEGIN");
      await updateClient.query(
        `UPDATE payment_reconciliation_cases SET refund_status=$2,status=$3,
           provider_refund_id=$4,last_error_code=NULL,updated_at=now(),
           resolved_at=CASE WHEN $3='refunded' THEN now() ELSE resolved_at END
         WHERE id=$1`,
        [caseId, refundStatus, caseStatus, providerRefund.id],
      );
      if (paymentId) {
        await updateClient.query(
          `UPDATE refunds SET provider_ref=$3,status=$4
           WHERE payment_id=$1 AND idempotency_key=$2`,
          [paymentId, reconciliation.refund_idempotency_key, providerRefund.id, refundStatus],
        );
      }
      await updateClient.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'payment_reconciliation_refund_response','payment_reconciliation_case',$3,$4)`,
        [reconciliation.salon_id, actorId, caseId, { providerStatus: refundStatus }],
      );
      await updateClient.query("COMMIT");
    } catch (error) {
      await updateClient.query("ROLLBACK").catch(() => {});
      fail("Razorpay accepted the refund but its reconciliation response could not be stored", 503);
    } finally {
      updateClient.release();
    }
    return { id: caseId, status: caseStatus, refundStatus, providerRefundId: providerRefund.id };
  }

  async function reconcilePaymentCase({ caseId, actorId }) {
    if (!uuid.test(caseId || "") || !uuid.test(actorId || "")) {
      fail("A valid reconciliation case and actor are required", 400);
    }
    const found = await pool.query(
      `SELECT reconciliation.*,attempt.provider_order_id,attempt.status AS attempt_status
       FROM payment_reconciliation_cases reconciliation
       JOIN payment_attempts attempt ON attempt.id=reconciliation.payment_attempt_id
       WHERE reconciliation.id=$1`,
      [caseId],
    );
    if (!found.rowCount) fail("Payment reconciliation case not found", 404);
    const reconciliation = found.rows[0];
    if (reconciliation.status === "resolved") {
      return { id: caseId, status: "resolved", duplicate: true };
    }
    if (reconciliation.reason !== "confirmation_failed") {
      fail("This reconciliation case must be resolved through its refund workflow", 409);
    }
    if (!razorpay?.payments?.fetch || !reconciliation.provider_order_id) {
      fail("Razorpay payment reconciliation is unavailable", 503);
    }
    let payment;
    try {
      payment = await razorpay.payments.fetch(reconciliation.provider_payment_id);
    } catch {
      await pool.query(
        `UPDATE payment_reconciliation_cases SET attempt_count=attempt_count+1,
           last_error_code='provider_status_unavailable',updated_at=now() WHERE id=$1`,
        [caseId],
      );
      fail("Razorpay payment status is temporarily unavailable; the case remains open", 503);
    }
    try {
      const result = await finalizeCapturedPayment(
        reconciliation.payment_attempt_id, payment, "admin_reconciliation",
      );
      const resolved = result.status === "captured";
      await pool.query(
        `UPDATE payment_reconciliation_cases SET
           status=CASE WHEN $2 THEN 'resolved' ELSE 'refund_pending' END,
           reason=CASE WHEN $2 THEN reason ELSE 'late_capture' END,
           last_error_code=NULL,updated_at=now(),
           resolved_at=CASE WHEN $2 THEN now() ELSE resolved_at END
         WHERE id=$1`,
        [caseId, resolved],
      );
      await pool.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'payment_reconciliation_case_updated','payment_reconciliation_case',$3,$4)`,
        [reconciliation.salon_id, actorId, caseId, { status: resolved ? "resolved" : "refund_pending" }],
      );
      return { id: caseId, status: resolved ? "resolved" : "refund_pending", paymentStatus: result.status };
    } catch (error) {
      await pool.query(
        `UPDATE payment_reconciliation_cases SET attempt_count=attempt_count+1,
           last_error_code=$2,updated_at=now() WHERE id=$1`,
        [caseId,
          /^[A-Za-z0-9_-]{1,64}$/.test(error?.code || error?.error?.code || "")
            ? (error.code || error.error.code) : "confirmation_failed"],
      );
      throw error;
    }
  }

  async function consumeRateLimit(userId, scope, { limit, windowSeconds }) {
    if (!uuid.test(userId || "") || !["booking_order","subscription_order","payment_verify","refund"].includes(scope)
      || !Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowSeconds) || windowSeconds < 1) {
      throw new TypeError("Invalid payment rate-limit request");
    }
    const result = await pool.query(
      `INSERT INTO payment_rate_limits(user_id,scope,window_started_at,request_count)
       VALUES($1,$2,now(),$3)
       ON CONFLICT(user_id,scope) DO UPDATE SET
         request_count=CASE
           WHEN payment_rate_limits.window_started_at<=now()-($4*interval '1 second') THEN 1
           ELSE payment_rate_limits.request_count+1
         END,
         window_started_at=CASE
           WHEN payment_rate_limits.window_started_at<=now()-($4*interval '1 second') THEN now()
           ELSE payment_rate_limits.window_started_at
         END
       RETURNING request_count`,
      [userId, scope, 1, windowSeconds],
    );
    return Number(result.rows[0].request_count) <= limit;
  }

  async function receiveWebhook({ rawBody, signature, eventId }) {
    if (!verifyWebhookSignature(rawBody, signature, config.webhookSecret)) {
      fail("Invalid Razorpay webhook signature", 400);
    }
    if (typeof eventId !== "string" || !eventId.trim() || eventId.length > 200) {
      fail("Razorpay event identifier is required", 400);
    }
    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      fail("Invalid Razorpay webhook payload", 400);
    }
    if (typeof event.event !== "string") fail("Invalid Razorpay webhook event", 400);
    const inserted = await pool.query(
      `INSERT INTO payment_webhook_events(provider_event_id,event_type,payload,processing_status)
       VALUES($1,$2,$3,'processing')
       ON CONFLICT(provider_event_id) DO UPDATE SET
         event_type=EXCLUDED.event_type,payload=EXCLUDED.payload,
         processing_status='processing',last_error_code=NULL
       WHERE payment_webhook_events.processing_status IN ('failed','received')
       RETURNING provider_event_id`,
      [eventId, event.event, event],
    );
    if (!inserted.rowCount) {
      const previous = await pool.query(
        "SELECT processing_status FROM payment_webhook_events WHERE provider_event_id=$1",
        [eventId],
      );
      if (previous.rows[0]?.processing_status === "processed") return { duplicate: true };
      fail("This webhook event is already being processed", 409);
    }
    let capturedReconciliation;
    try {
      if (event.event === "payment.captured") {
        const entity = event.payload?.payment?.entity;
        if (!entity?.order_id || !entity?.id) fail("Captured payment event is incomplete", 400);
        const found = await pool.query(
          "SELECT id FROM payment_attempts WHERE provider_order_id=$1",
          [entity.order_id],
        );
        if (found.rowCount && razorpay?.payments?.fetch) {
          const authoritative = await razorpay.payments.fetch(entity.id);
          capturedReconciliation = {
            attemptId: found.rows[0].id,
            providerPayment: authoritative,
          };
          await finalizeCapturedPayment(found.rows[0].id, authoritative, "webhook");
        }
      } else if (event.event === "payment.authorized") {
        const entity = event.payload?.payment?.entity;
        if (entity?.order_id) await pool.query(
          `UPDATE payment_attempts SET status='authorized',updated_at=now()
           WHERE provider_order_id=$1 AND status='created'`,
          [entity.order_id],
        );
      } else if (event.event === "payment.failed") {
        const entity = event.payload?.payment?.entity;
        if (entity?.subscription_id && entity?.id) {
          const recurring = await pool.query(
            `SELECT subscription.id,subscription.salon_id,subscription.plan_id,
                    subscription.consent_user_id,plan.grace_period_days
             FROM subscriptions subscription
             JOIN subscription_plans plan ON plan.id=subscription.plan_id
             WHERE subscription.provider_subscription_id=$1`,
            [entity.subscription_id],
          );
          if (recurring.rowCount && Number(entity.amount) > 0) {
            await pool.query(
              `INSERT INTO subscription_transactions(
                 subscription_id,salon_id,customer_id,amount_paise,status,
                 provider_payment_id,failure_code
               ) VALUES($1,$2,$3,$4,'failed',$5,'provider_payment_failed')
               ON CONFLICT(provider_payment_id) DO NOTHING`,
              [recurring.rows[0].id, recurring.rows[0].salon_id,
                recurring.rows[0].consent_user_id, Number(entity.amount), entity.id],
            );
            await pool.query(
              `UPDATE subscriptions SET status='halted',
                 grace_ends_at=COALESCE(grace_ends_at,now()+($2::integer * interval '1 day')),
                 provider_status_updated_at=to_timestamp($3),updated_at=now()
               WHERE id=$1 AND (provider_status_updated_at IS NULL
                 OR provider_status_updated_at<=to_timestamp($3))`,
              [recurring.rows[0].id, recurring.rows[0].grace_period_days,
                Number(event.created_at) || Math.floor(Date.now() / 1000)],
            );
          }
        }
        if (entity?.order_id) {
          const failed = await pool.query(
            `UPDATE payment_attempts SET status='failed',failure_code='provider_payment_failed',updated_at=now()
             WHERE provider_order_id=$1 AND status IN ('created','authorized') RETURNING id,appointment_id,salon_id,customer_id`,
            [entity.order_id],
          );
          for (const attempt of failed.rows) {
            await pool.query(
              "UPDATE appointments SET status='cancelled',updated_at=now() WHERE id=$1 AND status='payment_pending'",
              [attempt.appointment_id],
            );
            await pool.query(
              `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
               VALUES(gen_random_uuid(),$1,$2,'booking_payment_failed','payment_attempt',$3,'{}')`,
              [attempt.salon_id, attempt.customer_id, attempt.id],
            );
          }
        }
      } else if (["refund.created","refund.processed","refund.failed"].includes(event.event)) {
        const refund = event.payload?.refund?.entity;
        if (refund?.id) {
          const status = event.event === "refund.processed" ? "processed"
            : event.event === "refund.failed" ? "failed" : "pending";
          await pool.query(
            `UPDATE refunds SET status=$2
             WHERE provider_ref=$1 AND status <> 'processed'
               AND (status <> 'failed' OR $2='processed')`,
            [refund.id, status],
          );
          await pool.query(
            `UPDATE payment_reconciliation_cases SET
               refund_status=$2,
               status=CASE WHEN $2='processed' THEN 'refunded'
                 WHEN $2='failed' THEN 'manual_review' ELSE status END,
               resolved_at=CASE WHEN $2='processed' THEN now() ELSE resolved_at END,
               updated_at=now()
             WHERE provider_refund_id=$1
               AND refund_status <> 'processed'
               AND (refund_status <> 'failed' OR $2='processed')`,
            [refund.id, status],
          );
        }
      } else if (["transfer.processed","transfer.failed","transfer.reversed"].includes(event.event)) {
        const transfer = event.payload?.transfer?.entity;
        if (transfer?.id) {
          const status = event.event === "transfer.processed" ? "processed"
            : event.event === "transfer.reversed" ? "reversed" : "failed";
          await pool.query(
            `UPDATE payment_transfers SET status=$2,updated_at=now()
             WHERE provider_transfer_id=$1 AND status <> 'reversed'
               AND (status <> 'processed' OR $2='reversed')`,
            [transfer.id, status],
          );
        }
      } else if (["settlement.processed","settlement.failed"].includes(event.event)) {
        const settlementId = event.payload?.settlement?.entity?.id;
        if (settlementId) {
          const settlementStatus = event.event === "settlement.processed" ? "settled" : "failed";
          await pool.query(
            `UPDATE payment_transfers SET settlement_status=$2,provider_settlement_id=$1,updated_at=now()
             WHERE (provider_settlement_id=$1 OR provider_transfer_id=ANY($3::text[]))
               AND (settlement_status <> 'settled' OR $2='settled')`,
            [settlementId, settlementStatus, event.payload?.settlement?.entity?.transfer_ids || []],
          );
        }
      } else if (event.event.startsWith("subscription.")) {
        const subscription = event.payload?.subscription?.entity;
        const statuses = {
          "subscription.authenticated": "authenticated",
          "subscription.activated": "active",
          "subscription.charged": "active",
          "subscription.pending": "pending",
          "subscription.halted": "halted",
          "subscription.cancelled": "cancelled",
          "subscription.completed": "completed",
        };
        if (subscription?.id && statuses[event.event]) {
          const recurring = await pool.query(
            `SELECT subscription.id,subscription.salon_id,subscription.plan_id,
                    subscription.consent_user_id,plan.grace_period_days
             FROM subscriptions subscription
             JOIN subscription_plans plan ON plan.id=subscription.plan_id
             WHERE subscription.provider_subscription_id=$1`,
            [subscription.id],
          );
          if (recurring.rowCount) {
            const eventSeconds = Number(event.created_at) || Math.floor(Date.now() / 1000);
            const nextStatus = statuses[event.event];
            const cancelled = nextStatus === "cancelled" || nextStatus === "completed";
            await pool.query(
              `UPDATE subscriptions SET status=$2::varchar,
                 auto_renew=CASE WHEN $3 THEN false ELSE auto_renew END,
                 cancelled_at=CASE WHEN $3 THEN COALESCE(cancelled_at,now()) ELSE cancelled_at END,
                 starts_at=COALESCE(to_timestamp($4),starts_at),
                 ends_at=COALESCE(to_timestamp($5),ends_at),
                 grace_ends_at=CASE
                   WHEN $2::varchar='halted' THEN COALESCE(grace_ends_at,
                     now()+(($6::integer) * interval '1 day'))
                   WHEN $2::varchar='active' THEN NULL
                   ELSE grace_ends_at END,
                 provider_status_updated_at=to_timestamp($7),updated_at=now()
               WHERE id=$1 AND (provider_status_updated_at IS NULL
                 OR provider_status_updated_at<=to_timestamp($7))`,
              [recurring.rows[0].id, nextStatus, cancelled,
                Number(subscription.current_start) || null,
                Number(subscription.current_end) || null,
                recurring.rows[0].grace_period_days, eventSeconds],
            );
            const payment = event.payload?.payment?.entity;
            if (event.event === "subscription.charged" && payment?.id && Number(payment.amount) > 0) {
              await pool.query(
                `INSERT INTO subscription_transactions(
                   subscription_id,salon_id,customer_id,amount_paise,status,
                   provider_payment_id,provider_invoice_id,billing_period_start,billing_period_end
                 ) VALUES($1,$2,$3,$4,'paid',$5,$6,to_timestamp($7),to_timestamp($8))
                 ON CONFLICT(provider_payment_id) DO NOTHING`,
                [recurring.rows[0].id, recurring.rows[0].salon_id,
                  recurring.rows[0].consent_user_id, Number(payment.amount), payment.id,
                  payment.invoice_id || null,
                  Number(subscription.current_start) || null,
                  Number(subscription.current_end) || null],
              );
            }
            await pool.query(
              `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
               VALUES(gen_random_uuid(),$1,$2,$3,'subscription',$4,$5)`,
              [recurring.rows[0].salon_id, recurring.rows[0].consent_user_id,
                `razorpay_${event.event.replace(".", "_")}`, recurring.rows[0].id,
                { providerEventId: eventId }],
            );
          }
        }
      }
      await pool.query(
        "UPDATE payment_webhook_events SET processing_status='processed',processed_at=now() WHERE provider_event_id=$1",
        [eventId],
      );
      return { received: true };
    } catch (error) {
      if (capturedReconciliation?.providerPayment?.status === "captured"
        && capturedReconciliation.providerPayment.captured === true) {
        const currentAttempt = await pool.query(
          "SELECT status FROM payment_attempts WHERE id=$1",
          [capturedReconciliation.attemptId],
        );
        if (currentAttempt.rows[0]?.status !== "captured") {
          await persistReconciliationCase({
            ...capturedReconciliation,
            reason: "confirmation_failed",
            status: "manual_review",
            errorCode: error?.code || error?.error?.code,
            source: "webhook",
          });
        }
      }
      await pool.query(
        "UPDATE payment_webhook_events SET processing_status='failed',last_error_code='processing_failed' WHERE provider_event_id=$1",
        [eventId],
      );
      throw error;
    }
  }

  async function expireReservations() {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `WITH expired AS (
         UPDATE payment_attempts
         SET status='expired',updated_at=now()
         WHERE status IN ('creating','created','authorized','order_unknown') AND expires_at<=now()
         RETURNING id,appointment_id,salon_id,customer_id
       )
       UPDATE appointments appointment
       SET status='cancelled',updated_at=now()
       FROM expired
       WHERE appointment.id=expired.appointment_id AND appointment.status='payment_pending'
       RETURNING expired.id,expired.salon_id,expired.customer_id`,
      );
      for (const row of result.rows) {
        await client.query(
          "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'booking_payment_reservation_expired','payment_attempt',$3,'{}')",
          [row.salon_id, row.customer_id, row.id],
        );
      }
      await client.query("COMMIT");
      return result.rowCount;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({
    bookingQuote,
    createBookingOrder,
    createSubscriptionOrder,
    createRecurringSubscription,
    verifyRecurringAuthorization,
    reconcileRecurringSubscription,
    cancelRecurringSubscription,
    verifyPayment,
    receiveWebhook,
    expireReservations,
    getAttempt: requirePaymentAttempt,
    getPaymentStatus,
    cancelPaymentAttempt,
    refundPayment,
    refundReconciliationCase,
    reconcilePaymentCase,
    consumeRateLimit,
  });
}
