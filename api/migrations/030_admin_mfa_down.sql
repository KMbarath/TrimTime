-- Refuse a downgrade that would restore password-only access to any admin.
DO $$ BEGIN
 IF EXISTS(SELECT FROM admin_mfa) OR EXISTS(SELECT FROM users WHERE role='super_admin')
 THEN RAISE EXCEPTION 'Administrator identities must be securely migrated before rollback'; END IF;
END $$;
ALTER TABLE auth_sessions DROP COLUMN admin_mfa_at;
DROP TABLE admin_mfa;
