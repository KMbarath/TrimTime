-- Only a trusted operator may insert an enrollment for an identity verified offline.
CREATE TABLE admin_mfa (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  activation_digest text,
  activation_expires_at timestamptz,
  sealed_secret bytea,
  enrolled_at timestamptz,
  last_counter bigint,
  recovery_hashes text[] NOT NULL DEFAULT '{}',
  challenge_digest text UNIQUE,
  challenge_until timestamptz,
  attempts smallint NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  CHECK ((challenge_digest IS NULL) = (challenge_until IS NULL)),
  CHECK ((enrolled_at IS NULL AND activation_digest IS NOT NULL AND activation_expires_at IS NOT NULL)
    OR (enrolled_at IS NOT NULL AND sealed_secret IS NOT NULL AND last_counter IS NOT NULL AND activation_digest IS NULL AND activation_expires_at IS NULL))
);
ALTER TABLE auth_sessions ADD COLUMN admin_mfa_at timestamptz;
