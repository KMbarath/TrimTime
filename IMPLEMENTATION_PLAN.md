# TrimTime Implementation Plan

## Auth, Salon Onboarding, and Photos (current request)

### Audit and preservation

- Keep the working MSG91 widget, server verification, optional token timing claims, CAPTCHA, and session handling intact.
- Preserve the existing in-progress worktree changes; do not reset data, apply hosted migrations, provision storage, commit, push, or deploy.
- Current branch: `trimtime-clean-deploy`, at `3cc1d09`.
- The baseline below is the current modified worktree, not a clean-HEAD comparison: API tests **93 passed, 0 failed, 13 skipped**; web production build passed. PostgreSQL-dependent tests were skipped because no disposable test database was configured.
- No API contract script was found. Existing migration sequence ends at 014; pending migration 015 adds salon photo metadata and cleanup tracking.

### Task list and requirement mapping

| Task | Scope | Requirements |
|---|---|---|
| T001 | Verify current auth behavior and preserve provider compatibility; bind sign-in/sign-up intent to each challenge and prohibit silent account creation during sign-in. | REQ-AUTH-01, REQ-AUTH-02 |
| T002 | Make OTP mode server-controlled and fail closed; isolate test challenges, sessions, database, and local API exposure; preserve rate, expiry, attempt, and replay controls. | REQ-OTP-01, REQ-OTP-02 |
| T003 | Implement the three-step onboarding wizard, explicit location consent, manual fallback, geocoding/map selection, confirmation, and server-side validation. | REQ-ONBOARD-01, REQ-ONBOARD-02 |
| T004 | Add persistent private object storage, validated/compressed photo uploads, owner authorization, cleanup, and customer gallery presentation without breaking legacy image URLs. | REQ-PHOTO-01, REQ-PHOTO-02 |
| T005 | Add focused API/UI regression coverage, run available tests/builds, validate migration forward/rollback only against an isolated local database, and document unverified devices/providers. | REQ-QA-01 |

### Execution and acceptance order

1. Audit pending diffs and existing provider, account, onboarding, location, discovery, and persistence paths.
2. Resolve and test authentication intent and test-mode isolation before changing the UI.
3. Verify onboarding API constraints and first-branch approval behavior, then test wizard navigation and location races/fallbacks.
4. Verify storage configuration and photo API ownership, content validation, ordering, replacement, cleanup, and public visibility; never provision a paid service.
5. Run focused tests, the complete available API suite, the frontend build, and any isolated PostgreSQL migration tests available. Report skipped coverage and external/device checks as limitations.

### Current implementation status

- In progress in the worktree: authentication intent/test-mode changes, onboarding wizard, photo API/migration, and photo UI.
- Baseline validation completed before further changes. The test OTP real-mode configuration, isolated database tests, PostgreSQL migration/rollback, browser viewport matrix, and physical-device behavior still require targeted verification.

## Phase 0 — Audit

Status: in progress.

Deliverables:

- Repository audit and risk register.
- Required architecture and process documents.
- Pre-migration JSON backup.

## Phase 1 — Database

- Choose PostgreSQL query layer compatible with Node/Express.
- Add migrations and rollback procedures.
- Define relational schema for users, tenant membership, salons/branches, services/barbers, visits/appointments, policies, payments/subscriptions, notifications, audit, OTP, and idempotency.
- Build validated JSON import with duplicate detection and reports.
- Keep JSON fallback and preserve source data until PostgreSQL verification.

## Phase 2 — Authentication

- Replace spoofable headers with signed sessions/tokens.
- Add password hashing and hashed-expiring OTPs.
- Implement role and salon-membership authorization.
- Add rate limits and session revocation.

## Phase 3–5 — Customer, Owner, Barber

- Route existing role screens into connected workflows.
- Build missing discovery, booking, queue, management, and staff interfaces.
- Use backend-authoritative prices, availability, and tenant membership.

## Phase 6 — Scheduling

- Preserve 26 scheduling tests and existing engine.
- Move critical mutations to relational transactions and locking.
- Add cross-process concurrency and conflict tests.

## Phase 7–11 — Maps, realtime, notifications, payments, super admin

- Implement provider adapters and environment-variable contracts.
- Mark live integrations unverified until provider credentials and tests exist.
- Build realtime with tenant-scoped authorized channels.

## Phase 12–14 — UI, testing, deployment

- Complete responsive role surfaces and localization fallback policy.
- Run unit/integration/security/concurrency/E2E suites.
- Add deployment, backup/restore, monitoring, and rollback documentation.

## Acceptance rule

No production-readiness claim is allowed until critical acceptance tests pass against isolated PostgreSQL/test tenants and external integrations are verified or explicitly documented as unavailable.
