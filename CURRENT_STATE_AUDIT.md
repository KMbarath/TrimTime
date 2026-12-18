# TrimTime — Current State Audit

Audit date: 2026-12-18

## Repository

- Root npm workspaces: `api`, `web`
- Frontend: React 19/Vite PWA-style application
- Backend: Express 5
- Persistence: JSON remains default; PostgreSQL is available as explicit opt-in
- Scheduling: `api/scheduling.js`
- Tests: Node `node:test` integration suite

## Preserved functionality

- React role-oriented Customer, Owner, Barber, and Admin views.
- Express CRUD routes for salons, services, barbers, visits, appointments, notifications, payments, subscriptions, reviews, and complaints.
- Unified scheduling/visit engine with walk-in, QR, manual, staff, and appointment channels.
- Serialized in-process scheduling mutations and atomic JSON file replacement.
- Skill matching, availability checks, appointment-window protection, On The Way/physical check-in separation, duration extensions, additional services, duplicate active visit prevention, queue estimates, and audit logs.
- Existing JSON records remain in place and are not reset.

## Incomplete or absent

- Real authentication and authorization; current auth/headers are not production-safe.
- Real SMS provider OTP; OTP is only a local development/placeholder flow.
- Real-time transport, production notifications, maps, payment and subscription provider integrations.
- Complete owner/barber/super-admin workflows, localization, and all specified screens.
- Production PostgreSQL provisioning, provider adapters, and deployment configuration.
- Production data migration sign-off and CI/CD.

## API/UI mismatches and risks

- JSON-mode compatibility routes preserve existing behavior. PostgreSQL mode routes use repositories for the implemented core data and scheduling operations.
- Some public/compatibility CRUD routes are not tenant-authorized.
- Scheduling engine routes trust X-role/X-user/X-salon headers; these are spoofable and cannot provide a security boundary.
- JSON persistence is process-local and not safe for distributed/multi-instance production use.
- OTP accepts supplied codes and must not be represented as real SMS authentication.
- A production JSON snapshot has not been supplied; importer verification used disposable fixtures only.

## Data

Current JSON data file: 227 bytes, empty collections.
Pre-migration backup: `api/data/backups/trimtime-pre-migration-20261218T042944Z.json`.

## Phase 1 status and blockers

PostgreSQL is an opt-in route persistence layer with migrations, JSON import/reconciliation, modular repositories, and transactional core scheduling operations. JSON remains the default and is unchanged. Local Phase 1 implementation acceptance passed; production migration/switch-over remains unsigned.

Critical blockers before a safe beta are authenticated tenant/role enforcement, review and restriction of compatibility endpoints, actual production-data reconciliation, and provider-specific backup/restore/deployment verification. See [PROGRESS_REPORT.md](./PROGRESS_REPORT.md) for the bounded remaining work.
