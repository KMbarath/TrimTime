ALTER TABLE barber_schedules ADD COLUMN IF NOT EXISTS source_key text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_barber_schedules_source_key
  ON barber_schedules(source_key) WHERE source_key IS NOT NULL;
