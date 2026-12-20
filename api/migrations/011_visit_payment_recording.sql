ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS visit_id uuid REFERENCES visits(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES salon_branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_method varchar(32);

ALTER TABLE payments
  ADD CONSTRAINT payments_branch_salon_fk
  FOREIGN KEY (branch_id,salon_id) REFERENCES salon_branches(id,salon_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_visit_paid
  ON payments(visit_id)
  WHERE visit_id IS NOT NULL AND status='paid';

CREATE INDEX IF NOT EXISTS idx_payments_branch_created
  ON payments(branch_id,created_at DESC)
  WHERE branch_id IS NOT NULL;
