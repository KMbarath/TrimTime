# UI API integration matrix

All protected requests use the existing server-issued bearer access token and refresh-cookie behavior. Tenant and role authorization remain server-side; the UI does not send identity headers or infer owner access from public salon listings.

## Connected customer operations

- `GET /api/discovery` — public branch discovery with text/location/service/category, price, verified-rating, open-hours, availability, wait, radius, viewport-bounds, and sorting filters. Results contain salon/branch data and aggregate service/review/queue metrics, not customer records.
- `GET /api/availability` — public date-specific appointment slots computed from active services, branch timezone, barber skills/schedules, breaks/leaves, existing appointments, and assigned visits. Empty schedules yield no slots.
- `GET /api/salons`, `GET /api/services`, `GET /api/barbers` — public discovery data; the UI filters inactive salons/services/barbers.
- `POST /api/appointments` — customer booking with one or more services. PostgreSQL verifies the chosen slot inside a transaction and creates a linked visit and queue row atomically.
- `GET /api/appointments`, `PATCH /api/appointments/:id/reschedule`, `PATCH /api/appointments/:id/status` — own booking list, transactional rescheduling, and cancellation. Rescheduling rechecks schedules, skills, breaks, leaves, and conflicts.
- `POST /api/engine/visits`, `POST /api/visits`, `GET /api/visits`, `PATCH /api/visits/:id/status` — customer walk-in enrollment through the unified lifecycle, own visit status/history, and cancellation. PostgreSQL customer visit rows include their service IDs for history/rebooking.
- `GET /api/me/saved-salons`, `PUT /api/me/saved-salons/:salonId`, `DELETE /api/me/saved-salons/:salonId` — persistent, authenticated-customer saved salons; writes are idempotent and user-scoped.
- `GET /api/me/profile`, `PATCH /api/me/profile` — customer-only profile read and display-name update. PostgreSQL uses the existing `user_profiles` table; JSON development mode uses `userProfiles`. Phone identity remains OTP-controlled and cannot be changed through this endpoint.
- `GET /api/complaints`, `POST /api/complaints` — customer-scoped support requests used by the profile's Help & Support and privacy-contact form. A privacy request is routed to support; it does not delete or export an account automatically.
- `GET /api/payments` — own payment records for completed visits, used to display receipts when a salon has recorded a payment.
- `POST /api/engine/visits/:id/on-the-way`, `POST /api/engine/visits/:id/check-in` — own appointment arrival notice and physical check-in; On The Way leaves the physical-check-in flag false.
- `GET /api/notifications`, `GET /api/reviews` — own notifications and read-only reviews.
- `POST /api/reviews` — submits one review for the authenticated customer's completed visit. Visit ownership and completion are checked server-side; rating and comment are validated; concurrent duplicates are rejected by a visit row lock and the existing unique index. The review is marked verified and an audit event is recorded atomically.
- `POST /api/auth/request-otp`, `POST /api/auth/verify-otp`, `POST /api/auth/refresh`, `POST /api/auth/logout` — existing authentication/session lifecycle. Development OTP codes are only rendered in development builds.

## Connected owner/staff operations

