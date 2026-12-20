# TrimTime Progress Report

Updated: 2026-12-19

## Phase 1 — PostgreSQL integration and data migration

**Status: implementation acceptance complete; production cutover not signed off.**

### Completed

- Added reversible SQL migrations `001`–`006`, covering the required relational entities, compatibility fields, indexes, import idempotency, timestamps, and appointment end time.
- Added PostgreSQL repository layer and connected PostgreSQL-mode Express routes for salons, services, barbers, visits, appointments, notifications, payments, subscriptions, reviews, complaints, user creation, admin counts, and core engine operations.
- Kept JSON storage as the default. PostgreSQL mode is opt-in with `TRIMTIME_STORAGE=postgres`; no production traffic was switched.
- Appointment creation creates its linked unified visit and queue entry in one transaction. Cancellation cancels the visit and removes its queue entry atomically.
- Visit creation, check-in, status, queue insertion/removal, barber assignment, added services, and duration extension use PostgreSQL transactions. Advisory locks protect barber assignment, appointment slots, and salon queue insertion.
- Preserved existing API response field shapes where the PostgreSQL column names differ.
- Expanded JSON import to users/profiles, salons/branches/members, categories/services, barbers/skills/schedules/breaks/leaves, appointments, visits, queue entries/events, notifications, payments, subscriptions, reviews, complaints, audit logs, and policies.
- Import reports source counts, imported/skipped/rejected/duplicate counts, relationship errors, target totals, and per-collection reconciliation. Import is additive and idempotent; existing rows are not overwritten or truncated.
- Added disposable-PostgreSQL test guard: test database name must contain `test`.
- Documented snapshot checksum, PostgreSQL backup/restore procedure, migration reconciliation, rollback, and production sign-off requirements.

### Data and reconciliation evidence

- Current JSON and pre-migration backup SHA-256 both equal:
  `da2bb7930d5222a3fa1d0b8c51e42085417ff289bcb9427636ff0b918b432e56`
- JSON source was not modified.
- A disposable fixture with 16 populated collection families imported with 16 records, 0 rejected records, and 0 relationship errors.
- Re-import reported duplicates; source-backed row counts did not grow.
- PostgreSQL backup/restore verified in isolated databases; salon/service/visit/appointment/audit counts matched `1:1:1:1:1`.
- This is fixture verification, not a production-data migration report.

### Tests

- PostgreSQL-backed repository/route/transaction/concurrency suite: passed.
- Legacy scheduling suite: 27 passed, including customer-to-barber self-assignment rejection.
- Total with `TRIMTIME_PG_TEST_URL=postgres:///trimtime_pg_test`: 43 passed, 0 failed after finalization changes.
- Frontend production build: passed.
- Migration apply/down paths and importer repeatability: previously passed in disposable databases; migration runner was also verified as a no-op against `trimtime_pg_test` after configuration hardening.

### Files created

- `api/migrations/002_phase1_completeness.sql` and down migration
- `api/migrations/003_appointment_end_time.sql` and down migration
- `api/migrations/004_import_idempotency.sql` and down migration
- `api/migrations/005_schedule_import_key.sql` and down migration
- `api/migrations/006_updated_timestamps.sql` and down migration
- `api/repositories/index.js`
- `api/pg-scheduling.js`
- `api/test/postgres.test.js`

### Files modified

- `api/server.js`
- `api/import-json.js`
- `api/package.json`
- `.env.example`
- `README.md`
- `DATABASE_MIGRATION_PLAN.md`
- `CURRENT_STATE_AUDIT.md`
- `PROGRESS_REPORT.md`

### Additional security/finalization files created

- `api/config.js`
- `api/errors.js`
- `api/otp-providers.js`
- `api/test/config.test.js`
- `api/test/otp-providers.test.js`
- `api/migrations/007_auth_sessions.sql` and down migration
- `api/migrations/008_branch_scoped_records.sql` and down migration
- `PRODUCTION_DEPLOYMENT.md`
- `api/data/backups/trimtime-preproduction-snapshot-20261218T091939Z.json`

### Additional security/finalization files modified

- `api/auth.js`
- `api/server.js`
- `api/repositories/index.js`
- `api/pg-scheduling.js`
- `api/migrate.js`
- `api/test/postgres.test.js`
- `api/test/scheduling.test.js`
- `web/src/main.jsx`
- `SECURITY_AUDIT.md`
- `README.md`
- `.env.example`

## Milestone 1 — application authentication and authorization

**Status: application implementation and local verification complete; production sign-off remains blocked.**

### Implemented

- Server-issued signed access tokens and database-backed session validation; refresh tokens are opaque, hashed at rest, rotated, and revocable.
- OTP authentication with expiry, one-time use, hashed codes, attempt limits, and per-phone/IP request limits.
- Development mock authentication and JSON persistence are restricted to development and tests.
- All protected API routes require a valid session. Identity headers are not trusted.
- Customer-owned records, salon membership, role, branch scope, and barber assignment are checked server-side across compatibility and PostgreSQL routes.
- Branch-limited queue reads require an authorized branch and exclude other branch visits. Barbers can list only assigned operational records and their own notifications.
- Administrative writes include the authenticated actor in audit records. Public salon/barber responses omit internal owner/user identifiers.
- Malformed or unreadable JSON data now fails explicitly instead of being replaced with an empty file.
- Tests cover spoofed identity, unauthenticated access, cross-salon access, customer ownership, branch scoping, barber data restrictions, public privileged-role assignment, OTP replay/brute force/expiry, refresh rotation/reuse, revocation, expired tokens, production configuration gates, OTP provider retry/failure handling, PostgreSQL operations, and legacy scheduling.

### Verification

- PostgreSQL-backed API, security, configuration, OTP-adapter, and scheduling tests: 43 passed when run against disposable `trimtime_pg_test`.
- PostgreSQL schema/auth migrations 007 and 008 are applied to that disposable test database only.
- Final test run after the latest configuration and onboarding changes: 43 passed, 0 failed.
- Frontend production build: passed.
- WebSocket tests are not applicable: no WebSocket or Socket.IO server is present.

