# TrimTime UI implementation

## Scope

Extend the existing React/Vite application in place. Keep the existing OTP/session API and unified scheduling engine as the sources of truth. Do not deploy, migrate production data, or add a client-side scheduling model.

## Implemented in this pass

- Replace the single dense view with role-aware customer, owner, staff, barber, and Super Admin workspaces.
- Apply one responsive design system with keyboard focus states and layouts for narrow phones through desktop widths.
- Complete the supported customer journey: discovery, service/barber preference, appointment request or walk-in, visit status, cancellation, notifications, and account identity.
- Connect owner/staff queue operations, manual walk-ins, barber assignment, check-in, service status, duration extensions, additional services, appointments, service/barber records, and barber unavailability to existing APIs.
- Add authenticated endpoints for a user's authorized salon list and current salon queue policy so owner workspaces do not infer tenant access from public discovery data.
- Keep unavailable functionality visibly unavailable instead of using local estimates, fake records, optimistic success, or placeholder metrics.

## Follow-up needed for the full screen specification

The current API does not expose the data or mutations needed for maps/location, branch discovery and selection, slot availability, booking rescheduling, verified review creation, saved salons, customer profile/settings edits, customer QR scanning, salon schedules/opening hours, reports, payments/subscriptions, owner notifications, moderation, or most administrative management. Those screens remain blocked until an API contract and authorization behavior exist. This is not a request to add a parallel frontend model.

## Verification gates

1. Run the frontend production build.
2. Run the API test suite, including PostgreSQL tests when `TRIMTIME_PG_TEST_URL` is configured to a disposable database.
3. Use a disposable development API dataset for browser checks; do not use production accounts or records.
4. Inspect the core customer and operations views at phone, tablet, and desktop widths.
5. Record exact outcomes and remaining API gaps in `UI_TEST_REPORT.md` and `UI_SCREEN_INVENTORY.md`.

No deployment or production-readiness claim is part of this UI implementation.
