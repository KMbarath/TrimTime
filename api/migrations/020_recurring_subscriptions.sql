ALTER TABLE subscriptions
  ADD COLUMN provider_status_updated_at timestamptz,
  ADD COLUMN provider_request_key text,
  ADD COLUMN provider_authorization_url text,
  ADD COLUMN cancel_at_cycle_end boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX subscriptions_provider_request_key_idx
  ON subscriptions(salon_id, provider_request_key)
  WHERE provider_request_key IS NOT NULL;

ALTER TABLE subscription_plans
  ADD COLUMN recurring_total_count integer NOT NULL DEFAULT 999
    CHECK (recurring_total_count BETWEEN 1 AND 999);
