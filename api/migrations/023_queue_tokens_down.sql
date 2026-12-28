DROP TRIGGER allocate_visit_token ON visits;
DROP FUNCTION allocate_visit_token();
DROP TABLE queue_token_counters;
ALTER TABLE visits DROP COLUMN token_day,DROP COLUMN token_number,DROP COLUMN called_at;
