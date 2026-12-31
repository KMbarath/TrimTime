-- Restore only before split receipts exist. The unique index safely fails otherwise.
CREATE UNIQUE INDEX uq_payments_visit_paid ON payments(visit_id)
  WHERE visit_id IS NOT NULL AND status='paid';
DROP INDEX uq_visit_paid_channel;
