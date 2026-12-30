ALTER TABLE payment_attempts
  DROP COLUMN offer_snapshot,
  DROP COLUMN offer_id;

ALTER TABLE appointments
  DROP COLUMN offer_snapshot,
  DROP COLUMN offer_price_inr,
  DROP COLUMN offer_id;

ALTER TABLE visits
  DROP COLUMN offer_snapshot,
  DROP COLUMN offer_price_inr,
  DROP COLUMN offer_id;

DROP TABLE offers;