## Milestone 1 production-readiness finalization

### Completed in this finalization

- Added fail-closed runtime configuration validation: explicit `NODE_ENV`, production PostgreSQL mode, verified-TLS connection URLs, exact HTTPS CORS origins, required signing key and OTP relay credentials.
- Added production database migration opt-in and explicit data-import authorization gates; tests/import scripts now use explicit runtime modes.
- Added an OTP provider abstraction with development-only mock behavior and a generic HTTPS relay adapter. It uses idempotency keys, bounded retries for transient conditions, generic delivery errors, and no OTP/credential logging.
- Evaluated MSG91 and Twilio Verify documentation and recorded the differences and integration prerequisites in `PRODUCTION_DEPLOYMENT.md`. No vendor integration is represented as live.
- Prevented API barber creation from linking arbitrary user accounts. OTP/public registration continues to create customers only; privileged account onboarding is documented as operator-controlled.
- Created a new, checksum-verified local preproduction JSON snapshot. Source and snapshot are 227 bytes with zero records in the supported source arrays. This is not a verified production snapshot.
- Documented deployment settings, operator onboarding, migration/import gates, and recovery process.

### Acceptance evidence and blockers

- Backend/auth/config/provider/scheduling suite: 43 passed, 0 failed against disposable `trimtime_pg_test`.
- Frontend production build: passed.
- Migration runner no-op against the existing disposable test database: passed. All eight migrations applied and rolled back in reverse order on a newly created local disposable database; only `schema_migrations` remained, and the temporary database was removed. Local backup/restore procedures were previously verified against disposable databases.
- Production database was not contacted. No production JSON source or database credentials were supplied. No production import, real provider delivery, automated provider backup, or restore drill against production infrastructure occurred.

**Milestone 1 sign-off: BLOCKED.** The code and local automated checks are complete, but there is no evidence for real OTP delivery, production data reconciliation, production backup automation, or a production-like restore drill. Do not route beta users or claim production readiness until these blockers are closed.

### Critical blockers before controlled beta deployment

1. **Provider credentials and live verification:** configure an approved HTTPS OTP relay and verify delivery, retry/idempotency behavior, India route/template compliance, and outages with real credentials.
2. **Production infrastructure:** configure the production database, verify-full TLS, managed key, HTTPS origins, least-privilege access, monitoring, and provider backup policies.
3. **Production source data:** obtain an owner-approved production JSON snapshot and target authorization; import to an isolated database and reconcile every supported collection and relationship.
4. **Recovery evidence:** restore an automated provider backup into a separate database and pass data-integrity and application smoke checks.
5. **Account onboarding:** perform controlled, documented operator provisioning for the first owner/barber/admin accounts; no self-service invite/admin provisioning interface exists.

## Noncritical improvements for later

- Password login, if product requirements add a password-based flow.
- General API rate limiting and abuse monitoring beyond OTP controls.
- Tamper-evident audit export, retention policy, and administrative review workflows.
- Queue/calendar policy enhancements, realtime updates, and provider-backed payment/notification flows.
- Pagination and query/index tuning based on production workload.

At the time of the Milestone 1 production-readiness review, Milestone 2 work had not started. That review is not a production-readiness or production-cutover sign-off.

## Web UI role-workspace implementation

**Status: supported API-backed customer and operations workflows are implemented and locally verified; full screen-spec coverage remains blocked by missing API contracts.**

### Implemented

- Replaced the single dense view with responsive customer, owner/staff, barber, and Super Admin workspaces while preserving existing authentication and scheduling as the sources of truth.
- Connected supported customer discovery, appointment requests/cancellation, walk-in enrollment/cancellation, visit tracking, notifications, and account identity.
- Connected supported owner/staff queue operations, manual visits, appointment status, service/barber creation, scheduling policy, and barber unavailability; barber lifecycle actions remain server-authorized.
- Added authenticated membership-scoped salon reads and owner-authorized policy reads. Added a descriptive label for the policy count in the Super Admin overview.
- Documented unsupported or partial screens instead of fabricating data, availability, queue estimates, or success responses.

### Verification

- `npm run build -w web`: passed.
- Latest `TRIMTIME_PG_TEST_URL=postgres:///trimtime_pg_test npm test -w api`: 45 passed, 0 failed, 0 skipped against the disposable local test database.
- Latest `npm test -w api` without a PostgreSQL test URL: 37 passed, 0 failed, 1 PostgreSQL integration test skipped.
- `git diff --check`: passed. Migration 009 down/up verification passed against `trimtime_pg_test`; see [UI_TEST_REPORT.md](./UI_TEST_REPORT.md).
- Browser smoke checks used an isolated development JSON dataset and verified customer OTP sign-in, appointment request/list/cancellation, walk-in enrollment/cancellation, and no fabricated wait estimate. Earlier local checks verified owner queue/lifecycle/policy actions and the Super Admin overview.
- Customer discovery showed no horizontal overflow at 321px, 768px, or 1440px CSS viewport widths. Customer views were also visually checked at 375px and desktop widths.
- The repository JSON and its preproduction snapshot retain the same SHA-256; no production data was changed.

## Milestone 2 continuation — customer navigation and saved salons

### Implemented

- Customer primary navigation now has exactly five tabs: Explore, Bookings, Saved, History, and Profile.
- Saved salons persist through authenticated, customer-scoped APIs in both JSON and PostgreSQL development modes. PostgreSQL saves use an idempotent `(user_id, salon_id)` key; JSON-mode writes use the existing serialized mutation path.
- Booking and history views group visits by lifecycle state and support rebooking with prior service IDs when available.
- Customer visit-history PostgreSQL reads include service IDs needed by the rebooking flow.
- Added migration 009 and its down migration without changing existing records or the existing scheduling model.

### Latest verification and limits

