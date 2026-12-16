CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE account_role AS ENUM ('customer', 'owner', 'barber', 'admin');
CREATE TYPE account_status AS ENUM ('active', 'pending', 'suspended', 'deleted');
CREATE TYPE salon_status AS ENUM ('pending', 'verified', 'rejected', 'suspended');
CREATE TYPE booking_mode AS ENUM ('appointment', 'queue');
CREATE TYPE booking_status AS ENUM (
  'pending', 'confirmed', 'queued', 'called', 'checked_in', 'in_service',
  'completed', 'cancelled', 'no_show'
);
CREATE TYPE queue_entry_status AS ENUM (
  'waiting', 'notified', 'acknowledged', 'checked_in', 'in_service',
  'completed', 'cancelled', 'skipped', 'unacknowledged'
);

CREATE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app_user_role() RETURNS text
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.user_role', true), '') $$;

CREATE FUNCTION app_is_system() RETURNS boolean
LANGUAGE sql STABLE
AS $$ SELECT COALESCE(NULLIF(current_setting('app.system', true), '')::boolean, false) $$;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164 text NOT NULL UNIQUE CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  email text,
  primary_role account_role NOT NULL,
  status account_status NOT NULL DEFAULT 'active',
  phone_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX users_status_idx ON users (status) WHERE deleted_at IS NULL;

CREATE TABLE customer_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  profile_image_url text,
  preferred_language text NOT NULL DEFAULT 'en',
  notification_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE owner_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  business_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE salons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 160),
  slug text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  verification_status salon_status NOT NULL DEFAULT 'pending',
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX salons_owner_idx ON salons (owner_user_id) WHERE deleted_at IS NULL;
CREATE INDEX salons_discovery_idx ON salons (verification_status, is_active) WHERE deleted_at IS NULL;

CREATE TABLE salon_branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id),
  name text NOT NULL,
  phone_e164 text CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  address_line_1 text NOT NULL,
  address_line_2 text,
  locality text NOT NULL,
  city text NOT NULL,
  region text NOT NULL,
  postal_code text NOT NULL,
  country_code char(2) NOT NULL DEFAULT 'IN',
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  location geography(Point, 4326),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (salon_id, name),
  UNIQUE (id, salon_id)
);
CREATE INDEX salon_branches_salon_idx ON salon_branches (salon_id) WHERE deleted_at IS NULL;
CREATE INDEX salon_branches_location_idx ON salon_branches USING gist (location) WHERE is_active AND deleted_at IS NULL;

CREATE TABLE salon_verification_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id),
  storage_key text NOT NULL,
  document_type text NOT NULL,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected')),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX salon_verification_documents_salon_idx ON salon_verification_documents (salon_id, created_at DESC);

CREATE TABLE salon_business_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES salon_branches(id) ON DELETE CASCADE,
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  opens_at time,
  closes_at time,
  is_closed boolean NOT NULL DEFAULT false,
  CHECK ((is_closed AND opens_at IS NULL AND closes_at IS NULL) OR
         (NOT is_closed AND opens_at IS NOT NULL AND closes_at IS NOT NULL AND opens_at < closes_at)),
  UNIQUE (branch_id, day_of_week)
);

CREATE TABLE salon_holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES salon_branches(id) ON DELETE CASCADE,
  holiday_date date NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, holiday_date)
);

CREATE TABLE employee_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  salon_id uuid NOT NULL REFERENCES salons(id),
  branch_id uuid REFERENCES salon_branches(id),
  owner_user_id uuid NOT NULL REFERENCES users(id),
  job_title text NOT NULL DEFAULT 'Barber',
  is_active boolean NOT NULL DEFAULT true,
  invited_at timestamptz,
  activated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (salon_id, user_id),
  UNIQUE (id, salon_id),
  FOREIGN KEY (branch_id, salon_id) REFERENCES salon_branches(id, salon_id)
);
CREATE INDEX employee_profiles_owner_idx ON employee_profiles (owner_user_id, salon_id);
CREATE INDEX employee_profiles_user_idx ON employee_profiles (user_id, is_active);

