DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM subscriptions
    WHERE provider_status_updated_at IS NOT NULL
       OR provider_request_key IS NOT NULL
       OR provider_authorization_url IS NOT NULL
       OR cancel_at_cycle_end
  ) THEN
    RAISE EXCEPTION 'Recurring subscription rollback blocked: provider state exists; reconcile and export it first';
  END IF;
  IF EXISTS (
    SELECT 1 FROM subscription_plans
    WHERE recurring_total_count <> 999 OR recurring_enabled
  ) THEN
    RAISE EXCEPTION 'Recurring subscription rollback blocked: recurring plan configuration exists';
  END IF;
END $$;

DROP INDEX IF EXISTS subscriptions_provider_request_key_idx;
ALTER TABLE subscriptions
  DROP COLUMN IF EXISTS cancel_at_cycle_end,
  DROP COLUMN IF EXISTS provider_authorization_url,
  DROP COLUMN IF EXISTS provider_request_key,
  DROP COLUMN IF EXISTS provider_status_updated_at;
ALTER TABLE subscription_plans
  DROP COLUMN IF EXISTS recurring_total_count;
