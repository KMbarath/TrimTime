-- Keep hashes out of users.* projections and separate from editable profile email.
CREATE TABLE password_credentials (
 user_id uuid PRIMARY KEY REFERENCES users(id),
 email varchar(254) NOT NULL UNIQUE CHECK(email=lower(btrim(email))),
 digest text NOT NULL
);
ALTER TABLE otp_verifications ADD COLUMN password_intent text;
CREATE TABLE password_grants (
 digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
 purpose text NOT NULL CHECK(purpose IN ('setup','reset')), expires_at timestamptz NOT NULL,
 UNIQUE(user_id,purpose)
);
CREATE TABLE password_limits (bucket text PRIMARY KEY, hits integer NOT NULL, until_at timestamptz NOT NULL);
CREATE INDEX password_limits_expiry ON password_limits(until_at);
