ALTER TABLE owner_applications
  DROP COLUMN IF EXISTS owner_terms_accepted_at,
  DROP COLUMN IF EXISTS owner_terms_version;
