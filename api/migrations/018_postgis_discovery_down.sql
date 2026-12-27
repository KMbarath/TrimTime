DROP INDEX IF EXISTS idx_salon_branches_location_geography;
DROP INDEX IF EXISTS idx_salons_location_geography;

ALTER TABLE salon_branches DROP COLUMN IF EXISTS location_geography;
ALTER TABLE salons DROP COLUMN IF EXISTS location_geography;
