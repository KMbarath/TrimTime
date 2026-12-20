CREATE TABLE IF NOT EXISTS saved_salons (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  salon_id uuid NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, salon_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_salons_user_created
  ON saved_salons(user_id, created_at DESC);
