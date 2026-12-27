import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import { assertDisposableTestDatabase } from "../config.js";
import { createPaymentService } from "../payments.js";

const databaseUrl = process.env.TRIMTIME_PG_TEST_URL;

test("subscription checkout cannot charge for a different plan while an existing plan is active", {
  skip: !databaseUrl && "TRIMTIME_PG_TEST_URL not configured",
}, async () => {
  assertDisposableTestDatabase(databaseUrl);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const ownerId = crypto.randomUUID();
  const salonId = crypto.randomUUID();
  const currentPlanId = crypto.randomUUID();
  const requestedPlanId = crypto.randomUUID();
  const subscriptionId = crypto.randomUUID();
  const idempotencyKey = `plan-mismatch-${crypto.randomUUID()}`;
  let orderProviderCalled = false;

  try {
    await pool.query("INSERT INTO users(id,phone,role) VALUES($1,$2,'owner')", [
      ownerId, `+1999${Date.now()}${Math.floor(Math.random() * 1000)}`,
    ]);
    await pool.query("INSERT INTO salons(id,name,status) VALUES($1,'Payment test salon','active')", [salonId]);
    await pool.query(
      `INSERT INTO subscription_plans(id,name,price_inr,price_paise,billing_interval,active)
       VALUES($1,'Current paid plan',100,10000,'month',true),
             ($2,'Other paid plan',1,100,'year',true)`,
      [currentPlanId, requestedPlanId],
    );
    await pool.query(
      `INSERT INTO subscriptions(id,salon_id,plan_id,status,starts_at,ends_at,auto_renew,updated_at)
       VALUES($1,$2,$3,'active',now(),now()+interval '1 month',false,now())`,
      [subscriptionId, salonId, currentPlanId],
    );

    const service = createPaymentService({
      pool,
      appointments: {},
      config: {
        enabled: true,
        ownerSubscriptionsEnabled: true,
        keyId: "rzp_test_fixture",
        keySecret: "test-secret",
      },
      razorpay: {
        orders: {
          create: async () => {
            orderProviderCalled = true;
            throw new Error("Order provider must not be called for a mismatched plan");
          },
        },
      },
    });

    await assert.rejects(service.createSubscriptionOrder({
      customerId: ownerId,
      salonId,
      planId: requestedPlanId,
      idempotencyKey,
    }), { status: 409 });

    assert.equal(orderProviderCalled, false);
    const unchanged = await pool.query(
      "SELECT plan_id FROM subscriptions WHERE id=$1",
      [subscriptionId],
    );
    assert.equal(unchanged.rows[0].plan_id, currentPlanId);
    const attempts = await pool.query(
      "SELECT id FROM payment_attempts WHERE customer_id=$1 AND idempotency_key=$2",
      [ownerId, idempotencyKey],
    );
    assert.equal(attempts.rowCount, 0);
  } finally {
    await pool.query("DELETE FROM subscriptions WHERE id=$1", [subscriptionId]);
    await pool.query("DELETE FROM salons WHERE id=$1", [salonId]);
    await pool.query("DELETE FROM subscription_plans WHERE id=ANY($1::uuid[])", [[currentPlanId, requestedPlanId]]);
    await pool.query("DELETE FROM users WHERE id=$1", [ownerId]);
    await pool.end();
  }
});