CREATE TABLE services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id),
  branch_id uuid NOT NULL REFERENCES salon_branches(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  category text NOT NULL,
  description text NOT NULL DEFAULT '',
  price numeric(10, 2) NOT NULL CHECK (price >= 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 480),
  buffer_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_minutes BETWEEN 0 AND 120),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (branch_id, name),
  UNIQUE (id, salon_id),
  FOREIGN KEY (branch_id, salon_id) REFERENCES salon_branches(id, salon_id)
);
CREATE INDEX services_discovery_idx ON services (branch_id, category) WHERE is_active AND deleted_at IS NULL;

CREATE TABLE service_combinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES salon_branches(id),
  name text NOT NULL,
  price numeric(10, 2) NOT NULL CHECK (price >= 0),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 720),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, name)
);

CREATE TABLE barber_services (
  employee_id uuid NOT NULL REFERENCES employee_profiles(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, service_id)
);

CREATE TABLE barber_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employee_profiles(id) ON DELETE CASCADE,
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  is_available boolean NOT NULL DEFAULT true,
  CHECK (starts_at < ends_at),
  UNIQUE (employee_id, day_of_week, starts_at)
);

CREATE TABLE barber_breaks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employee_profiles(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at < ends_at)
);
CREATE INDEX barber_breaks_window_idx ON barber_breaks USING gist (employee_id, tstzrange(starts_at, ends_at, '[)'));

CREATE TABLE chairs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES salon_branches(id) ON DELETE CASCADE,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  maintenance_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, name),
  UNIQUE (id, branch_id)
);

CREATE TABLE chair_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employee_profiles(id) ON DELETE CASCADE,
  chair_id uuid NOT NULL REFERENCES chairs(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  assigned_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR starts_at < ends_at)
);

CREATE TABLE bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  customer_user_id uuid NOT NULL REFERENCES users(id),
  salon_id uuid NOT NULL REFERENCES salons(id),
  branch_id uuid NOT NULL REFERENCES salon_branches(id),
  mode booking_mode NOT NULL,
  status booking_status NOT NULL DEFAULT 'pending',
  assigned_employee_id uuid REFERENCES employee_profiles(id),
  chair_id uuid REFERENCES chairs(id),
  scheduled_start_at timestamptz,
  scheduled_end_at timestamptz,
  estimated_wait_minutes integer CHECK (estimated_wait_minutes IS NULL OR estimated_wait_minutes >= 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  total_price numeric(10, 2) NOT NULL CHECK (total_price >= 0),
  total_duration_minutes integer NOT NULL CHECK (total_duration_minutes > 0),
  idempotency_key text NOT NULL,
  cancellation_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK ((scheduled_start_at IS NULL AND scheduled_end_at IS NULL) OR
         (scheduled_start_at IS NOT NULL AND scheduled_end_at IS NOT NULL AND scheduled_start_at < scheduled_end_at)),
  UNIQUE (customer_user_id, idempotency_key),
  UNIQUE (id, customer_user_id, salon_id, branch_id),
  UNIQUE (id, salon_id),
  FOREIGN KEY (branch_id, salon_id) REFERENCES salon_branches(id, salon_id),
  FOREIGN KEY (assigned_employee_id, salon_id) REFERENCES employee_profiles(id, salon_id),
  FOREIGN KEY (chair_id, branch_id) REFERENCES chairs(id, branch_id),
  EXCLUDE USING gist (
    assigned_employee_id WITH =,
    tstzrange(scheduled_start_at, scheduled_end_at, '[)') WITH &&
  ) WHERE (assigned_employee_id IS NOT NULL AND scheduled_start_at IS NOT NULL
           AND status IN ('pending', 'confirmed', 'called', 'checked_in', 'in_service')),
  EXCLUDE USING gist (
    chair_id WITH =,
    tstzrange(scheduled_start_at, scheduled_end_at, '[)') WITH &&
  ) WHERE (chair_id IS NOT NULL AND scheduled_start_at IS NOT NULL
           AND status IN ('pending', 'confirmed', 'called', 'checked_in', 'in_service'))
);
CREATE INDEX bookings_customer_idx ON bookings (customer_user_id, created_at DESC);
CREATE INDEX bookings_branch_schedule_idx ON bookings (branch_id, scheduled_start_at)
  WHERE status IN ('pending', 'confirmed', 'queued', 'called', 'checked_in', 'in_service');
