ALTER TABLE barbers ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES salon_branches(id);
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES salon_branches(id);
ALTER TABLE visits ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES salon_branches(id);

CREATE INDEX IF NOT EXISTS idx_appointments_branch_start ON appointments(branch_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_visits_branch_status ON visits(branch_id, status);
CREATE INDEX IF NOT EXISTS idx_barbers_branch ON barbers(branch_id);
