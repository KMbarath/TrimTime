DO $$
DECLARE has_rows boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM payment_attempts)
     OR EXISTS (SELECT 1 FROM payment_webhook_events)
     OR EXISTS (SELECT 1 FROM payment_rate_limits)
     OR EXISTS (SELECT 1 FROM subscription_transactions)
     OR EXISTS (SELECT 1 FROM payment_transfers)
     OR EXISTS (SELECT 1 FROM salon_payment_accounts)
     OR EXISTS (SELECT 1 FROM salon_payment_settings) THEN
    RAISE EXCEPTION 'Payment migration rollback blocked: payment-related records exist; export and reconcile them before rollback';
  END IF;
  IF to_regclass('payment_reconciliation_cases') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM payment_reconciliation_cases)' INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION 'Payment migration rollback blocked: payment reconciliation cases exist; export and resolve them before rollback';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM payments WHERE payment_attempt_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM refunds WHERE provider_ref IS NOT NULL OR idempotency_key IS NOT NULL)
     OR EXISTS (SELECT 1 FROM subscriptions WHERE provider_subscription_id IS NOT NULL OR cancelled_at IS NOT NULL OR grace_ends_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Payment migration rollback blocked: payment provider data exists; export and reconcile it before rollback';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='subscriptions' AND column_name='consented_at'
  ) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM subscriptions WHERE consented_at IS NOT NULL)' INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION 'Payment migration rollback blocked: recurring billing consent records exist';
    END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='subscription_plans' AND column_name='razorpay_plan_id'
  ) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM subscription_plans WHERE razorpay_plan_id IS NOT NULL OR recurring_enabled)' INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION 'Payment migration rollback blocked: recurring plan configuration exists';
    END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='subscriptions' AND column_name='auto_renew'
  ) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM subscriptions WHERE auto_renew)' INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION 'Payment migration rollback blocked: active recurring billing state exists';
    END IF;
  END IF;
END $$;

DROP TABLE platform_payment_settings;
DROP INDEX IF EXISTS payment_transfers_payment_idx;
DROP TABLE IF EXISTS payment_transfers;
DROP TABLE IF EXISTS subscription_transactions;
DROP TABLE IF EXISTS payment_rate_limits;
DROP TABLE IF EXISTS payment_webhook_events;
DROP INDEX IF EXISTS payment_reconciliation_pending_idx;
DROP TABLE IF EXISTS payment_reconciliation_cases;
ALTER TABLE payments DROP COLUMN IF EXISTS payment_attempt_id;
DROP TABLE IF EXISTS payment_attempts;
DROP TABLE IF EXISTS salon_payment_accounts;
DROP TABLE IF EXISTS salon_payment_settings;

DROP INDEX refunds_idempotency_key_idx;
ALTER TABLE refunds
  DROP CONSTRAINT refunds_amount_paise_nonnegative,
  DROP COLUMN idempotency_key,
  DROP COLUMN provider_ref,
  DROP COLUMN amount_paise;

ALTER TABLE payments
  DROP CONSTRAINT payments_currency_inr,
  DROP CONSTRAINT payments_amount_paise_nonnegative,
  DROP COLUMN payment_type,
  DROP COLUMN currency,
  DROP COLUMN amount_paise;

ALTER TABLE subscription_plans
  DROP COLUMN IF EXISTS razorpay_plan_id,
  DROP COLUMN IF EXISTS recurring_enabled,
  DROP COLUMN IF EXISTS beta_access,
  DROP COLUMN IF EXISTS max_branches,
  DROP COLUMN IF EXISTS grace_period_days,
  DROP COLUMN IF EXISTS trial_duration_days,
  DROP COLUMN IF EXISTS billing_interval,
  DROP COLUMN IF EXISTS price_paise;

ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_auto_renew_requires_consent,
  DROP COLUMN IF EXISTS consent_user_id,
  DROP COLUMN IF EXISTS consent_version,
  DROP COLUMN IF EXISTS consented_at,
  DROP COLUMN IF EXISTS grace_ends_at,
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS provider_subscription_id,
  DROP COLUMN IF EXISTS auto_renew;