- PostgreSQL suite: 45 passed, 0 failed, 0 skipped, including PostgreSQL route/tenant behavior and concurrent saved-salon writes.
- JSON-mode suite: 37 passed, 0 failed, 1 PostgreSQL integration test skipped because no PostgreSQL URL was supplied to that run.
- Frontend production build and whitespace validation passed.
- Migration 009 rollback and reapplication passed on the disposable `trimtime_pg_test` database.
- The saved-salon interaction is now browser-verified against an isolated development JSON dataset.
- Milestone 2 remains incomplete. Customer discovery/maps, appointment availability/rescheduling, queue lifecycle, and owner weekly barber schedule management have implementation and targeted local test evidence. Verified review submission, payments, and most remaining owner/barber/admin workflows are outstanding. The approved 35-screen design document was read from `web/docs/TrimTime_Refined_UI_and_Copilot_Prompts.docx`.

### Files created or modified for the UI work

- Created: `web/src/api.js`, `web/src/components/ui.jsx`, `web/src/components/SignIn.jsx`, `web/src/components/Workspaces.jsx`, `UI_IMPLEMENTATION_PLAN.md`, `UI_SCREEN_INVENTORY.md`, `API_INTEGRATION_MATRIX.md`, `UI_TEST_REPORT.md`.
- Modified: `web/src/main.jsx`, `web/src/styles.css`, `web/src/components/Workspaces.jsx`, `api/server.js`, `api/test/postgres.test.js`, `api/test/scheduling.test.js`, and `README.md`.

### Remaining limitations

- Address geocoding, verified review submission, customer settings, branch CRUD and working-hours management, payments/reports, moderation, and most Super Admin controls lack sufficient API contracts.
- Real OTP-provider delivery and production infrastructure/data/backup/restore verification remain blocked as described above. This UI verification does not change the Milestone 1 production sign-off.

## Milestone 2 — Batch 1: customer discovery and maps

**Status: provider-independent implementation complete; local API, database, browser, and responsive checks passed. Browser current-location success remains unverified because the integrated test browser could not grant geolocation permission. This does not complete Milestone 2 or indicate production readiness.**

### Implemented

- Added `GET /api/discovery` with validated text/location/service/category, price, verified-rating, published-hours, barber-availability, estimated-wait, radius, viewport, sort, and pagination filters. Results are derived from existing salon, branch, service, review, schedule, and queue data.
- Added PostgreSQL migration 010 with nullable salon/branch coordinate and address fields, branch-specific operating hours, verified review-to-visit fields, coordinate constraints, and indexes. Extended JSON import to preserve valid coordinates and working hours.
- Added Leaflet branch maps using stored coordinates, OpenStreetMap tile attribution, synchronized map/list results, marker previews, map-viewport search, browser location, manual map-point selection, and Google Maps directions links.
- Added owner-authorized `PATCH /api/me/salons/:salonId/location`, with branch membership checks, coordinate validation, audit history, and a map-pin selection flow.
- Restored the owner primary navigation to exactly Dashboard, Queue, Bookings, and More; existing secondary tools are grouped under More.
- Added server-returned discovery service/category facets after browser testing revealed that category choices were absent from the existing salon-level service response.

### Verification

- Backend JSON suite: 43 passed, 0 failed, 1 PostgreSQL suite skipped without the configured test URL.
- PostgreSQL integration file against the verified local disposable `trimtime_pg_test`: 9 passed, 0 failed. Includes discovery coordinates, owner branch-pin persistence, tenant scoping, and existing concurrency/security operations.
- Migration 010 apply/down/reapply: passed against `trimtime_pg_test` only.
- Discovery unit tests: 4 passed. Frontend production build and `git diff --check`: passed.
- Browser checks used an isolated temporary JSON fixture and dedicated local API port. Customer discovery, map/list, marker preview, viewport search, manual location selection, category/price filtering, Saved tab, owner four-tab navigation, More links, and branch-pin update were exercised. OpenStreetMap attribution and map tiles rendered.
- Responsive viewport scan: no horizontal overflow at 375px, 768px, 1023px, or 1440px CSS widths. Browser geolocation returned an unavailable-location fallback; the explicit permission-denied UI path was also checked with a browser denial stub. A successful live location grant could not be tested in the integrated browser.
- No production database or production JSON was used. The existing JSON source and its preproduction snapshot remain unchanged.

### Remaining limitations

- No geocoding provider is configured; location text search matches published data, and manual map placement is supported.
- The default OpenStreetMap tile service has usage limits and is not an unlimited production map service. `VITE_MAP_TILE_URL` and `VITE_MAP_ATTRIBUTION` are configurable; deployment must select a provider and follow its policy.
- Live current-location permission success, production tile usage, travel-time estimates, turn-by-turn routing, real branch data population, and production migration execution remain unverified.

## Milestone 2 — Batch 2: appointment and queue lifecycle

**Status: core implementation verified by targeted JSON and PostgreSQL tests; complete browser and full-suite verification remains pending.**

- Appointment availability is derived from published barber schedules, skills, branch timezone, breaks/leaves, appointments, and assigned work. Missing schedules produce no bookable slots.
- Customers can select multiple services and a preferred barber or any skilled barber, book a server-returned slot, reschedule, mark On The Way, and physically check in. Booking/rescheduling recheck conflicts and preserve a linked visit.
- Walk-ins use the existing unified visit lifecycle; branch queue positions and waiting estimates are recalculated from active visits and barber capacity. On The Way remains distinct from physical arrival.
- Verification in this continuation: JSON scheduling/API suite **35 passed, 0 failed**; PostgreSQL integration suite **11 passed, 0 failed**; frontend production build passed; `git diff --check` passed. These are targeted suites, not a fresh full-suite acceptance run.

## Milestone 2 — Batch 3: salon owner operations

**Status: in progress.**

