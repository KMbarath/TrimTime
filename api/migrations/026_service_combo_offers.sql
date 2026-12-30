CREATE TABLE offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  branch_id uuid REFERENCES salon_branches(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  category varchar(60) NOT NULL,
  service_ids uuid[] NOT NULL CHECK (cardinality(service_ids) >= 2),
  offer_price_inr numeric(12,2) NOT NULL CHECK (offer_price_inr > 0),
  valid_from date,
  valid_until date,
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  updated_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_from <= valid_until)
);
CREATE INDEX offers_public_idx ON offers(category,name) WHERE active=true;
CREATE INDEX offers_salon_idx ON offers(salon_id,branch_id,active);

ALTER TABLE appointments
  ADD COLUMN offer_id uuid REFERENCES offers(id) ON DELETE SET NULL,
  ADD COLUMN offer_price_inr numeric(12,2) CHECK (offer_price_inr IS NULL OR offer_price_inr > 0),
  ADD COLUMN offer_snapshot jsonb;

ALTER TABLE visits
  ADD COLUMN offer_id uuid REFERENCES offers(id) ON DELETE SET NULL,
  ADD COLUMN offer_price_inr numeric(12,2) CHECK (offer_price_inr IS NULL OR offer_price_inr > 0),
  ADD COLUMN offer_snapshot jsonb;

ALTER TABLE payment_attempts
  ADD COLUMN offer_id uuid REFERENCES offers(id) ON DELETE SET NULL,
  ADD COLUMN offer_snapshot jsonb;
