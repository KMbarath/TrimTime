DROP INDEX IF EXISTS idx_payments_branch_created;
DROP INDEX IF EXISTS uq_payments_visit_paid;

ALTER TABLE payments
  DROP CONSTRAINT IF EXISTS payments_branch_salon_fk;

ALTER TABLE payments
  DROP COLUMN IF EXISTS payment_method,
  DROP COLUMN IF EXISTS branch_id,
  DROP COLUMN IF EXISTS visit_id;
