DROP INDEX IF EXISTS idx_barbers_branch;
DROP INDEX IF EXISTS idx_visits_branch_status;
DROP INDEX IF EXISTS idx_appointments_branch_start;
ALTER TABLE visits DROP COLUMN IF EXISTS branch_id;
ALTER TABLE appointments DROP COLUMN IF EXISTS branch_id;
ALTER TABLE barbers DROP COLUMN IF EXISTS branch_id;
