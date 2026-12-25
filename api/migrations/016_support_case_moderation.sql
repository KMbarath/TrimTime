ALTER TABLE complaints ADD COLUMN IF NOT EXISTS assigned_admin_id uuid REFERENCES users(id);
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS resolution_reason text;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS resolved_at timestamptz;

ALTER TABLE reviews ADD COLUMN IF NOT EXISTS moderation_reason text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS moderated_at timestamptz;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS moderated_by_user_id uuid REFERENCES users(id);

CREATE TABLE IF NOT EXISTS support_case_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES users(id),
  event_type varchar(32) NOT NULL CHECK (event_type IN ('assigned','reply','status_changed')),
  body text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_support_case_events_complaint_created
  ON support_case_events(complaint_id, created_at);