CREATE INDEX bookings_employee_schedule_idx ON bookings (assigned_employee_id, scheduled_start_at)
  WHERE assigned_employee_id IS NOT NULL AND status IN ('pending', 'confirmed', 'queued', 'called', 'checked_in', 'in_service');

CREATE TABLE booking_services (
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  service_id uuid REFERENCES services(id) ON DELETE SET NULL,
  service_name_snapshot text NOT NULL,
  price_snapshot numeric(10, 2) NOT NULL CHECK (price_snapshot >= 0),
  duration_snapshot_minutes integer NOT NULL CHECK (duration_snapshot_minutes > 0),
  buffer_snapshot_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_snapshot_minutes >= 0),
  PRIMARY KEY (booking_id, service_name_snapshot)
);

CREATE TABLE queues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id),
  branch_id uuid NOT NULL UNIQUE REFERENCES salon_branches(id),
  is_open boolean NOT NULL DEFAULT true,
  next_token_number bigint NOT NULL DEFAULT 1 CHECK (next_token_number > 0),
  no_response_policy text NOT NULL DEFAULT 'move_to_end' CHECK (no_response_policy IN ('move_to_end', 'skip', 'cancel')),
  response_window_seconds integer NOT NULL DEFAULT 180 CHECK (response_window_seconds BETWEEN 30 AND 1800),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, branch_id, salon_id),
  FOREIGN KEY (branch_id, salon_id) REFERENCES salon_branches(id, salon_id)
);

CREATE TABLE queue_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id uuid NOT NULL REFERENCES queues(id),
  booking_id uuid NOT NULL UNIQUE REFERENCES bookings(id),
  customer_user_id uuid NOT NULL REFERENCES users(id),
  salon_id uuid NOT NULL REFERENCES salons(id),
  branch_id uuid NOT NULL REFERENCES salon_branches(id),
  employee_id uuid REFERENCES employee_profiles(id),
  chair_id uuid REFERENCES chairs(id),
  token_number bigint NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  status queue_entry_status NOT NULL DEFAULT 'waiting',
  estimated_start_at timestamptz,
  estimated_end_at timestamptz,
  acknowledgment_deadline timestamptz,
  original_position integer,
  movement_count integer NOT NULL DEFAULT 0 CHECK (movement_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (queue_id, token_number),
  FOREIGN KEY (queue_id, branch_id, salon_id) REFERENCES queues(id, branch_id, salon_id),
  FOREIGN KEY (booking_id, customer_user_id, salon_id, branch_id)
    REFERENCES bookings(id, customer_user_id, salon_id, branch_id),
  CONSTRAINT queue_position_unique UNIQUE (queue_id, position) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX queue_entries_active_idx ON queue_entries (queue_id, position)
  WHERE status IN ('waiting', 'notified', 'acknowledged', 'checked_in', 'in_service');

CREATE TABLE service_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE REFERENCES bookings(id),
  employee_id uuid NOT NULL REFERENCES employee_profiles(id),
  chair_id uuid NOT NULL REFERENCES chairs(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  paused_at timestamptz,
  accumulated_pause_seconds integer NOT NULL DEFAULT 0 CHECK (accumulated_pause_seconds >= 0),
  completed_at timestamptz,
  expected_duration_minutes integer NOT NULL CHECK (expected_duration_minutes > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (completed_at IS NULL OR started_at <= completed_at)
);

CREATE TABLE service_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_session_id uuid NOT NULL REFERENCES service_sessions(id),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  event_type text NOT NULL CHECK (event_type IN ('started', 'paused', 'resumed', 'delayed', 'extended', 'completed', 'cancelled')),
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE customer_checkins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE REFERENCES bookings(id),
  customer_user_id uuid NOT NULL REFERENCES users(id),
  checked_in_at timestamptz NOT NULL DEFAULT now(),
  method text NOT NULL CHECK (method IN ('manual', 'qr', 'location')),
  location geography(Point, 4326)
);

CREATE TABLE refresh_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  family_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  rotated_to uuid REFERENCES refresh_sessions(id),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_sessions_user_idx ON refresh_sessions (user_id, expires_at);
CREATE INDEX refresh_sessions_family_idx ON refresh_sessions (family_id);

CREATE TABLE otp_challenges (
  id uuid PRIMARY KEY,
  phone_e164 text NOT NULL,
  requested_role account_role NOT NULL,
  intent text NOT NULL CHECK (intent IN ('register', 'login')),
  code_hash text NOT NULL,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  delivery_status text NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending', 'sent', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_challenges_phone_created_idx ON otp_challenges (phone_e164, created_at DESC);

CREATE TABLE notification_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  push_enabled boolean NOT NULL DEFAULT true,
  sms_enabled boolean NOT NULL DEFAULT true,
  email_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  type text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('in_app', 'push', 'sms', 'email')),
  dedupe_key text NOT NULL,
  payload jsonb NOT NULL,
  delivery_status text NOT NULL DEFAULT 'queued' CHECK (delivery_status IN ('queued', 'sent', 'failed', 'read')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  delivered_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, channel, dedupe_key)
);
CREATE INDEX notifications_user_created_idx ON notifications (user_id, created_at DESC);

CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE REFERENCES bookings(id),
  customer_user_id uuid NOT NULL REFERENCES users(id),
  salon_id uuid NOT NULL REFERENCES salons(id),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'hidden', 'flagged')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reviews_salon_created_idx ON reviews (salon_id, created_at DESC) WHERE status = 'published';

CREATE TABLE review_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL UNIQUE REFERENCES reviews(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL REFERENCES users(id),
  response text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  price numeric(10, 2) NOT NULL CHECK (price >= 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  billing_period text NOT NULL CHECK (billing_period IN ('monthly', 'yearly')),
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_plans_public_read ON subscription_plans FOR SELECT
  USING (is_active OR app_user_role() = 'admin' OR app_is_system());
CREATE POLICY subscription_plans_admin_manage ON subscription_plans FOR ALL
  USING (app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (app_user_role() = 'admin' OR app_is_system());

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL UNIQUE REFERENCES salons(id),
  plan_id uuid NOT NULL REFERENCES subscription_plans(id),
  status text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'cancelled', 'expired')),
  period_starts_at timestamptz NOT NULL,
  period_ends_at timestamptz NOT NULL,
  provider_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_starts_at < period_ends_at)
);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid REFERENCES subscriptions(id),
  booking_id uuid REFERENCES bookings(id),
  provider text NOT NULL,
  provider_reference text,
  amount numeric(10, 2) NOT NULL CHECK (amount >= 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  status text NOT NULL CHECK (status IN ('created', 'pending', 'succeeded', 'failed', 'refunded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (subscription_id IS NOT NULL OR booking_id IS NOT NULL)
);

CREATE TABLE payment_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  signature_verified boolean NOT NULL DEFAULT false,
  payload jsonb NOT NULL,
  processed_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id)
);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES subscriptions(id),
  payment_id uuid REFERENCES payments(id),
  invoice_number text NOT NULL UNIQUE,
  amount numeric(10, 2) NOT NULL CHECK (amount >= 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  issued_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz,
  paid_at timestamptz
);