test("refund timeouts remain reconcilable and reuse the same provider idempotency key", {
  skip: !databaseUrl && "TRIMTIME_PG_TEST_URL not configured",
}, async () => {
  assertDisposableTestDatabase(databaseUrl);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const ownerId = crypto.randomUUID();
  const salonId = crypto.randomUUID();
  const paymentId = crypto.randomUUID();
  const idempotencyKey = `refund-retry-${crypto.randomUUID()}`;
  const providerKeys = [];
  let providerCalls = 0;

  try {
    await pool.query("INSERT INTO users(id,phone,role) VALUES($1,$2,'owner')", [
      ownerId, `+1888${Date.now()}${Math.floor(Math.random() * 1000)}`,
    ]);
    await pool.query("INSERT INTO salons(id,name,status) VALUES($1,'Refund test salon','active')", [salonId]);
    await pool.query(
      `INSERT INTO payments(
         id,salon_id,customer_id,amount_inr,status,provider_ref,amount_paise,currency,payment_type,payment_method
       ) VALUES($1,$2,$3,10,'paid','pay_fixture',1000,'INR','booking','razorpay')`,
      [paymentId, salonId, ownerId],
    );
    const service = createPaymentService({
      pool,
      appointments: {},
      config: {
        enabled: true,
        keyId: "rzp_test_fixture",
        keySecret: "test-secret",
      },
      fetchImpl: async (_url, options) => {
        providerCalls += 1;
        providerKeys.push(options.headers["X-Refund-Idempotency"]);
        if (providerCalls === 1) throw new Error("simulated network timeout");
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: "rfnd_fixture", status: "processed" }),
        };
      },
    });
    const request = {
      paymentId,
      salonId,
      actorId: ownerId,
      amountPaise: 1000,
      idempotencyKey,
    };

    await assert.rejects(service.refundPayment(request), /outcome is unknown/);
    await assert.rejects(service.refundPayment({
      ...request,
      idempotencyKey: `refund-other-${crypto.randomUUID()}`,
    }), /exceeds the remaining captured amount/);
    assert.equal(providerCalls, 1);
    const retry = await service.refundPayment(request);
    assert.equal(retry.status, "processed");
    assert.equal(retry.providerRefundId, "rfnd_fixture");
    assert.equal(providerCalls, 2);
    assert.equal(providerKeys[0], providerKeys[1]);

    const persisted = await pool.query(
      "SELECT count(*)::int AS count,status FROM refunds WHERE payment_id=$1 GROUP BY status",
      [paymentId],
    );
    assert.equal(persisted.rowCount, 1);
    assert.equal(persisted.rows[0].count, 1);
    assert.equal(persisted.rows[0].status, "processed");
    const duplicate = await service.refundPayment(request);
    assert.equal(duplicate.duplicate, true);
    assert.equal(providerCalls, 2);
  } finally {
    await pool.query("DELETE FROM refunds WHERE payment_id=$1", [paymentId]);
    await pool.query("DELETE FROM payments WHERE id=$1", [paymentId]);
    await pool.query("DELETE FROM audit_logs WHERE salon_id=$1 OR actor_id=$2", [salonId, ownerId]);
    await pool.query("DELETE FROM salons WHERE id=$1", [salonId]);
    await pool.query("DELETE FROM users WHERE id=$1", [ownerId]);
    await pool.end();
  }
});

