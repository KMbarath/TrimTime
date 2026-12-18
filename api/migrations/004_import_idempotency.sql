CREATE UNIQUE INDEX IF NOT EXISTS uq_barber_breaks_source_period
  ON barber_breaks(barber_id,starts_at,ends_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_barber_leaves_source_period
  ON barber_leaves(barber_id,starts_at,ends_at);
