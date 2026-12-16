# TrimTime Feature Inventory and Implementation Plan

Audit date: 2026-12-16. This snapshot was checked against the current source, migration files, running local services, and the isolated PostgreSQL 18/PostGIS development cluster. “Verified” means exercised by the recorded browser/API checks or automated tests; it does not mean production deployment readiness.

## Feature inventory

### Working and verified

- **Backend foundation:** Versioned Express API, validation, structured errors, request IDs, security middleware, health endpoints, PostgreSQL/PostGIS schema, and migration runner.
- **Customer and owner authentication:** OTP registration/login for customer and owner roles, hashed OTP challenges, expiry and attempt limits, rotating refresh sessions, and logout/revocation. Owner sign-in was exercised in the browser.
- **Authentication entry and session UX:** Unauthenticated launches now show sign-in, customer screens are gated, stored sessions are verified with `/me` before app access, session-expiry events return users to sign-in, logout revokes sessions, and OTP resend observes the API cooldown. Customer OTP login and session restoration after a browser reload were exercised.
- **Customer discovery slice:** Search includes postal codes; customers can explicitly request one-time browser geolocation or use city/locality/postal-code search. Owner-entered branch coordinates and real branch hours/contact details are shown when configured. Integration tests verify stored coordinates, postal-code results, actual distance results, radius exclusion, and weekly hours.
- **Salon discovery APIs:** Search, salon details with real weekly branch hours and configured contact numbers, service listings, optional geospatial queries, and owner-uploaded salon image URLs.
- **Appointment booking:** Availability calculation, salon-local preferred time filters, past-slot rejection, customer booking/list/detail/cancel/reschedule, owner booking/list/detail/actions, owner availability exceptions, tenant checks, idempotency, and historical service snapshots. The isolated database suite verifies deterministic 15/30-minute grids and owner-only interval updates.
- **Owner setup:** Create a salon/branch, weekly hours and chairs; configure a 5–60 minute appointment interval; upload a salon photo; add services and barbers with service skills. Barber availability follows branch opening hours. The browser dashboard loaded actual local salon, service, barber, and booking records.
- **Customer booking UI:** API-backed salon/service selection, branch hours, configured phone contact, barber/time selection, salon-local date picker, preferred time ranges, detailed review, confirmation, and booking history actions. Browser verification confirmed the booking in both customer and owner views.
- **Build and API tests:** `npm run build` and the complete test suite (32/32, including isolated PostgreSQL integration tests) passed in the latest verification.
- **Local images:** Upload validation and local static delivery work; cross-port image loading policy was corrected and checked.

### Implemented but not fully verified

- **OTP registration and recovery UX:** Customer and owner sign-up forms and server-side validation exist. Full new-customer profile completion, account recovery, and device/session management screens are not present.
- **PostGIS discovery:** One-time geolocation and manual location search are connected. Browser permission behavior, reverse geocoding, map view, open-now/available-now filters, and location controls beyond discovery remain unimplemented or unverified.
- **Database feature foundations:** The initial schema includes queue, service-session, review, notification, subscription, payment, support, and audit records. A table’s presence is not evidence that its workflows are implemented.
- **Mobile application packaging and secure storage:** The repository currently builds a browser React/Vite application; no Capacitor runtime or native secure-storage package was found. Native behavior has not been verified.

### Partially implemented

- **Authentication and authorization:** Customer and owner entry is gated and server-verified. Refresh tokens currently use browser `sessionStorage`, not native secure storage. Employee invitation/login and administrator provisioning/login are absent.
- **Customer application:** Real salon discovery, one-time location search, and appointment flows exist. Profile functionality is limited; queue, reviews, offers, and rewards are not connected.
- **Salon owner application:** Owner can create salon/service/barber records, update branch appointment interval, and act on bookings. Editing salon hours, service editing/archive, employee invitations, chair controls, holidays, analytics, and queue operations are absent.
- **Notifications:** Booking events/reminders are persisted. No delivery worker, push/SMS/email integration, preference UI, or delivery confirmation is configured.
- **Production database:** Migrations 001–005 are verified on isolated local databases only. No deployment database has been migrated.

### Not implemented