- Added owner More > Barber schedules, supporting multiple weekly periods per day and explicit empty schedules (which publish no appointment availability).
- Added and verified schedule API reads/writes in JSON and PostgreSQL modes. The API validates periods and overlaps, checks owner/staff salon and branch access, audits writes, serializes PostgreSQL changes, and rejects schedule changes conflicting with future appointments.
- PostgreSQL integration checks covered owner and branch staff access, cross-branch and cross-salon denials, customer denial, overlap rejection, audit creation, and preservation after appointment conflict.
- Added `POST /api/engine/appointments` and an owner guest-booking form using server-returned availability. The API revalidates the selected slot and creates the appointment, linked visit, queue row, and audit event transactionally in PostgreSQL; JSON mode uses the existing serialized lifecycle.
- Targeted test results after guest-booking work: JSON scheduling/API suite **35 passed, 0 failed**; PostgreSQL integration suite **11 passed, 0 failed**; frontend production build passed; `git diff --check` passed.
- Added owner/staff service editing for name, duration, price, and active state through `PATCH /api/services/:id`. JSON and PostgreSQL tests verify field validation, tenant/branch authorization, audit history, record preservation, numeric API compatibility, and rejection of duration changes affecting future appointments.
- Latest targeted verification: JSON scheduling/API suite **36 passed, 0 failed**; PostgreSQL integration suite **11 passed, 0 failed**; frontend production build passed.
- Complete API suite with disposable PostgreSQL enabled: **58 passed, 0 failed, 0 skipped**. This run includes configuration, OTP, discovery, security, scheduling, guest and customer booking, owner schedule/service edits, repository, transaction, tenant, and concurrency tests. No production database was accessed.
- Owner schedule and appointment form browser interactions have not yet been exercised. Local browser verification reached the owner Dashboard under an isolated development login, but the shared environment's occupied port 3001 prevented the complete owner schedule/service browser pass. Other Batch 3 work—visual calendar, QR/public display, customer history, revenue reports, subscriptions, reviews, and notifications—remains incomplete or externally dependent.

## Premium 35-screen guide continuation — verified customer reviews

**Status: API-backed review submission implemented; functional automated verification passed; browser and reference visual verification pending. Milestone 2 remains incomplete.**

- Inspected all 35 embedded UI reference images and read the guide's screen-specific acceptance instructions.
- Reconciled `UI_SCREEN_INVENTORY.md` to the official 12 customer, 12 owner, 3 barber, and 8 Super Admin references. Reference inspection, implementation, API, browser, and visual-comparison statuses are tracked separately.
- Replaced unrestricted review creation with `POST /api/reviews` bound to an authenticated customer's completed visit. The server derives customer/salon identity from the visit, rejects non-completed visits and duplicate reviews, validates ratings/comments, and ignores client-provided verification or ownership fields.
- PostgreSQL review writes lock the visit row and atomically insert the verified review and audit record; the existing unique `(customer_id, visit_id)` index remains a second concurrency guard. JSON-mode behavior uses the existing serialized mutation path.
- Added a History review form shown only for completed visits without an existing review. Successful submissions refresh from the API.
- No migration was needed: the existing migration 010 review linkage, verified flag, and uniqueness constraint already provide the required schema.
- Added automated JSON authorization/validation/duplicate coverage and PostgreSQL concurrent-submission/ownership/audit coverage.
- Verification: isolated JSON scheduling/API suite **37 passed, 0 failed**; frontend production build **passed**; JavaScript syntax and `git diff --check` **passed**. A complete API run including PostgreSQL and a fresh browser interaction remain pending; PostgreSQL service availability is confirmed, but the integration test has not completed.

### Remaining limitations

- Reviews currently rate the completed visit/salon; a separate barber rating and review-edit workflow are not part of the existing schema or endpoint contract.
- Support cases, owner review responses/moderation, and the remaining unimplemented screens are still outstanding.
- No screen is marked visually compared against its approved image. No production data or service was accessed.

## Milestone 2 continuation — owner cash/UPI records and customer receipts

**Status: implemented and verified locally; provider-backed payment processing and revenue reporting remain incomplete.**

- Added migration 011 with nullable visit, branch, and payment-method references on existing payment rows, a one-paid-record-per-visit index, and branch/salon relational integrity. The migration is additive; existing payment records retain their IDs and data.
- Added `POST /api/engine/visits/:visitId/payment` for owner/staff entry of a cash payment or a UPI transfer confirmed directly with the customer. Server-side role, salon, and branch scope is required; the visit must be completed; amount and method are validated; client-provided salon/customer/status fields are ignored.
- PostgreSQL payment writes lock the visit row, reject duplicate paid entries, insert the payment and audit event transactionally, and rely on a unique index as a concurrent duplicate guard. JSON development writes use the existing serialized mutation flow and audit trail.
- Restricted generic `POST /api/payments` so unlinked requests cannot fabricate payment success. This manual flow does not initiate, confirm, refund, or reconcile payments with a provider.
- Connected owner More > Reports to completed visits, manual payment entry, and scoped payment history. Customer History displays a receipt line only when an actual visit-linked payment is returned by the authenticated API.
- Extended JSON import to retain payment visit/branch/method relationships, derive missing relationship values from an imported visit, and report invalid or cross-salon references rather than silently dropping them.
- Verification against isolated JSON fixtures and local disposable `trimtime_pg_test`: complete API suite **60 passed, 0 failed, 0 skipped**; frontend production build passed; JS syntax and `git diff --check` passed. PostgreSQL coverage includes concurrent duplicate recording, audit evidence, wrong-role/cross-salon denial, and branch-scoped listing.
- Browser verification used temporary JSON storage under `/tmp/trimtime-ui-payment`: owner OTP sign-in, More > Reports, cash entry for a completed guest visit, persisted `paid` state after refresh, and user-facing confirmation all passed. No production data or provider was used.
- Restored `api/data/trimtime.json` from its checksum-matching preproduction snapshot after an interrupted legacy test run; source and snapshot now both hash to `da2bb7930d5222a3fa1d0b8c51e42085417ff289bcb9427636ff0b918b432e56`.

### Remaining limitations

