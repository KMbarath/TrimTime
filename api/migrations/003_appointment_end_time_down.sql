DROP INDEX IF EXISTS idx_appointments_barber_range;
ALTER TABLE appointments DROP COLUMN IF EXISTS ends_at;
