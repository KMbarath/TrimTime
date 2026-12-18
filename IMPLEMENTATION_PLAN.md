# TrimTime Implementation Plan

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
