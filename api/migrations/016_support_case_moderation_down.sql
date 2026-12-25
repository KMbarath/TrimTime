DROP TABLE IF EXISTS support_case_events;
ALTER TABLE reviews DROP COLUMN IF EXISTS moderated_by_user_id;
ALTER TABLE reviews DROP COLUMN IF EXISTS moderated_at;
ALTER TABLE reviews DROP COLUMN IF EXISTS moderation_reason;
ALTER TABLE complaints DROP COLUMN IF EXISTS resolved_at;
ALTER TABLE complaints DROP COLUMN IF EXISTS resolution_reason;
ALTER TABLE complaints DROP COLUMN IF EXISTS assigned_admin_id;