- Live queue APIs and policy engine, walk-ins, ETA recalculation, acknowledgment/no-show handling, service timers, and auditable queue overrides.
- Authenticated WebSocket/realtime rooms and reconnect/recovery behavior.
- Barber/employee application and invitation acceptance.
- Super Admin application, verification workflows, user/support administration, and platform settings.
- Reviews, coupon redemption, loyalty/rewards, referrals, and owner replies.
- Subscription lifecycle UI/APIs, payment provider integration, webhook verification, invoices, and refunds.
- Owner analytics, CSV export, comprehensive notification management, and production monitoring/backup automation.

### Blocked by external dependencies

- **Production OTP SMS:** Twilio credentials are not configured. Console delivery and the fixed OTP are development-only.
- **Push and email delivery:** Provider credentials and delivery workers are not configured.
- **Payments:** Razorpay credentials/webhook endpoint and provider verification are not configured.
- **Production rollout:** A provisioned PostGIS target, migration credentials, object storage, provider secrets, and deployment environment are not supplied.

## Dependency-aware implementation plan

| Phase | Scope | Depends on | Status / exit criteria |
|---|---|---|---|
| 1. Foundation audit | Inventory routes, schema, UI, runtime, and integrations without altering existing data. | — | **Complete.** Findings recorded above; existing booking slice retained. |
| 2. Authentication and entry | Gate customer screens, restore and expire sessions safely, complete OTP resend UX, and test role enforcement. | Phase 1 | **Core customer/owner entry complete.** Browser login, logout gating, resend cooldown, and reload restoration checked; native secure storage and employee/admin identities remain. |
| 3. Customer discovery and profile | Real location permission/manual location, filters, salon details, profile completion and settings. | Phase 2 | **Partially implemented.** One-time geolocation, manual city/locality/postal-code search, and PostGIS radius discovery are connected and integration-tested; maps, richer filters, and profile completion remain. |
| 4. Owner operations and staff | Salon/branch/service editing, employee invitations, schedules, breaks, chairs, holidays, and booking operations. | Phase 2; booking APIs | Pending. |
| 5. Queue engine | Atomic queue insertion, multi-barber/chair scheduling, ETA calculation, acknowledgment, skips, walk-ins, and audit trail. | Phases 2 and 4; booking/availability | Pending. |
| 6. Service lifecycle and realtime | Start/pause/resume/complete sessions, authenticated events, reconnection, and restart recovery. | Phase 5 | Pending. |
| 7. Notification delivery | Provider adapters, worker/retries, deduplication, user preferences, and delivery status. | Phases 5–6; provider credentials for live delivery | Pending. |
| 8. Retention and reviews | Verified reviews, coupons, rewards, referrals, and backend eligibility/financial checks. | Phase 2; completed bookings | Pending. |
| 9. Billing and subscriptions | Plans, subscriptions, provider abstraction, verified webhooks, invoices, and lifecycle enforcement. | Phase 4; payment credentials for live transactions | Pending. |
| 10. Administration and support | Admin provisioning/RBAC, verification, user/ticket workflows, platform settings, and audit review. | Phases 2 and 4; audit model | Pending. |
| 11. Production verification | Security, tenant isolation, concurrency, recovery, load, deployment, backup, monitoring, and external-provider acceptance. | Phases 3–10 | Pending; production readiness must not be claimed before acceptance checks pass. |

### Dependency notes

- Queue scheduling depends on authoritative booking/availability and usable employee/chair schedules.
- Service timers depend on persisted queue assignments; customer/owner realtime views depend on service and queue events.
- Notification templates may be developed earlier, but reliable turn alerts depend on queue events and a running delivery worker.
- Billing and admin work can proceed after role/tenant security is stable; production payment activation remains blocked on provider credentials.
- Final production acceptance depends on all critical role, tenant, concurrency, recovery, and external-provider checks.

## Current implementation focus

Booking and availability are implemented and integration-tested. Do not start the live queue engine until booking and availability acceptance is complete. Continue with the remaining discovery/profile requirements and owner operations; nearby results require real branch coordinates, so existing salons without coordinates remain searchable by name/city/postal code but are not assigned fabricated locations.

## Local verification baseline

- Web: `http://localhost:4173/`
- API: `http://localhost:3002/`
- Development OTP: `11111` only when `NODE_ENV=development`.
- Isolated development database: `trimtime_local_dev` on `127.0.0.1:55432`.
- Isolated integration database: `trimtime_booking_test` on `127.0.0.1:55432`.
- Migrations 001–005 are present in both isolated databases. The pre-existing PostgreSQL 17 instance and any deployment database were not modified.
- No lint script is defined in `package.json`.