CREATE TABLE support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid NOT NULL REFERENCES users(id),
  salon_id uuid REFERENCES salons(id),
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE support_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  sender_user_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES users(id),
  salon_id uuid REFERENCES salons(id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  request_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_salon_created_idx ON audit_logs (salon_id, created_at DESC);
CREATE INDEX audit_logs_actor_created_idx ON audit_logs (actor_user_id, created_at DESC);

CREATE FUNCTION app_user_has_salon_access(target_salon_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_is_system()
    OR app_user_role() = 'admin'
    OR EXISTS (
      SELECT 1 FROM salons s
      WHERE s.id = target_salon_id AND s.owner_user_id = app_user_id() AND s.deleted_at IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM employee_profiles ep
      WHERE ep.salon_id = target_salon_id AND ep.user_id = app_user_id() AND ep.is_active
    )
$$;

CREATE FUNCTION app_user_has_branch_access(target_branch_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_is_system()
    OR app_user_role() = 'admin'
    OR EXISTS (
      SELECT 1 FROM salon_branches b
      WHERE b.id = target_branch_id AND app_user_has_salon_access(b.salon_id)
    )
$$;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_scope ON users
  USING (id = app_user_id() OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

ALTER TABLE customer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_profiles_scope ON customer_profiles
  USING (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

ALTER TABLE owner_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE owner_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_profiles_scope ON owner_profiles
  USING (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

ALTER TABLE salons ENABLE ROW LEVEL SECURITY;
ALTER TABLE salons FORCE ROW LEVEL SECURITY;
CREATE POLICY salons_public_read ON salons FOR SELECT
  USING ((verification_status = 'verified' AND is_active AND deleted_at IS NULL)
         OR owner_user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());
CREATE POLICY salons_owner_create ON salons FOR INSERT
  WITH CHECK (owner_user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());
CREATE POLICY salons_owner_update ON salons FOR UPDATE
  USING (owner_user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (owner_user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

CREATE FUNCTION prevent_unprivileged_salon_verification_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.verification_status IS DISTINCT FROM OLD.verification_status OR NEW.is_active IS DISTINCT FROM OLD.is_active)
     AND app_user_role() IS DISTINCT FROM 'admin' AND NOT app_is_system() THEN
    RAISE EXCEPTION 'Salon verification and activation require administrator approval'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER salons_verification_guard
  BEFORE UPDATE ON salons
  FOR EACH ROW EXECUTE FUNCTION prevent_unprivileged_salon_verification_change();

ALTER TABLE salon_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE salon_branches FORCE ROW LEVEL SECURITY;
CREATE POLICY salon_branches_public_read ON salon_branches FOR SELECT
  USING (is_active AND deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM salons s WHERE s.id = salon_id AND s.verification_status = 'verified' AND s.is_active AND s.deleted_at IS NULL
  ));
CREATE POLICY salon_branches_owner_manage ON salon_branches FOR ALL
  USING (app_user_has_salon_access(salon_id))
  WITH CHECK (app_user_has_salon_access(salon_id));

ALTER TABLE salon_verification_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE salon_verification_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY salon_verification_documents_read ON salon_verification_documents FOR SELECT
  USING (app_user_has_salon_access(salon_id))
  ;
CREATE POLICY salon_verification_documents_create ON salon_verification_documents FOR INSERT
  WITH CHECK (app_user_has_salon_access(salon_id));
CREATE POLICY salon_verification_documents_review ON salon_verification_documents FOR UPDATE
  USING (app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (app_user_role() = 'admin' OR app_is_system());

CREATE FUNCTION prevent_unprivileged_verification_document_approval() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'submitted' AND app_user_role() IS DISTINCT FROM 'admin' AND NOT app_is_system() THEN
    RAISE EXCEPTION 'Only administrators can change verification document status'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER salon_verification_document_guard
  BEFORE INSERT OR UPDATE ON salon_verification_documents
  FOR EACH ROW EXECUTE FUNCTION prevent_unprivileged_verification_document_approval();

ALTER TABLE salon_business_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE salon_business_hours FORCE ROW LEVEL SECURITY;
CREATE POLICY salon_business_hours_public_read ON salon_business_hours FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM salon_branches b JOIN salons s ON s.id = b.salon_id
    WHERE b.id = branch_id AND b.is_active AND b.deleted_at IS NULL
      AND s.is_active AND s.verification_status = 'verified' AND s.deleted_at IS NULL
  ));
CREATE POLICY salon_business_hours_owner_manage ON salon_business_hours FOR ALL
  USING (app_user_has_branch_access(branch_id))
  WITH CHECK (app_user_has_branch_access(branch_id));

ALTER TABLE salon_holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE salon_holidays FORCE ROW LEVEL SECURITY;
CREATE POLICY salon_holidays_public_read ON salon_holidays FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM salon_branches b JOIN salons s ON s.id = b.salon_id
    WHERE b.id = branch_id AND b.is_active AND b.deleted_at IS NULL
      AND s.is_active AND s.verification_status = 'verified' AND s.deleted_at IS NULL
  ));
CREATE POLICY salon_holidays_owner_manage ON salon_holidays FOR ALL
  USING (app_user_has_branch_access(branch_id))
  WITH CHECK (app_user_has_branch_access(branch_id));

ALTER TABLE employee_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY employee_profiles_read ON employee_profiles FOR SELECT
  USING (user_id = app_user_id() OR owner_user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());
CREATE POLICY employee_profiles_owner_manage ON employee_profiles FOR ALL
  USING (owner_user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (owner_user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

ALTER TABLE service_combinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_combinations FORCE ROW LEVEL SECURITY;
CREATE POLICY service_combinations_public_read ON service_combinations FOR SELECT
  USING (is_active AND EXISTS (
    SELECT 1 FROM salon_branches b JOIN salons s ON s.id = b.salon_id
    WHERE b.id = branch_id AND b.is_active AND b.deleted_at IS NULL
      AND s.is_active AND s.verification_status = 'verified' AND s.deleted_at IS NULL
  ));
CREATE POLICY service_combinations_owner_manage ON service_combinations FOR ALL
  USING (app_user_has_branch_access(branch_id))
  WITH CHECK (app_user_has_branch_access(branch_id));

ALTER TABLE barber_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE barber_services FORCE ROW LEVEL SECURITY;
CREATE POLICY barber_services_read ON barber_services FOR SELECT
  USING (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id));
CREATE POLICY barber_services_owner_manage ON barber_services FOR ALL
  USING (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id AND ep.owner_user_id = app_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id AND ep.owner_user_id = app_user_id()));

ALTER TABLE barber_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE barber_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY barber_schedules_read ON barber_schedules FOR SELECT
  USING (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id));
CREATE POLICY barber_schedules_owner_manage ON barber_schedules FOR ALL
  USING (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id AND ep.owner_user_id = app_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id AND ep.owner_user_id = app_user_id()));

ALTER TABLE barber_breaks ENABLE ROW LEVEL SECURITY;
ALTER TABLE barber_breaks FORCE ROW LEVEL SECURITY;
CREATE POLICY barber_breaks_read ON barber_breaks FOR SELECT
  USING (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id));
