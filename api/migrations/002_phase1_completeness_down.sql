ALTER TABLE appointments DROP COLUMN IF EXISTS service_ids, DROP COLUMN IF EXISTS source_json;
ALTER TABLE visits DROP COLUMN IF EXISTS preferred_barber_id, DROP COLUMN IF EXISTS arrival_classification,
  DROP COLUMN IF EXISTS started_at, DROP COLUMN IF EXISTS checked_in_at, DROP COLUMN IF EXISTS source_json;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS created_at, DROP COLUMN IF EXISTS updated_at;
ALTER TABLE notifications DROP COLUMN IF EXISTS read_at;
ALTER TABLE payments DROP COLUMN IF EXISTS updated_at;
ALTER TABLE reviews DROP COLUMN IF EXISTS source_json;
ALTER TABLE complaints DROP COLUMN IF EXISTS source_json;
ALTER TABLE audit_logs DROP COLUMN IF EXISTS at;
DROP INDEX IF EXISTS idx_users_phone, idx_appointments_salon_status, idx_visits_assigned_barber,
  idx_queue_entries_salon, idx_queue_events_salon_visit, idx_notifications_user_salon,
  idx_payments_salon_status, idx_subscriptions_salon_status, idx_audit_logs_salon_created;
