DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM salon_working_hours
    WHERE branch_id IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM salon_working_hours
    GROUP BY salon_id,weekday
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot roll back discovery locations while branch-specific or multi-interval salon hours exist';
  END IF;
END $$;

DROP INDEX IF EXISTS uq_reviews_customer_visit;
ALTER TABLE reviews DROP CONSTRAINT IF EXISTS reviews_verified_visit_check;
ALTER TABLE reviews DROP COLUMN IF EXISTS verified;
ALTER TABLE reviews DROP COLUMN IF EXISTS visit_id;

DROP INDEX IF EXISTS idx_salon_branches_coordinates;
DROP INDEX IF EXISTS idx_salons_coordinates;
DROP INDEX IF EXISTS uq_salon_hours_branch_period;
DROP INDEX IF EXISTS uq_salon_hours_root_period;

ALTER TABLE salon_working_hours DROP COLUMN IF EXISTS source_json;
ALTER TABLE salon_working_hours DROP CONSTRAINT IF EXISTS salon_working_hours_valid_interval;
ALTER TABLE salon_working_hours DROP CONSTRAINT IF EXISTS salon_working_hours_branch_salon_fk;
ALTER TABLE salon_working_hours DROP COLUMN IF EXISTS branch_id;
ALTER TABLE salon_working_hours
  ADD CONSTRAINT salon_working_hours_salon_id_weekday_key UNIQUE (salon_id, weekday);
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_branch_salon_fk;
ALTER TABLE salon_branches DROP CONSTRAINT IF EXISTS salon_branches_id_salon_unique;

ALTER TABLE salon_branches
  DROP CONSTRAINT IF EXISTS salon_branches_coordinates_pair_check;
ALTER TABLE salons
  DROP CONSTRAINT IF EXISTS salons_coordinates_pair_check;

ALTER TABLE salon_branches
  DROP COLUMN IF EXISTS pin_code,
  DROP COLUMN IF EXISTS city,
  DROP COLUMN IF EXISTS locality,
  DROP COLUMN IF EXISTS longitude,
  DROP COLUMN IF EXISTS latitude;

ALTER TABLE salons
  DROP COLUMN IF EXISTS pin_code,
  DROP COLUMN IF EXISTS city,
  DROP COLUMN IF EXISTS locality,
  DROP COLUMN IF EXISTS longitude,
  DROP COLUMN IF EXISTS latitude;
