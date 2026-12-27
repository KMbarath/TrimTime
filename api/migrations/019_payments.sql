CREATE TABLE salon_payment_settings (
  salon_id uuid PRIMARY KEY REFERENCES salons(id) ON DELETE CASCADE,
  online_payments_enabled boolean NOT NULL DEFAULT false,
  advance_required boolean NOT NULL DEFAULT false,
  advance_type varchar(16) NOT NULL DEFAULT 'fixed'
    CHECK (advance_type IN ('fixed','percent')),
  advance_value numeric(12,2) NOT NULL DEFAULT 0 CHECK (advance_value >= 0),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (advance_type <> 'percent' OR advance_value <= 100)
);

CREATE TABLE salon_payment_accounts (
  salon_id uuid PRIMARY KEY REFERENCES salons(id) ON DELETE CASCADE,
  provider varchar(24) NOT NULL DEFAULT 'razorpay',
  provider_account_id text,
  verification_status varchar(24) NOT NULL DEFAULT 'not_started'
    CHECK (verification_status IN ('not_started','pending','verified','rejected','disabled')),
  settlement_eligible boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider, provider_account_id)
);

CREATE TABLE payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES users(id),
  salon_id uuid NOT NULL REFERENCES salons(id),
  branch_id uuid REFERENCES salon_branches(id),
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  subscription_id uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  purpose varchar(24) NOT NULL CHECK (purpose IN ('booking','subscription')),
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  service_total_paise bigint CHECK (service_total_paise IS NULL OR service_total_paise >= amount_paise),
  remaining_paise bigint CHECK (remaining_paise IS NULL OR remaining_paise >= 0),
  currency char(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status varchar(32) NOT NULL DEFAULT 'creating'
    CHECK (status IN (
      'creating','created','authorized','captured','failed','expired','late_capture',
      'refund_pending','refunded','order_unknown','capture_reconciliation_required'
    )),
  provider_order_id text UNIQUE,
  provider_payment_id text UNIQUE,
  provider_subscription_id text UNIQUE,
  expires_at timestamptz NOT NULL,
  captured_at timestamptz,
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id, idempotency_key)
);
CREATE INDEX payment_attempts_salon_created_idx
  ON payment_attempts(salon_id, created_at DESC);
CREATE INDEX payment_attempts_customer_created_idx
  ON payment_attempts(customer_id, created_at DESC);
CREATE INDEX payment_attempts_expiry_idx
  ON payment_attempts(expires_at)
  WHERE status IN ('creating','created','authorized','order_unknown');

