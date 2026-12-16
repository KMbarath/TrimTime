ALTER TABLE salon_branches
  ADD COLUMN appointment_slot_interval_minutes smallint NOT NULL DEFAULT 15
    CHECK (appointment_slot_interval_minutes BETWEEN 5 AND 60);

ALTER TABLE bookings
  ADD COLUMN request_fingerprint text NOT NULL DEFAULT '',
  ADD COLUMN resource_reserved_until timestamptz;

ALTER TABLE booking_services
  ADD COLUMN service_category_snapshot text NOT NULL DEFAULT '',
  ADD COLUMN service_description_snapshot text NOT NULL DEFAULT '';

ALTER TABLE notifications
  ADD COLUMN scheduled_at timestamptz;

CREATE INDEX notifications_due_idx ON notifications (scheduled_at)
  WHERE delivery_status = 'queued' AND scheduled_at IS NOT NULL;

ALTER TABLE bookings
  DROP CONSTRAINT bookings_assigned_employee_id_tstzrange_excl,
  DROP CONSTRAINT bookings_chair_id_tstzrange_excl;

ALTER TABLE bookings
  ADD CONSTRAINT bookings_employee_time_excl EXCLUDE USING gist (
    assigned_employee_id WITH =,
    tstzrange(scheduled_start_at, COALESCE(resource_reserved_until, scheduled_end_at), '[)') WITH &&
  ) WHERE (assigned_employee_id IS NOT NULL AND scheduled_start_at IS NOT NULL
           AND status IN ('pending', 'confirmed', 'rescheduled', 'queued', 'called', 'checked_in', 'in_service')),
  ADD CONSTRAINT bookings_chair_time_excl EXCLUDE USING gist (
    chair_id WITH =,
    tstzrange(scheduled_start_at, COALESCE(resource_reserved_until, scheduled_end_at), '[)') WITH &&
  ) WHERE (chair_id IS NOT NULL AND scheduled_start_at IS NOT NULL
           AND status IN ('pending', 'confirmed', 'rescheduled', 'queued', 'called', 'checked_in', 'in_service'));

CREATE TABLE salon_availability_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES salon_branches(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 300),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at < ends_at)
);
CREATE INDEX salon_availability_exceptions_window_idx
  ON salon_availability_exceptions USING gist (branch_id, tstzrange(starts_at, ends_at, '[)'));

ALTER TABLE salon_availability_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE salon_availability_exceptions FORCE ROW LEVEL SECURITY;
CREATE POLICY salon_availability_exceptions_public_read ON salon_availability_exceptions FOR SELECT
  USING (true);
CREATE POLICY salon_availability_exceptions_owner_create ON salon_availability_exceptions FOR INSERT
  WITH CHECK (
    app_user_role() = 'owner'
    AND EXISTS (
      SELECT 1
      FROM salon_branches b
      JOIN salons s ON s.id = b.salon_id
      WHERE b.id = branch_id AND s.owner_user_id = app_user_id()
    )
  );

CREATE TABLE booking_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  previous_status booking_status,
  new_status booking_status NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'created', 'confirmed', 'cancelled', 'rescheduled', 'completed', 'no_show'
  )),
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_events_booking_created_idx ON booking_events (booking_id, created_at DESC);

ALTER TABLE booking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking_events FORCE ROW LEVEL SECURITY;
CREATE POLICY booking_events_read ON booking_events FOR SELECT
  USING (EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id));
CREATE POLICY booking_events_create ON booking_events FOR INSERT
  WITH CHECK (
    actor_user_id = app_user_id()
    AND EXISTS (
      SELECT 1 FROM bookings b
      WHERE b.id = booking_id
        AND (b.customer_user_id = app_user_id() OR app_user_has_salon_access(b.salon_id))
    )
  );
