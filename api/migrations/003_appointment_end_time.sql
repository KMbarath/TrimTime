ALTER TABLE appointments ADD COLUMN IF NOT EXISTS ends_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_appointments_barber_range ON appointments(barber_id,starts_at,ends_at)
  WHERE barber_id IS NOT NULL AND status NOT IN ('cancelled','no_show');
