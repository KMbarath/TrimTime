-- A captured advance and one direct balance receipt must remain distinct.
CREATE UNIQUE INDEX uq_visit_paid_channel ON payments(visit_id, (payment_attempt_id IS NOT NULL))
  WHERE visit_id IS NOT NULL AND status='paid';
DROP INDEX uq_payments_visit_paid;
