CREATE TABLE IF NOT EXISTS owner_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  salon_name text NOT NULL,
  category text NOT NULL,
  address text NOT NULL,
  locality text,
  city text NOT NULL,
  pin_code varchar(6),
  business_phone varchar(32),
  business_email text,
  contact_name text,
  latitude numeric NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  photo_urls jsonb NOT NULL DEFAULT '[]',
  status varchar(32) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','correction_requested','approved','rejected')),
  review_notes text,
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  salon_id uuid REFERENCES salons(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_owner_applications_applicant
  ON owner_applications(applicant_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_owner_applications_status
  ON owner_applications(status, created_at DESC);