CREATE POLICY barber_breaks_owner_manage ON barber_breaks FOR ALL
  USING (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id AND ep.owner_user_id = app_user_id()))
  WITH CHECK (created_by = app_user_id() AND EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id AND ep.owner_user_id = app_user_id()));

ALTER TABLE chairs ENABLE ROW LEVEL SECURITY;
ALTER TABLE chairs FORCE ROW LEVEL SECURITY;
CREATE POLICY chairs_scope ON chairs FOR ALL
  USING (app_user_has_branch_access(branch_id))
  WITH CHECK (app_user_has_branch_access(branch_id));

ALTER TABLE chair_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE chair_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY chair_assignments_read ON chair_assignments FOR SELECT
  USING (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id));
CREATE POLICY chair_assignments_owner_manage ON chair_assignments FOR ALL
  USING (EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id AND ep.owner_user_id = app_user_id()))
  WITH CHECK (assigned_by = app_user_id() AND EXISTS (SELECT 1 FROM employee_profiles ep WHERE ep.id = employee_id AND ep.owner_user_id = app_user_id()));

ALTER TABLE services ENABLE ROW LEVEL SECURITY;
ALTER TABLE services FORCE ROW LEVEL SECURITY;
CREATE POLICY services_public_read ON services FOR SELECT
  USING (is_active AND deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM salons s
    WHERE s.id = salon_id AND s.verification_status = 'verified' AND s.is_active AND s.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM salon_branches b WHERE b.id = branch_id AND b.is_active AND b.deleted_at IS NULL)
  ));
CREATE POLICY services_owner_manage ON services FOR ALL
  USING (app_user_has_salon_access(salon_id))
  WITH CHECK (app_user_has_salon_access(salon_id));

ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings FORCE ROW LEVEL SECURITY;
CREATE POLICY bookings_read ON bookings FOR SELECT
  USING (customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id));
CREATE POLICY bookings_create ON bookings FOR INSERT
  WITH CHECK (customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id));
CREATE POLICY bookings_update ON bookings FOR UPDATE
  USING (customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id))
  WITH CHECK (customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id));

