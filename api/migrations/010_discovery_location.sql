ALTER TABLE salons
  ADD COLUMN IF NOT EXISTS latitude numeric(9,6),
  ADD COLUMN IF NOT EXISTS longitude numeric(9,6),
  ADD COLUMN IF NOT EXISTS locality text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS pin_code varchar(16);

ALTER TABLE salon_branches
  ADD COLUMN IF NOT EXISTS latitude numeric(9,6),
  ADD COLUMN IF NOT EXISTS longitude numeric(9,6),
  ADD COLUMN IF NOT EXISTS locality text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS pin_code varchar(16);

ALTER TABLE salons
  ADD CONSTRAINT salons_coordinates_pair_check
  CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
  ) NOT VALID;
ALTER TABLE salons VALIDATE CONSTRAINT salons_coordinates_pair_check;

ALTER TABLE salon_branches
  ADD CONSTRAINT salon_branches_coordinates_pair_check
  CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
  ) NOT VALID;
ALTER TABLE salon_branches VALIDATE CONSTRAINT salon_branches_coordinates_pair_check;

ALTER TABLE salon_working_hours
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES salon_branches(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS source_json jsonb NOT NULL DEFAULT '{}';

ALTER TABLE salon_branches
  ADD CONSTRAINT salon_branches_id_salon_unique UNIQUE (id,salon_id);
ALTER TABLE salon_working_hours
  ADD CONSTRAINT salon_working_hours_branch_salon_fk
  FOREIGN KEY (branch_id,salon_id) REFERENCES salon_branches(id,salon_id);
ALTER TABLE salon_working_hours
  ADD CONSTRAINT salon_working_hours_valid_interval
  CHECK (opens_at < closes_at) NOT VALID;
ALTER TABLE salon_working_hours VALIDATE CONSTRAINT salon_working_hours_valid_interval;

ALTER TABLE salon_working_hours
  DROP CONSTRAINT IF EXISTS salon_working_hours_salon_id_weekday_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_salon_hours_root_period
  ON salon_working_hours(salon_id, weekday, opens_at, closes_at)
  WHERE branch_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_salon_hours_branch_period
  ON salon_working_hours(branch_id, weekday, opens_at, closes_at)
  WHERE branch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_salon_branches_coordinates
  ON salon_branches(latitude, longitude)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_salons_coordinates
  ON salons(latitude, longitude)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL;

ALTER TABLE reviews
  ADD COLUMN IF NOT EXISTS visit_id uuid REFERENCES visits(id),
  ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false;
ALTER TABLE reviews
  ADD CONSTRAINT reviews_verified_visit_check
  CHECK (NOT verified OR visit_id IS NOT NULL) NOT VALID;
ALTER TABLE reviews VALIDATE CONSTRAINT reviews_verified_visit_check;

CREATE UNIQUE INDEX IF NOT EXISTS uq_reviews_customer_visit
  ON reviews(customer_id, visit_id)
  WHERE visit_id IS NOT NULL;
