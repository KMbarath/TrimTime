-- Convert overnight intervals to split shifts before rollback.
DROP FUNCTION appointment_close(uuid,uuid,timestamptz,text);
DROP VIEW reserved_appointments;
DROP INDEX lifecycle_visits;
ALTER TABLE salon_working_hours DROP CONSTRAINT salon_working_hours_valid_interval,
  ADD CONSTRAINT salon_working_hours_valid_interval CHECK (opens_at < closes_at) NOT VALID;
ALTER TABLE barber_schedules DROP CONSTRAINT barber_schedules_check,
  ADD CONSTRAINT barber_schedules_check CHECK (starts_at < ends_at);