CREATE TABLE payment_reconciliation_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_attempt_id uuid NOT NULL REFERENCES payment_attempts(id),
  salon_id uuid NOT NULL REFERENCES salons(id),
  customer_id uuid NOT NULL REFERENCES users(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  provider_payment_id text NOT NULL UNIQUE,
  reason varchar(48) NOT NULL
    CHECK (reason IN ('late_capture','confirmation_failed','duplicate_capture')),
  status varchar(32) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','resolved','refund_pending','refunded','manual_review')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  refund_idempotency_key text NOT NULL UNIQUE,
  provider_refund_id text UNIQUE,
  refund_status varchar(32) NOT NULL DEFAULT 'pending'
    CHECK (refund_status IN ('pending','processed','failed','reconciliation_required')),
  last_error_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX payment_reconciliation_pending_idx
  ON payment_reconciliation_cases(status,created_at)
  WHERE status IN ('pending','processing','refund_pending','manual_review');

CREATE TABLE payment_webhook_events (
  provider_event_id text PRIMARY KEY,
  event_type varchar(96) NOT NULL,
  payload jsonb NOT NULL,
  processing_status varchar(24) NOT NULL DEFAULT 'received'
    CHECK (processing_status IN ('received','processing','processed','failed')),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  last_error_code varchar(64)
);

CREATE TABLE payment_rate_limits (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope varchar(32) NOT NULL,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL CHECK (request_count >= 0),
  PRIMARY KEY(user_id, scope)
);

CREATE TABLE subscription_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES subscriptions(id),
  salon_id uuid NOT NULL REFERENCES salons(id),
  customer_id uuid NOT NULL REFERENCES users(id),
  payment_attempt_id uuid REFERENCES payment_attempts(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency char(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status varchar(24) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','paid','failed','refunded')),
  provider_payment_id text UNIQUE,
  provider_invoice_id text UNIQUE,
  billing_period_start timestamptz,
  billing_period_end timestamptz,
  failure_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_transactions_salon_created_idx
  ON subscription_transactions(salon_id, created_at DESC);

CREATE TABLE payment_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  salon_id uuid NOT NULL REFERENCES salons(id),
  provider_transfer_id text UNIQUE,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency char(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status varchar(24) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processed','failed','reversed','reconciliation_required')),
  settlement_status varchar(24) NOT NULL DEFAULT 'pending'
    CHECK (settlement_status IN ('pending','on_hold','settled','failed')),
  provider_settlement_id text,
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_transfers_salon_created_idx
  ON payment_transfers(salon_id, created_at DESC);
CREATE UNIQUE INDEX payment_transfers_payment_idx ON payment_transfers(payment_id);

ALTER TABLE payments
  ADD COLUMN amount_paise bigint,
  ADD COLUMN currency char(3) NOT NULL DEFAULT 'INR',
  ADD COLUMN payment_attempt_id uuid REFERENCES payment_attempts(id),
  ADD COLUMN payment_type varchar(24) NOT NULL DEFAULT 'in_person';
UPDATE payments
SET amount_paise = round(amount_inr * 100)::bigint
WHERE amount_paise IS NULL;
ALTER TABLE payments
  ADD CONSTRAINT payments_amount_paise_nonnegative
    CHECK (amount_paise IS NULL OR amount_paise >= 0),
  ADD CONSTRAINT payments_currency_inr
    CHECK (currency = 'INR');

ALTER TABLE refunds
  ADD COLUMN amount_paise bigint,
  ADD COLUMN provider_ref text,
  ADD COLUMN idempotency_key text;
UPDATE refunds
SET amount_paise = round(amount_inr * 100)::bigint
WHERE amount_paise IS NULL;
ALTER TABLE refunds
  ADD CONSTRAINT refunds_amount_paise_nonnegative
    CHECK (amount_paise IS NULL OR amount_paise >= 0);
CREATE UNIQUE INDEX refunds_idempotency_key_idx
  ON refunds(idempotency_key) WHERE idempotency_key IS NOT NULL;

ALTER TABLE subscription_plans
  ADD COLUMN price_paise bigint,
  ADD COLUMN billing_interval varchar(16) NOT NULL DEFAULT 'month'
    CHECK (billing_interval IN ('month','year')),
  ADD COLUMN trial_duration_days integer NOT NULL DEFAULT 0 CHECK (trial_duration_days >= 0),
  ADD COLUMN grace_period_days integer NOT NULL DEFAULT 0 CHECK (grace_period_days >= 0),
  ADD COLUMN max_branches integer CHECK (max_branches IS NULL OR max_branches > 0),
  ADD COLUMN beta_access boolean NOT NULL DEFAULT false,
  ADD COLUMN recurring_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN razorpay_plan_id text UNIQUE;
UPDATE subscription_plans
SET price_paise = round(price_inr * 100)::bigint
WHERE price_paise IS NULL;

ALTER TABLE subscriptions
  ADD COLUMN auto_renew boolean NOT NULL DEFAULT false,
  ADD COLUMN provider_subscription_id text UNIQUE,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN grace_ends_at timestamptz,
  ADD COLUMN consented_at timestamptz,
  ADD COLUMN consent_version varchar(32),
  ADD COLUMN consent_user_id uuid REFERENCES users(id),
  ADD CONSTRAINT subscriptions_auto_renew_requires_consent
    CHECK (auto_renew = false OR (consented_at IS NOT NULL AND consent_version IS NOT NULL AND consent_user_id IS NOT NULL));

CREATE TABLE platform_payment_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  beta_access_enabled boolean NOT NULL DEFAULT true,
  subscription_enforcement_enabled boolean NOT NULL DEFAULT false,
  platform_commission_enabled boolean NOT NULL DEFAULT false,
  platform_commission_basis_points integer NOT NULL DEFAULT 0
    CHECK (platform_commission_basis_points BETWEEN 0 AND 10000),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform_payment_settings(id) VALUES (1);