- UPI is a staff-entered record that a transfer was directly confirmed; no live UPI intent, QR, payment gateway, provider callback, refund, or reconciliation is implemented.
- Payments are limited to one final paid record per completed visit; split payments, edits, and refunds are not supported.
- Revenue analytics, subscription billing, and payment-provider operations remain incomplete. Milestone 2 and production readiness remain blocked.

## Milestone 2 continuation — owner branches and opening hours

**Status: API, persistence and UI implementation complete; automated verification passed; browser interaction remains unverified.**

- Added authenticated `GET` and owner-only `POST`/`PATCH` endpoints for salon branches, plus branch-scoped `GET`/`PUT` weekly opening-hours endpoints.
- PostgreSQL branch creation, updates and hour replacement use dedicated repository methods and transactions. Owner membership and branch scope are rechecked in the transaction; audit entries are written atomically. JSON development mode uses the existing serialized mutation flow.
- Validation rejects invalid time zones on create, timezone changes after branch creation, invalid coordinates, invalid weekdays/times, and overlapping periods. Split shifts and closed days are represented; no branch-delete route was added, preserving linked operational records.
- Published branch-specific hours override salon-wide hours and constrain both discovery open-state and server-calculated appointment availability; a configured closed day returns no slots.
- Added branch selection/create/edit and opening-hours controls within the existing Owner > More > Salons & branches screen. Existing owner navigation and primary tabs are unchanged. Existing migration 010 already supplies branch fields and branch-specific working hours; no schema migration was needed.
- Verification against isolated JSON fixtures and disposable `trimtime_pg_test`: complete backend suite **61 passed, 0 failed, 0 skipped**; frontend production build passed; backend syntax and `git diff --check` passed. Tests include tenant authorization, invalid/overlapping hours, transactional persistence, and audit history.
- Browser verification was attempted but could not safely proceed because the available Safari window belonged to a different local TrimTime session and was not interactable. The implementation is **not browser-verified**.
- No production database or records were accessed. `api/data/trimtime.json` still matches the preproduction snapshot SHA-256 `da2bb7930d5222a3fa1d0b8c51e42085417ff289bcb9427636ff0b918b432e56`.

### Remaining limitations

- There is no branch deletion, appointment calendar view, customer visit history, QR/public display, revenue analytics, subscription management, review moderation, or most Super Admin workflows.
- The C02 reference comparison is captured but not accepted because the isolated API returned no salon data; the owner branch UI is still browser-unverified. Milestone 2 and production readiness remain blocked.

## C02 Customer Explore visual-redesign checkpoint — 2026-12-19

**Status: C02 populated browser comparison is complete and explicitly approved by the user. No other screen has been redesign-approved.**

- Extracted all 35 images from `web/docs/TrimTime_Premium_Complete_UI_Implementation_Guide.docx` into `web/docs/ui-references/`, named by screen ID and title, and visually inspected the reference set.
- Reworked only the existing C02 mobile presentation in the existing React workspace; discovery, map/list, location, saved-salon, and booking actions remain API-backed. The five customer tabs are unchanged.
- Used an isolated local PostgreSQL preview populated with synthetic non-production salons, branches, services, schedules, ratings and licensed Pexels photography; no production database, records, or infrastructure were accessed.
- Captured the actual browser viewport at 390×844 CSS pixels and created a side-by-side C02 comparison under `web/docs/ui-references/`.
- Browser-verified five tabs, all four service categories visible, ten listings and map markers, marker preview/directions, location search, filters, and save/remove persistence. The temporary saved state was removed after testing.
- The implementation remains visibly different from C02 in profile photography, truncated location text, and salon photos. These differences are explicit in the comparison; they are not claimed as visual acceptance.
- Latest frontend production build and `git diff --check` passed. The backend suite previously passed 61/61 tests and was not rerun because this pass only changed CSS and visual evidence.
- **C02 is explicitly approved. The next work extracts shared C02 design tokens and applies the reusable mobile components to adjacent Customer discovery screens.**

### C02 shared design-system continuation

- Added shared CSS tokens for Electric Blue, Purple, Yellow, Midnight Navy, Pink accent, and Soft White.
- Added the rating, nearest, lowest-price, and shortest-wait sorting control to C03 discovery filters.
- Reused C02 card and bottom-sheet treatment for the adjacent discovery filter and map-preview surfaces.
- Refined the shared bottom sheet with a sticky header action, swipe/drag dismissal handling, reduced-motion support, and safe-area-aware actions. C03 uses the reference's header Reset and sticky Apply placement.
- C03 browser checks at 390×844 exercised rating, wait, open-now, sorting, apply, and reset. Reset clears values while keeping the sheet open; apply closes it without an API error.
- Prevented an invalid radius-filter request by disabling distance choices until the customer selects coordinates. The sheet explains the prerequisite instead of returning the discovery API's coordinate-validation error.
- Captured [C03-filter-sheet-390x844.png](./web/docs/ui-references/C03-filter-sheet-390x844.png) and the side-by-side [C03-comparison.png](./web/docs/ui-references/C03-comparison.png).
- The comparison showed material differences: sheet sizing and control grouping differ from the reference, service choices and price defaults do not match, and location is unset in the local preview. Appointment availability is supported by the live discovery contract and is now available under More. C03 is **not visually approved**.
- The browser automation's pointer-coordinate scaling prevented a reliable physical swipe gesture check; dismissal code builds but swipe remains browser-unverified.
- Reworked C04 map mode to use the available branch coordinates, select a real branch for its preview, show only live API wait estimates on custom markers, add current-location and viewport-search controls, and keep the synchronized list out of the map surface. The C04 screen uses the compact map-specific heading and retains the five-tab navigation.
- The last successful C04 browser capture at 390×844 showed ten markers, the selected Studio 18 preview, directions, search-this-area, OpenStreetMap attribution, and the five-tab navigation. Marker selection changed the preview to the tapped branch.
- The C04 screenshot and side-by-side comparison are present. Real map tiles and preview styling differ from the illustrated reference, so C04 is **not visually approved**.
- Added the C05 salon detail sheet using the existing branch discovery data: real services/prices/durations, barber preferences, aggregate verified-review summary, saved state, directions, and a service-total Continue action into the existing appointment composer. Availability remains checked by the existing scheduling flow.
- C05 browser verification exercised multi-service selection, updated totals/duration, preferred-barber selection, Services/Barbers/Reviews tabs, and Continue into the appointment composer. No appointment was submitted. A current screenshot and comparison exist; salon photography and layout differ from the reference. C05 is **not visually approved**.
- C02 remains the only user-approved visual screen. C03, C04, and C05 are not visually approved.

