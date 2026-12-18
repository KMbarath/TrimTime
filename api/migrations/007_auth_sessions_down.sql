DROP TABLE IF EXISTS auth_sessions;
DROP INDEX IF EXISTS idx_otp_ip_created;
DROP INDEX IF EXISTS idx_otp_phone_created;
ALTER TABLE otp_verifications DROP COLUMN IF EXISTS ip_hash;