ALTER TABLE booking_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking_services FORCE ROW LEVEL SECURITY;
CREATE POLICY booking_services_read ON booking_services FOR SELECT
  USING (EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id));
CREATE POLICY booking_services_create ON booking_services FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id));

ALTER TABLE queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE queues FORCE ROW LEVEL SECURITY;
CREATE POLICY queues_scope ON queues FOR ALL
  USING (app_user_has_salon_access(salon_id) OR EXISTS (
    SELECT 1 FROM queue_entries qe WHERE qe.queue_id = id AND qe.customer_user_id = app_user_id()
  ))
  WITH CHECK (app_user_has_salon_access(salon_id));

ALTER TABLE queue_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE queue_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY queue_entries_read ON queue_entries FOR SELECT
  USING (customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id));
CREATE POLICY queue_entries_create ON queue_entries FOR INSERT
  WITH CHECK (customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id));
CREATE POLICY queue_entries_update ON queue_entries FOR UPDATE
  USING (customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id))
  WITH CHECK (customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id));

ALTER TABLE service_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY service_sessions_scope ON service_sessions FOR ALL
  USING (EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id))
  WITH CHECK (EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id AND app_user_has_salon_access(b.salon_id)));

ALTER TABLE service_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_events FORCE ROW LEVEL SECURITY;
CREATE POLICY service_events_scope ON service_events FOR ALL
  USING (EXISTS (
    SELECT 1 FROM service_sessions ss JOIN bookings b ON b.id = ss.booking_id
    WHERE ss.id = service_session_id
  ))
  WITH CHECK (actor_user_id = app_user_id() AND EXISTS (
    SELECT 1 FROM service_sessions ss JOIN bookings b ON b.id = ss.booking_id
    WHERE ss.id = service_session_id AND app_user_has_salon_access(b.salon_id)
  ));

ALTER TABLE customer_checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_checkins FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_checkins_scope ON customer_checkins FOR ALL
  USING (customer_user_id = app_user_id() OR EXISTS (
    SELECT 1 FROM bookings b WHERE b.id = booking_id AND app_user_has_salon_access(b.salon_id)
  ))
  WITH CHECK (customer_user_id = app_user_id() OR EXISTS (
    SELECT 1 FROM bookings b WHERE b.id = booking_id AND app_user_has_salon_access(b.salon_id)
  ));

ALTER TABLE refresh_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY refresh_sessions_scope ON refresh_sessions FOR ALL
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());