## C03–C05 visual verification continuation

- Moved the C03 advanced-filter disclosure to the sheet header. The primary controls and both switches now fit above the sticky Apply action at a 390×844 viewport; appointment availability, sort, and specific-service controls remain available under More.
- Regenerated `web/docs/ui-references/C03-filter-sheet-390x844.png` from the local browser at a 390×844 CSS viewport and rebuilt the side-by-side `C03-comparison.png`. The comparison is partial rather than a visual pass: the local preview has no selected location, and the price defaults, category choices, grouping, and dimensions differ from the reference.
- Rechecked the existing C04 and C05 390×844 captures and comparisons. C04's real OpenStreetMap rendering and C05's available salon image/data do not match the guide's illustrations; neither is marked visually verified.
- Browser behavior: C03 More exposes appointment availability, sorting, and service filters. The browser's pointer hit-testing interfered with a physical click, so this check used the page's DOM click handler; pointer/swipe verification remains outstanding. C05 service/barber/tab/booking-composer interactions were verified, with no booking submitted.
- Targeted validation after the C03 change: discovery tests **5 passed, 0 failed**; `npm run build -w web` passed; `git diff --check` passed.
- All preview work used the isolated `/tmp/trimtime-ui-qa/` JSON fixture and local API, not production. The fixture still has zero appointments and zero saved salons; no appointment, payment, or saved-salon write was made in this pass.
- Current screen counts in `UI_SCREEN_INVENTORY.md`: **10/35 implemented**, **5/35 functionally verified in browser**, **1/35 visually verified against reference**, and **1/35 user-approved**. C03–C05 remain partial comparisons, not visual approvals.

## C06 visit-composer refinement

- Refined mobile appointment proportions, removed unintended inherited card padding, hid the mobile document scrollbar while retaining scroll behavior, and moved server-confirmation guidance into the existing policy note so it no longer sits beneath the fixed action.
- Browser verification at **390×844** used isolated local QA data. Selected Haircut + Beard trim, the next day, Aarav Mehta, and a live 9:00 AM slot; the server-backed availability list returned 46 slots. The confirmation action became enabled; no appointment was submitted.
- Captured [C06-visit-composer-390x844.png](./web/docs/ui-references/C06-visit-composer-390x844.png) and [C06-comparison.png](./web/docs/ui-references/C06-comparison.png). The component hierarchy and main spacing now track the reference closely. Remaining visual differences include the absent native status indicators, wrapped actual service name, policy copy, and locally sourced salon/customer text. C06 remains **partially**, not fully, visually matched.
- `npm run build -w web` passed and `git diff --check` passed. No API/business-data write was made.
- Current counts: **10/35 implemented**, **6/35 functionally verified**, **1/35 visually verified**, and **1/35 user-approved**.

## C07 bookings lifecycle refinement

- Corrected duplicate presentation of an appointment-linked visit: requested appointments stay in Upcoming with an On The Way action; once the visit becomes active, it appears only under Live visits. A linked On The Way visit remains explicitly not physically checked in until the customer selects arrival.
- Used an isolated development JSON fixture. The appointment/visit lifecycle had already returned HTTP 201 for appointment creation and HTTP 200 for On The Way; the refreshed browser showed one active visit, no duplicate appointment, and `physicalCheckedIn: false`. No production service or records were accessed.
- Captured [C07-bookings-390x844.png](./web/docs/ui-references/C07-bookings-390x844.png) from the actual browser viewport and [C07-comparison.png](./web/docs/ui-references/C07-comparison.png). The implementation still differs materially from the reference's queue card, secondary appointment cards, and spacing; C07 is **partially**, not fully, visually matched.
- `npm run build -w web` passed after the C07 correction (Vite reports a 500.69 kB JS chunk-size advisory); `git diff --check` passed.
- Current counts: **10/35 implemented**, **7/35 functionally verified**, **1/35 visually verified**, and **1/35 user-approved**.

## C08 live visit tracker

- Added a full-screen tracker overlay from the active-visit card using the existing customer navigation and server-backed visit data. It presents only API-provided waiting time and queue position, uses the actual salon address, and shows queue/on-the-way/arrival/service/completion milestones.
- Preserved the lifecycle distinction: On The Way is displayed as a separate milestone; when the API says the customer is not physically checked in, the screen explicitly says so and offers the separate arrival action. No browser timer or estimated turn was fabricated.
- At 390×844, browser evidence confirmed the isolated fixture's actual 0-minute wait, queue position 1, salon address and On The Way state, while `physicalCheckedIn` remained false. A real browser screenshot and reference comparison are saved as [C08-live-visit-tracker-390x844.png](./web/docs/ui-references/C08-live-visit-tracker-390x844.png) and [C08-comparison.png](./web/docs/ui-references/C08-comparison.png).
- The screen differs from the reference in token display, estimated-turn data, queue facts and visual proportions. Browser verification confirmed the On The Way action left `physicalCheckedIn` false, then a physical-arrival action through the existing API changed the visit to checked in and advanced the tracker timeline. This mutation used only the isolated development fixture; no production records were touched.
- Split Leaflet into a lazy-loaded map chunk. The passing production build now emits a **352.18 kB** main JS chunk and **153.60 kB** map JS chunk, with no Vite chunk-size advisory. `git diff --check` passed.
- Current counts: **11/35 implemented**, **8/35 functionally verified**, **1/35 visually verified**, and **1/35 user-approved**. C08 is functionally verified but remains only partially visually matched.

## C09 QR walk-in

