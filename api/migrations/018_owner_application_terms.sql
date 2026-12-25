ALTER TABLE owner_applications
  ADD COLUMN IF NOT EXISTS owner_terms_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS owner_terms_version varchar(64);
