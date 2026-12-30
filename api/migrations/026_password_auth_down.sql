-- Roll back application first. Preserve credentials for recovery, invalidate grants.
ALTER TABLE password_credentials RENAME TO archived_password_credentials_026;
DROP TABLE password_grants, password_limits;
UPDATE otp_verifications SET consumed_at=now() WHERE password_intent IS NOT NULL AND consumed_at IS NULL;
ALTER TABLE otp_verifications DROP COLUMN password_intent;