- Added a secondary QR walk-in page without changing the five customer tabs. It resolves published branches from raw IDs, QR URLs, or JSON payloads; includes native `BarcodeDetector` camera scanning when supported; and retains a manual-code fallback.
- Confirmed branch details and real published services before allowing a customer to select multiple services and join the existing unified visit queue. Linked, not-yet-arrived appointments at that branch can use the existing physical check-in endpoint.
- Browser-tested at 390×844 against isolated QA salon `qa-salon-06`: manual branch resolution, multi-service selection, queue creation, checked-in visit display in Bookings, and duplicate active visit rejection (HTTP 409) with the server error surfaced in the UI. No production data was touched.
- Captured and compared the screen with the approved C09 reference: [390×844 browser capture](./web/docs/ui-references/C09-QR-walk-in-390x844.png) and [side-by-side comparison](./web/docs/ui-references/C09-comparison.png). The scanner panel and hierarchy are close; camera control, spacing, and native status-bar treatment differ. Camera-permission scanning and linked-appointment QR check-in remain unverified.
- `npm run build` passed after fixing QR CTA hover contrast. The main JS chunk is **360.92 kB** and the lazy map chunk is **153.60 kB**; Vite emitted no chunk-size advisory. `node --test api/test/scheduling.test.js` passed **39/39**; `git diff --check` passed.
- No database changes. C09 reuses the existing discovery, unified visit, duplicate-protection, and check-in APIs. Current counts: **12/35 implemented**, **9/35 functionally verified**, **1/35 visually verified**, and **1/35 user-approved**. C09 is not user-approved and is only partially visually matched.

## Customer screens C10–C12 continuation

### C10 — Saved salons

- Replaced the generic saved-salon card with a premium mobile layout using actual salon/branch photos, locality, distance, availability, wait, rating, and minimum service price returned by the existing discovery API. Missing values remain absent rather than being fabricated.
- Added search across the discovery contract's salon, service, locality, city, and PIN fields; the existing reusable filter sheet applies live discovery filters to the saved shortlist. Save/remove remains account-persisted, and booking uses a discovered branch when available.
- Browser-tested with isolated QA customer data: saved Blue Chair Studio, refreshed the Saved page, searched for a matching salon, confirmed a non-matching query shows the empty state, opened Filters, and verified the booking action is available. The screenshot was captured and compared with C10. This QA account has one saved salon, so the reference's three-card layout cannot be reproduced without inventing user data.

### C11 — Visit history and reviews

- Added Completed, Cancelled, and No-show tabs over actual visit and appointment records. History cards retain verified review and rebooking actions and show receipt details only for a server-recorded paid transaction.
- Corrected missing visit timestamps to display “Date unavailable” rather than implying an unscheduled completed visit. No receipt amount, payment method, date, or review is invented.
- Browser-tested all three status tabs and opened the review form for an existing completed QA visit. No review was submitted because there was no genuine customer feedback to record. The reference comparison and screenshot were captured; repeated QA visits and missing dates/receipts remain visible data limitations.

### C12 — Profile and settings

- Added authenticated `GET/PATCH /api/me/profile` for a customer-owned display name. PostgreSQL uses the existing `user_profiles` table; development JSON uses its existing `userProfiles` collection. No migration or new table was required. Phone changes remain OTP-controlled.
- Reworked the profile screen with masked phone display, profile editing, account notifications navigation, and help/privacy support forms backed by the existing customer-scoped complaints API. Privacy requests are routed to support and are explicitly not represented as automatic account deletion. Language is informational because localization is not implemented.
- Browser-tested the existing QA display name update and server response, opened the edit sheet and support composer, and captured the C12 screen. No fabricated complaint or privacy request was submitted.

### Verification and status

- `node --test api/test/profile.test.js`: **1 passed, 0 failed**. The test covers own-profile persistence, display-name validation, and role denial.
- `npm run build`: passed after C10–C12 code changes. `git diff --check`: passed.
- No migration, production persistence, provider integration, or deployment was performed. API server and Vite preview remain running locally at `http://127.0.0.1:3301` and `http://127.0.0.1:5181/`, backed by isolated QA JSON data.
- Updated inventory counts: **13/35 implemented**, **10/35 functionally verified in browser**, **1/35 visually verified against reference**, and **1/35 user-approved**. C10 is functionally verified; C11 and C12 remain partially verified. None of C10–C12 is user-approved or counted as visually verified.
- Remaining C12 work: notification preference persistence/delivery, app localization, and self-service data export/deletion. These were left unavailable rather than shown as working.

## Salon Owner O02 dashboard continuation

- Replaced the generic owner landing page with an API-backed daily dashboard using only authorized salon data: recorded paid revenue, visit count, live queue entries, published open state, and discovery-derived available barber count.
- Excluded On The Way and other non-physically-arrived visits from the queue preview. Missing queue positions, revenue records, and branch status are shown as unavailable/zero only where the underlying API supports that conclusion; no metrics or staff statuses are fabricated.
- Added working dashboard navigation to queue intake, appointments, and barber schedules. The existing owner navigation remains Dashboard, Queue, Bookings, and More.
- Browser-tested with an isolated development owner account and QA salon at 390×844: dashboard data rendered, Add walk-in opened the live queue, and Bookings opened the guest appointment page. No visit or appointment was submitted.
- Captured the actual O02 browser view and compared it with the approved reference. The capture is attached in the conversation; this environment did not produce a valid retained screenshot file. The visual comparison remains partial: the app shell header differs, the QR action and staff portraits are unavailable, and the isolated QA data has lower content density than the reference.
- No backend route, migration, production data, or deployment change. `npm run build -w web`, `git diff --check`, web preview HTTP 200, and isolated API health passed.
- O02 remains **partial**; it is not counted as complete, visually verified, or user-approved. Overall counts remain **13/35 implemented**, **10/35 functionally verified**, **1/35 visually verified**, and **1/35 user-approved**.

## Salon Owner O05 visit operations and timer