ALTER TABLE otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE otp_challenges FORCE ROW LEVEL SECURITY;
CREATE POLICY otp_challenges_system_only ON otp_challenges FOR ALL
  USING (app_is_system())
  WITH CHECK (app_is_system());

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_user_scope ON notifications FOR ALL
  USING (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

ALTER TABLE notification_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_devices_scope ON notification_devices FOR ALL
  USING (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_preferences_scope ON notification_preferences FOR ALL
  USING (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY reviews_public_read ON reviews FOR SELECT
  USING (status = 'published' OR customer_user_id = app_user_id() OR app_user_has_salon_access(salon_id));
CREATE POLICY reviews_customer_create ON reviews FOR INSERT
  WITH CHECK (customer_user_id = app_user_id() AND EXISTS (
    SELECT 1 FROM bookings b WHERE b.id = booking_id AND b.customer_user_id = app_user_id() AND b.status = 'completed'
  ));

ALTER TABLE review_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_responses FORCE ROW LEVEL SECURITY;
CREATE POLICY review_responses_read ON review_responses FOR SELECT
  USING (EXISTS (SELECT 1 FROM reviews r WHERE r.id = review_id))
  ;
CREATE POLICY review_responses_create ON review_responses FOR INSERT
  WITH CHECK (owner_user_id = app_user_id() AND EXISTS (
    SELECT 1 FROM reviews r WHERE r.id = review_id AND app_user_has_salon_access(r.salon_id)
  ));

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY subscriptions_read ON subscriptions FOR SELECT
  USING (EXISTS (SELECT 1 FROM salons s WHERE s.id = salon_id AND app_user_has_salon_access(s.id)))
  ;
CREATE POLICY subscriptions_manage ON subscriptions FOR INSERT
  WITH CHECK (app_user_role() = 'admin' OR app_is_system());
CREATE POLICY subscriptions_update ON subscriptions FOR UPDATE
  USING (app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (app_user_role() = 'admin' OR app_is_system());

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
CREATE POLICY payments_read ON payments FOR SELECT
  USING (
    app_user_role() = 'admin' OR app_is_system()
    OR (booking_id IS NOT NULL AND EXISTS (SELECT 1 FROM bookings b WHERE b.id = booking_id))
    OR (subscription_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM subscriptions s JOIN salons sl ON sl.id = s.salon_id
      WHERE s.id = subscription_id AND app_user_has_salon_access(sl.id)
    ))
  );
CREATE POLICY payments_create ON payments FOR INSERT
  WITH CHECK (app_user_role() = 'admin' OR app_is_system());
CREATE POLICY payments_update ON payments FOR UPDATE
  USING (app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (app_user_role() = 'admin' OR app_is_system());

ALTER TABLE payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_webhook_events_system_only ON payment_webhook_events FOR ALL
  USING (app_is_system())
  WITH CHECK (app_is_system());

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY invoices_read ON invoices FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM subscriptions s WHERE s.id = subscription_id
  ));
CREATE POLICY invoices_system_create ON invoices FOR INSERT
  WITH CHECK (app_is_system() OR app_user_role() = 'admin');

ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY support_tickets_scope ON support_tickets FOR ALL
  USING (created_by = app_user_id() OR (salon_id IS NOT NULL AND app_user_has_salon_access(salon_id)) OR app_user_role() = 'admin' OR app_is_system())
  WITH CHECK (created_by = app_user_id() OR app_user_role() = 'admin' OR app_is_system());

ALTER TABLE support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY support_messages_read ON support_messages FOR SELECT
  USING (EXISTS (SELECT 1 FROM support_tickets t WHERE t.id = ticket_id))
  ;
CREATE POLICY support_messages_create ON support_messages FOR INSERT
  WITH CHECK (sender_user_id = app_user_id() AND EXISTS (SELECT 1 FROM support_tickets t WHERE t.id = ticket_id));

ALTER TABLE admin_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY admin_actions_read ON admin_actions FOR SELECT
  USING (app_user_role() = 'admin' OR app_is_system())
  ;
CREATE POLICY admin_actions_create ON admin_actions FOR INSERT
  WITH CHECK (app_user_role() = 'admin' OR app_is_system());

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_read ON audit_logs FOR SELECT
  USING (app_user_role() = 'admin' OR app_is_system() OR (salon_id IS NOT NULL AND app_user_has_salon_access(salon_id)))
  ;
CREATE POLICY audit_logs_create ON audit_logs FOR INSERT
  WITH CHECK (app_is_system());

REVOKE ALL ON FUNCTION app_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_user_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_is_system() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_user_has_salon_access(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_user_has_branch_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_id() TO trimtime_app;
GRANT EXECUTE ON FUNCTION app_user_role() TO trimtime_app;
GRANT EXECUTE ON FUNCTION app_is_system() TO trimtime_app;
GRANT EXECUTE ON FUNCTION app_user_has_salon_access(uuid) TO trimtime_app;
GRANT EXECUTE ON FUNCTION app_user_has_branch_access(uuid) TO trimtime_app;

GRANT USAGE ON SCHEMA public TO trimtime_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  users, customer_profiles, owner_profiles, salons, salon_branches, salon_verification_documents,
  salon_business_hours, salon_holidays, employee_profiles, services, service_combinations,
  barber_services, barber_schedules, barber_breaks, chairs, chair_assignments, bookings,
  booking_services, queues, queue_entries, service_sessions, service_events, customer_checkins,
  refresh_sessions, otp_challenges, notification_devices, notification_preferences, notifications,
  reviews, review_responses, subscription_plans, subscriptions, payments, payment_webhook_events,
  invoices, support_tickets, support_messages, admin_actions, audit_logs
TO trimtime_app;
ALTER DEFAULT PRIVILEGES FOR ROLE trimtime_admin IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO trimtime_app;
