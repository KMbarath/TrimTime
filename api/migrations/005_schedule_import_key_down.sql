DROP INDEX IF EXISTS uq_barber_schedules_source_key;
ALTER TABLE barber_schedules DROP COLUMN IF EXISTS source_key;