test("recurring subscriptions persist consent, deduplicate checkout, process renewals and cancel", {
  skip: !databaseUrl && "TRIMTIME_PG_TEST_URL not configured",
}, async () => {
  assertDisposableTestDatabase(databaseUrl);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const ownerId = crypto.randomUUID();
  const salonId = crypto.randomUUID();
  const planId = crypto.randomUUID();
  const idempotencyKey = `recurring-${crypto.randomUUID()}`;
  const providerSubscriptionId = `sub_${crypto.randomBytes(8).toString("hex")}`;
  const eventIds = [];
  let createCalls = 0;
  let cancelCalls = 0;
  const providerSubscription = {
    id: providerSubscriptionId,
    plan_id: "plan_fixture123",
    status: "active",
    current_start: Math.floor(Date.now() / 1000),
    current_end: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
  };
  const service = createPaymentService({
    pool,
    appointments: {},
    config: {
      enabled: true,
      ownerSubscriptionsEnabled: true,
      razorpaySubscriptionsEnabled: true,
      keyId: "rzp_test_fixture",
      keySecret: "test-secret",
      webhookSecret: "webhook-secret",
    },
    razorpay: {
      subscriptions: {
        create: async () => {
          createCalls += 1;
          return { ...providerSubscription, status: "created", short_url: "https://checkout.invalid/subscription" };
        },
        fetch: async () => providerSubscription,
        cancel: async () => {
          cancelCalls += 1;
          providerSubscription.status = "cancelled";
          return { ...providerSubscription };
        },
      },
    },
  });

  async function sendWebhook(event, createdAt, replay = {}) {
    const eventId = replay.eventId || `evt_${crypto.randomUUID()}`;
    if (!eventIds.includes(eventId)) eventIds.push(eventId);
    const rawBody = Buffer.from(JSON.stringify({
      event,
      created_at: createdAt,
      payload: {
        subscription: { entity: { ...providerSubscription } },
        ...(event === "subscription.charged" && {
          payment: { entity: {
            id: replay.paymentId || `pay_${crypto.randomUUID().replaceAll("-", "")}`,
            amount: 12500,
          } },
        }),
        ...(event === "payment.failed" && {
          payment: { entity: {
            id: replay.paymentId || `pay_${crypto.randomUUID().replaceAll("-", "")}`,
            amount: 12500,
            subscription_id: providerSubscriptionId,
          } },
        }),
      },
    }));
    const signature = crypto.createHmac("sha256", "webhook-secret").update(rawBody).digest("hex");
    return service.receiveWebhook({ rawBody, signature, eventId });
  }

  try {
    await pool.query("INSERT INTO users(id,phone,role) VALUES($1,$2,'owner')", [
      ownerId, `+1777${Date.now()}${Math.floor(Math.random() * 1000)}`,
    ]);
    await pool.query("INSERT INTO salons(id,name,status) VALUES($1,'Recurring test salon','active')", [salonId]);
    await pool.query(
      `INSERT INTO subscription_plans(
         id,name,price_inr,price_paise,billing_interval,active,beta_access,
         recurring_enabled,razorpay_plan_id,recurring_total_count,grace_period_days
       ) VALUES($1,'Monthly recurring test',125,12500,'month',true,false,true,'plan_fixture123',12,5)`,
      [planId],
    );

    const request = {
      customerId: ownerId,
      salonId,
      planId,
      idempotencyKey,
      autoRenew: true,
      consentVersion: "recurring-v1",
    };
    const created = await service.createRecurringSubscription(request);
    assert.equal(created.status, "authorization_pending");
    assert.equal(created.providerSubscriptionId, providerSubscriptionId);
    assert.equal(created.autoRenew, true);
    const duplicate = await service.createRecurringSubscription(request);
    assert.equal(duplicate.duplicate, true);
    assert.equal(createCalls, 1);
    const savedConsent = await pool.query(
      "SELECT auto_renew,consent_user_id,consent_version,consented_at FROM subscriptions WHERE id=$1",
      [created.id],
    );
    assert.equal(savedConsent.rows[0].auto_renew, true);
    assert.equal(savedConsent.rows[0].consent_user_id, ownerId);
    assert.equal(savedConsent.rows[0].consent_version, "recurring-v1");
    assert.ok(savedConsent.rows[0].consented_at);

    const paymentId = `pay_${crypto.randomBytes(8).toString("hex")}`;
    const signature = crypto.createHmac("sha256", "test-secret")
      .update(`${paymentId}|${providerSubscriptionId}`).digest("hex");
    const verified = await service.verifyRecurringAuthorization({
      subscriptionId: created.id,
      salonId,
      actorId: ownerId,
      providerSubscriptionId,
      paymentId,
      signature,
    });
    assert.equal(verified.status, "active");

    await sendWebhook("subscription.halted", Math.floor(Date.now() / 1000) - 60);
    let current = await pool.query("SELECT status FROM subscriptions WHERE id=$1", [created.id]);
    assert.equal(current.rows[0].status, "active", "an older webhook cannot overwrite a verified newer state");

    const eventTime = Math.floor(Date.now() / 1000) + 1;
    await sendWebhook("payment.failed", eventTime);
    current = await pool.query(
      "SELECT status,grace_ends_at FROM subscriptions WHERE id=$1",
      [created.id],
    );
    assert.equal(current.rows[0].status, "halted");
    assert.ok(current.rows[0].grace_ends_at);

    const chargeReplay = {
      eventId: `evt_${crypto.randomUUID()}`,
      paymentId: `pay_${crypto.randomUUID().replaceAll("-", "")}`,
    };
    await sendWebhook("subscription.charged", eventTime + 1, chargeReplay);
    current = await pool.query(
      `SELECT status,grace_ends_at,
         (SELECT count(*)::int FROM subscription_transactions WHERE subscription_id=$1 AND status='paid') AS paid_count
       FROM subscriptions WHERE id=$1`,
      [created.id],
    );
    assert.equal(current.rows[0].status, "active");
    assert.equal(current.rows[0].grace_ends_at, null);
    assert.equal(current.rows[0].paid_count, 1);
    await sendWebhook("subscription.charged", eventTime + 1, chargeReplay);
    const paidAgain = await pool.query(
      "SELECT count(*)::int AS count FROM subscription_transactions WHERE subscription_id=$1 AND status='paid'",
      [created.id],
    );
    assert.equal(paidAgain.rows[0].count, 1, "duplicate renewal webhook must not add another charge record");

    const cancelled = await service.cancelRecurringSubscription({
      subscriptionId: created.id,
      salonId,
      actorId: ownerId,
      cancelAtCycleEnd: false,
    });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.autoRenew, false);
    const duplicateCancellation = await service.cancelRecurringSubscription({
      subscriptionId: created.id,
      salonId,
      actorId: ownerId,
      cancelAtCycleEnd: false,
    });
    assert.equal(duplicateCancellation.duplicate, true);
    assert.equal(cancelCalls, 1);
  } finally {
    await pool.query("DELETE FROM payment_webhook_events WHERE provider_event_id=ANY($1::text[])", [eventIds]);
    await pool.query("DELETE FROM audit_logs WHERE resource_id IN (SELECT id::text FROM subscriptions WHERE salon_id=$1)", [salonId]);
    await pool.query("DELETE FROM subscription_transactions WHERE salon_id=$1", [salonId]);
    await pool.query("DELETE FROM subscriptions WHERE salon_id=$1", [salonId]);
    await pool.query("DELETE FROM subscription_plans WHERE id=$1", [planId]);
    await pool.query("DELETE FROM salons WHERE id=$1", [salonId]);
    await pool.query("DELETE FROM users WHERE id=$1", [ownerId]);
    await pool.end();
  }
});