- `GET /api/me/salons` — newly added authenticated membership-scoped salon list; staff/barber results carry their assigned branch when applicable.
- `PATCH /api/me/salons/:salonId/location` — owner-authorized coordinate update for the salon or the owner's authorized branch; writes are validated and audited.
- `GET /api/me/salons/:salonId/branches` — lists branches scoped to the owner's salon membership or the caller's assigned branch.
- `POST /api/me/salons/:salonId/branches`, `PATCH /api/me/salons/:salonId/branches/:branchId` — create and update branch details; PostgreSQL writes use repository transactions, owner membership is rechecked in-transaction, and changes are audited.
- `GET /api/me/salons/:salonId/branches/:branchId/working-hours`, `PUT /api/me/salons/:salonId/branches/:branchId/working-hours` — read and atomically replace branch opening periods; overlapping intervals, invalid days, and invalid times are rejected. Published branch hours override salon-wide hours and constrain both discovery open-state and appointment availability; closed days return no slots. JSON development writes use serialized mutations.
- `GET /api/services`, `GET /api/barbers` — directory data filtered in the UI to the authenticated salon/branch list.
- `POST /api/salons`, `POST /api/services`, `POST /api/barbers` — create salon/service/barber-directory records. The UI warns that salon activation and trusted barber login provisioning are separate.
- `PATCH /api/services/:id` — owner/staff service name, duration, price, and active-state updates. Authorization is branch-aware, future appointment duration changes are rejected, writes are transactional, and audit events are recorded.
- `GET /api/engine/salons/:salonId/queue` — authorized queue reads, branch-scoped where required.
- `POST /api/engine/visits`, `POST /api/engine/visits/:id/assign`, `POST /api/engine/visits/:id/check-in`, `PATCH /api/engine/visits/:id/status`, `POST /api/engine/visits/:id/extend`, `POST /api/engine/visits/:id/services` — unified manual visit and queue operations.
- `POST /api/engine/visits/:visitId/payment` — owner/staff-only manual cash or directly confirmed UPI record for a completed visit. The visit row is locked in a transaction, tenant/branch scope is checked, duplicate paid records are rejected, and an audit event is written.
- `GET /api/payments` — salon/branch-scoped transaction history for the authorized owner/staff account.
- `POST /api/payments` — intentionally rejects unlinked payment creation; no provider success is simulated.
- `POST /api/engine/appointments` — owner/staff phone or in-person guest appointments; checks salon/branch authorization, reuses published slot availability, and transactionally creates the appointment, linked visit, queue row, and audit event.
- `GET /api/appointments`, `PATCH /api/appointments/:id/reschedule`, `PATCH /api/appointments/:id/status` — authorized appointment operations.
- `GET /api/engine/barbers/:barberId/schedule`, `PUT /api/engine/barbers/:barberId/schedule` — owner/staff weekly schedule management with salon/branch authorization, overlap validation, future-appointment protection, transaction locking, and audit history.
- `POST /api/engine/barbers/:barberId/unavailability` — temporary unavailability.
- `GET /api/engine/salons/:salonId/policy` — newly added owner-authorized read of the existing policy.
- `PUT /api/engine/salons/:salonId/policy` — existing owner policy update.

## Maps and location configuration

- `web/src/components/MapView.jsx` uses Leaflet with configurable `VITE_MAP_TILE_URL` and `VITE_MAP_ATTRIBUTION`. The default renders OpenStreetMap tiles with required attribution; operators must comply with the selected provider's usage policy and rate limits.
- Directions are links to Google Maps using stored coordinates. There is no geocoding service; location text search matches data already published on salon/branch records.
- `api/migrations/010_discovery_location.sql` adds nullable coordinate/address fields, branch-specific working hours, verified review linkage, and supporting indexes/constraints. It was applied and rolled back/reapplied only on the disposable local `trimtime_pg_test` database.

## Connected barber and administrator operations

- Barber: `GET /api/me/salons`, `GET /api/visits`, `GET /api/appointments`, `POST /api/engine/visits/:id/check-in`, `PATCH /api/engine/visits/:id/status`. Server filtering keeps visits assigned to that barber.
- Super Admin: `GET /api/admin/overview`. Only aggregate counts are displayed.

## Not connected because the required contract is absent or insufficient

- Geocoding and customer-facing barber skill details.
- Customer notification-preference persistence/delivery, app localization, self-service account deletion/data export, QR camera scan, and turn alerts.
- Owner calendar/visual scheduling, customer visit history, display/QR controls, revenue analytics, subscriptions, owner notifications, and review moderation.
- Provider-backed payment initiation, confirmation, refunds, and reconciliation are not connected. Cash and UPI entries are manual records only.
- Super Admin detail/moderation/monitoring/settings screens.

No client-generated queue position, wait time, payment success, salon record, or dashboard metric is used.
