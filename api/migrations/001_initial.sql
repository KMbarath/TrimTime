CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  phone varchar(32) UNIQUE,
  email varchar(320) UNIQUE,
  password_hash text,
  role varchar(32) NOT NULL CHECK (role IN ('customer','owner','barber','staff','super_admin')),
  status varchar(32) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name text,
  locale varchar(16),
  metadata jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS customer_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone varchar(32),
  preferred_language varchar(16),
  preferences jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS salons (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  address text,
  timezone varchar(64) NOT NULL DEFAULT 'Asia/Kolkata',
  status varchar(32) NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS salon_branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  name text NOT NULL,
  address text,
  timezone varchar(64) NOT NULL DEFAULT 'Asia/Kolkata',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_salon_branches_salon ON salon_branches(salon_id);

CREATE TABLE IF NOT EXISTS salon_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role varchar(32) NOT NULL CHECK (role IN ('owner','barber','staff')),
  branch_id uuid REFERENCES salon_branches(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(salon_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_salon_members_user ON salon_members(user_id);

CREATE TABLE IF NOT EXISTS service_categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);

CREATE TABLE IF NOT EXISTS services (
  id uuid PRIMARY KEY,
  salon_id uuid NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  branch_id uuid REFERENCES salon_branches(id),
  category_id uuid REFERENCES service_categories(id),
  name text NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  price_inr numeric(12,2) NOT NULL CHECK (price_inr >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_services_salon ON services(salon_id);

CREATE TABLE IF NOT EXISTS barbers (
  id uuid PRIMARY KEY,
  salon_id uuid NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_barbers_salon ON barbers(salon_id);

CREATE TABLE IF NOT EXISTS barber_services (
  barber_id uuid NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  PRIMARY KEY(barber_id,service_id)
);

CREATE TABLE IF NOT EXISTS barber_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id uuid NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  weekday integer NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  CHECK (starts_at < ends_at)
);

CREATE TABLE IF NOT EXISTS barber_breaks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id uuid NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  CHECK (starts_at < ends_at)
);

CREATE TABLE IF NOT EXISTS barber_leaves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id uuid NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text,
  CHECK (starts_at < ends_at)
);

CREATE TABLE IF NOT EXISTS salon_working_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  weekday integer NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens_at time NOT NULL,
  closes_at time NOT NULL,
  UNIQUE(salon_id,weekday)
);

CREATE TABLE IF NOT EXISTS salon_policies (
  salon_id uuid PRIMARY KEY REFERENCES salons(id) ON DELETE CASCADE,
  policy jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS appointments (
  id uuid PRIMARY KEY,
  salon_id uuid NOT NULL REFERENCES salons(id),
  customer_id uuid REFERENCES users(id),
  customer_name text,
  barber_id uuid REFERENCES barbers(id),
  starts_at timestamptz NOT NULL,
  status varchar(32) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_appointments_salon_start ON appointments(salon_id,starts_at);

CREATE TABLE IF NOT EXISTS visits (
  id uuid PRIMARY KEY,
  salon_id uuid NOT NULL REFERENCES salons(id),
  appointment_id uuid REFERENCES appointments(id),
  customer_id uuid REFERENCES users(id),
  customer_name text,
  channel varchar(32) NOT NULL,
  status varchar(32) NOT NULL,
  assigned_barber_id uuid REFERENCES barbers(id),
  appointment_at timestamptz,
  physical_checked_in boolean NOT NULL DEFAULT false,
  duration_extension_minutes integer NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_visits_salon_status ON visits(salon_id,status);

CREATE TABLE IF NOT EXISTS visit_services (
  visit_id uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES services(id),
  PRIMARY KEY(visit_id,service_id)
);

CREATE TABLE IF NOT EXISTS queue_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  salon_id uuid NOT NULL REFERENCES salons(id),
  position integer,
  estimated_wait_minutes integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(visit_id)
);

CREATE TABLE IF NOT EXISTS queue_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES salons(id),
  visit_id uuid REFERENCES visits(id),
  event_type varchar(64) NOT NULL,
  actor_id uuid,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid PRIMARY KEY,
  salon_id uuid REFERENCES salons(id),
  actor_id uuid,
  action varchar(128) NOT NULL,
  resource_type varchar(64),
  resource_id text,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS otp_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone varchar(32) NOT NULL,
  otp_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key text PRIMARY KEY,
  scope text NOT NULL,
  request_hash text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY,
  user_id uuid REFERENCES users(id),
  salon_id uuid REFERENCES salons(id),
  type varchar(64) NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS device_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  platform varchar(32),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY,
  salon_id uuid REFERENCES salons(id),
  customer_id uuid REFERENCES users(id),
  amount_inr numeric(12,2) NOT NULL,
  status varchar(32) NOT NULL,
  provider_ref text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  amount_inr numeric(12,2) NOT NULL,
  status varchar(32) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  price_inr numeric(12,2) NOT NULL,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id uuid PRIMARY KEY,
  salon_id uuid NOT NULL REFERENCES salons(id),
  plan_id uuid REFERENCES subscription_plans(id),
  status varchar(32) NOT NULL,
  starts_at timestamptz,
  ends_at timestamptz
);

CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES subscriptions(id),
  amount_inr numeric(12,2) NOT NULL,
  status varchar(32) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reviews (
  id uuid PRIMARY KEY,
  salon_id uuid NOT NULL REFERENCES salons(id),
  customer_id uuid REFERENCES users(id),
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS complaints (
  id uuid PRIMARY KEY,
  salon_id uuid REFERENCES salons(id),
  customer_id uuid REFERENCES users(id),
  status varchar(32) NOT NULL,
  details text,
  created_at timestamptz NOT NULL DEFAULT now()
);