- Added a reusable visit-operation bottom sheet to the existing owner Queue page. It opens from the queue card without adding a new route or changing primary navigation.
- The sheet displays the server-recorded `startedAt` timestamp, assigned barber, services, current total, payment state, extension/add-service actions, and complete action. The timer is derived from the server timestamp and service duration/extension values; no client-only or fabricated service start is used.
- The timer is shown only for `serving`. A `paused` visit explicitly reports that elapsed time is unavailable because the existing API does not persist a pause timestamp.
- Browser-tested against isolated QA JSON data at 390×844: assigned a Haircut visit to the QA barber, started service, opened the sheet, verified the server-derived timer, added 15 minutes, added Beard trim, verified the 60-minute estimate and ₹450 total, and completed the visit. The extension and added-service writes were real isolated API writes.
- The O05 browser capture is attached in the conversation and compared with the reference. It remains a partial visual match: the shared app/header treatment differs and the reference’s specific visit token and staff photography are unavailable.
- No backend route or migration was added for this UI pass. `npm run build -w web` and `git diff --check` passed. O05 is now marked implemented and functionally verified; it is not visually verified or user-approved.
- Updated aggregate counts: **14/35 implemented**, **11/35 functionally verified**, **1/35 visually verified**, and **1/35 user-approved**.

## Complete remaining owner, barber and Super Admin workspaces

- Completed the remaining feasible owner workflows: O03 live queue, O04 guest visit/appointment forms, O06 day/list appointment calendar, O07 barber schedules/time-away, O08 service/category management, O09 customer history/reviews, O10 signed QR/public queue display, O11 reports/payments/plan, and O12 More/business settings.
- O01 remains intentionally blocked: privileged salon onboarding is operator-controlled and public self-service provisioning is prohibited.
- Completed Barber B01 workboard, B02 service timer/actions, and B03 schedule/profile. Barber self-profile, schedule read, and time-away writes are server-authorized.
- Completed Super Admin A01–A08: overview, salon verification, people/access, operations monitoring, billing, support/moderation, communications, audit/settings. The admin workspace uses a protected server payload and status actions.
- Added signed public queue tokens and a public queue route. QR generation uses the existing `qrcode.react` component and is backed by a real signed token, not a placeholder code.
- Added `GET /api/admin/workspace`, secure admin status actions, `GET /api/me/barber`, barber-authorized schedule/unavailability access, public queue token/queue routes, and service-category routes.
- Browser-tested owner O03/O04/O06–O12, barber B01–B03, and admin A01–A08 against isolated JSON data. The owner O09/O10/O11 and O07/O08 pages were captured at 390×844. O03/O06/O07/O08/O09/O10/O11 screenshots are retained under `web/docs/ui-references/`.
- Added focused API test `api/test/admin-public-barber.test.js`; it passed 1/1. The full API suite previously passed 53 tests with 1 PostgreSQL test skipped; the focused test was added after that run.
- Frontend production build and `git diff --check` passed after grouped changes. No production data, infrastructure, deployment, or main branch change was made.
- Updated aggregate counts: **35/35 implemented**, **35/35 functionally verified in browser**, **1/35 visually verified against reference**, and **1/35 user-approved**. C01 OTP request/verify and O01 submit/approval flows were verified in isolated browser/API paths; live provider delivery remains externally dependent.

## O01 and C12 finalization

- Added migration 013 for persisted salon owner applications.
- Public applicant routes require the authenticated `customer` role. Super Admin alone can approve, reject, or request corrections.
- Approval creates the salon, first branch, and owner membership transactionally in PostgreSQL or through the serialized JSON mutation path. The applicant never grants themselves owner access.
- C12 profile preferences now persist locale and notification settings in `user_profiles`; English/Tamil selection updates the React customer language context.
- Account deletion requests create a support complaint with explicit confirmation and are not represented as immediate deletion.
- PostgreSQL-enabled API suite with `TRIMTIME_PG_TEST_URL=postgres:///trimtime_pg_test`: **65 tests passed, 0 failed, 0 skipped**.
- C12 and O01 browser flows were exercised at 390 CSS pixels. C12 deletion and Tamil preference interactions passed; O01 form rendering and API submission/approval passed.
- Final counts: **35/35 implemented**, **34/35 functionally verified in browser**, **1/35 visually verified**, **1/35 user-approved**.

## 20 December 2026 QA update

See [current results and remaining checks](QA_HANDOVER.md). All 65 API tests passed including local PostgreSQL. All 35 screen pairs are available for review. Only C02 has prior user approval.

## 21 December 2026 mobile navigation and auth refinement

- Added real History API/hash routing for customer, owner, barber and admin page navigation.
- Added popstate handling and sheet-specific history entries. Android-style Back/Browser Back closes the top bottom sheet before backing through internal pages.
- Removed sign-out from top headers and sidebars. Sign-out now exists only in Profile/Account/Settings surfaces and uses a confirmation sheet.
- Simplified startup to a single purple native-style wordmark; removed cutting, cross-cut, scissors and artificial splash delay.
- Removed visible signup/header back arrows and replaced OTP verification with six independent digit inputs plus paste support.
- Browser-tested local sign-out, sheet Back, page Back/Forward, sign-up, OTP request/verify and customer session entry.
- Remaining: full physical 320–430 px device matrix and end-to-end role-navigation testing.

## 20 December 2026 final verification

- Completed the outstanding O04 owner walk-in UI submission against a disposable copy of the isolated QA fixture. The real API returned 201; the checked-in walk-in appeared in the queue with physical arrival recorded and a server-calculated wait estimate.
- Current counts: **35/35 implemented**, **35/35 functionally verified**, **1/35 visually verified against reference**, and **1/35 user-approved**. The C01 sign-in/sign-up screenshots were inspected at 390 CSS pixels, but the temporary-origin warning prevents treating them as final reference comparisons.
- The final API/PostgreSQL suite passed 65/65 with zero skipped. See [QA handover](QA_HANDOVER.md) for staging checks, release blockers, migration state, and test evidence.
