-- No backfill. Existing profile addresses are unverified contact information.
CREATE TABLE verified_email_logins (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email varchar(254) NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
  verified_at timestamptz NOT NULL DEFAULT now()
);
