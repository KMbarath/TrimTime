DROP TRIGGER queue_visit_change ON visits;
DROP FUNCTION queue_visit_change();
ALTER TABLE visits DROP COLUMN delayed_at,DROP COLUMN turn_alert_at,DROP COLUMN last_eta;
