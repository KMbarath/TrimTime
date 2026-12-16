# TrimTime

Mobile-first React app and TypeScript API for salon discovery, appointment availability, and booking.

## Local setup

1. Copy `.env.example` to `.env`; replace the example values with local-only secrets.
2. Set `POSTGRES_PASSWORD` and the matching password in `MIGRATIONS_DATABASE_URL`.
   Set `TRIMTIME_APP_PASSWORD` and the matching password in `DATABASE_URL`.
3. Start the local PostGIS database with `docker compose up -d`.
4. Apply migrations with `npm run db:migrate`.
5. Start the API with `npm run dev:api` and the web app with `npm run dev -- --port 4173`.

The Compose database binds to `127.0.0.1:5433`, not the default PostgreSQL port.
The API uses port `3002` so it does not collide with other local projects.
Migrations run as `trimtime_admin`; the API connects as the separate
non-owner `trimtime_app` role so row-level security is enforced.
Only the migration command requires `MIGRATIONS_DATABASE_URL`; the running API
uses `DATABASE_URL` and does not need the migration credentials.
The current environment has no Docker installation and no PostGIS extension in
its existing PostgreSQL 17 server. That instance was not modified. Migrations
001–005 were applied and verified against a separate PostgreSQL 18/PostGIS 3.7
development cluster on port 55432, including the runtime role's non-superuser,
non-BYPASSRLS configuration. This isolated cluster is for validation only and
is not the repository's Compose database.

## Backend foundation

- Express REST API with versioned routes, request IDs, security headers, CORS,
  rate limits, structured errors, and liveness/readiness checks.
- PostgreSQL/PostGIS schema and ordered SQL migrations. Row-level security
  policies are enabled on identity, salon, booking, queue, and payment data.
- Public, paginated salon discovery with optional geospatial filtering,
  postal-code search, salon/branch details with weekly hours and contact
  information, and service listings; authenticated profile read/update endpoints.
- E.164 phone-based OTP challenge flow with hashed codes, expiry, attempt limits,
  resend throttling, opaque rotating refresh tokens, and role claims.
- OTP delivery adapter for local development and Twilio. Production refuses the
  development console adapter.
- Customer and salon-owner phone login/registration. Development-only OTP is
  `11111`; it is never accepted as a production OTP. Local development can
  auto-verify owner-created salons using `SALON_AUTO_VERIFY=true`; production
  rejects this setting and requires administrator verification.
- Unauthenticated browser launches open sign-in; stored sessions are verified
  against the API before opening customer or owner screens. Refresh rotation is
  single-flight in the browser, logout revokes server sessions, and OTP resend
  follows the server-provided cooldown.
- Owner tools to create salons and branches with weekly opening hours, set
  chair capacity, upload a salon cover image, create a service catalogue, add
  barbers with service qualifications and weekly schedules, configure a stable
  5–60 minute appointment interval, and manage bookings.
- Salon cover images are stored on local disk under `UPLOADS_DIR` for local
  development. Use managed object storage before deploying multiple instances.
- Timezone-aware appointment availability using branch hours, holidays,
  temporary closures, barber schedules and breaks, service skills and buffers,
  chair availability, existing reservations, and optional salon-local preferred
  time ranges. Availability uses a deterministic branch-configured slot grid
  and excludes past or conflicting appointments.
- Customer booking, listing, cancellation, and rescheduling APIs; owner
  booking management, status transitions, and temporary availability
  exceptions. Booking writes use database transactions, idempotency keys,
  advisory/resource locks, overlap exclusion constraints, and immutable service
  price/detail snapshots.
- Customer booking screens use the APIs for salon and service discovery,
  availability, date and time-range selection, OTP sign-in, booking review and
  confirmation, booking history, cancellation, and rescheduling. Booking
  requests remain pending until an owner confirms them.
- Customer discovery can request the device's location on explicit action or
  search by salon, service, city, locality, or postal code. Branch coordinates
  can be captured with the owner's explicit location action or entered
  manually; no location is fabricated or continuously tracked.
- Booking events, confirmation/cancellation/reschedule notifications, and
  scheduled reminder records are persisted in PostgreSQL. There is no delivery
  worker or external notification provider configured yet.
- OpenAPI description: `server/openapi.yaml`.

`OTP_PROVIDER=console` logs the verification code only in local development.
Production SMS requires Twilio credentials; no SMS, push, email, or payment
provider credentials were supplied. Set `VITE_API_BASE_URL` when the browser
cannot reach the API at `http://localhost:3002/api/v1`.

## Current implementation boundary

The appointment booking and availability phase and basic owner setup/booking
screens are implemented. The live queue engine, advanced owner operations,
barber and administrator applications, booking payments, and external
notification delivery remain in progress. The isolated development migrations
do not imply that the existing PostgreSQL 17 instance or a deployment database
has been migrated.
Before production, provision the supported PostGIS database, apply migrations
using the migration role, configure OTP and notification delivery, and run the
integration tests against the target database version.

## Validation

```sh
npm test -- --pool=threads --maxWorkers=1
npm run build
```

The database-backed booking suite is opt-in. Point both variables at a dedicated
loopback `*_test` database on a non-default PostgreSQL port; the suite rejects
the default PostgreSQL port and does not run migrations or drop the database:

```sh
TRIMTIME_TEST_DATABASE_URL=postgresql://trimtime_app:...@127.0.0.1:55432/trimtime_booking_test \
TRIMTIME_TEST_MIGRATION_DATABASE_URL=postgresql://trimtime_admin:...@127.0.0.1:55432/trimtime_booking_test \
npx vitest run server/modules/bookings/bookings.integration.test.ts --pool=threads --maxWorkers=1
```

`npm run build` performs the TypeScript checks and production web bundle. There
is currently no dedicated lint script in `package.json`.

The current local validation services are available at `http://localhost:4173/`
(web) and `http://localhost:3002/` (API). The isolated databases are
`trimtime_local_dev` and `trimtime_booking_test` on PostgreSQL 18 port 55432.
They are separate from the existing PostgreSQL 17 instance and any deployment
database.
