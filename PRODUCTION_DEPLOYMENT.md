# TrimTime Controlled Beta Deployment

## Status and scope

This is a deployment checklist, not evidence that production is ready. No production database, OTP service, hosting account, credentials, or live JSON snapshot was supplied. The local JSON source is a 227-byte empty database; its dated snapshot and checksum are recorded in the migration plan. Do not treat it as production data.

## Required API configuration

Set these in the deployment platform's secret/configuration manager. Do not commit credentials or put them in browser-exposed `VITE_*` variables.

| Variable | Requirement |
| --- | --- |
| `NODE_ENV` | Must be explicitly `production`. The server and database scripts fail if it is absent. |
| `TRIMTIME_STORAGE` | `postgres`; production JSON persistence is rejected. |
| `DATABASE_URL` | PostgreSQL URL with `sslmode=verify-full`; use the provider's verified CA chain. Never use `sslmode=disable` or `require` for production. |
| `AUTH_TOKEN_SECRET` | At least 32 bytes of cryptographically random secret material. Generate in the secret manager or with `node -e 'console.log(require("node:crypto").randomBytes(48).toString("base64url"))'`. Do not reuse the development key. |
| `CORS_ORIGINS` | Comma-separated exact HTTPS origins, with no path, query, or wildcard. |
| `OTP_DELIVERY_URL` | HTTPS endpoint for the approved OTP delivery relay. |
| `OTP_DELIVERY_TOKEN` | Secret bearer credential for that relay. |
| `TRIMTIME_DEV_AUTH` | Must be unset or `false`. `true` causes production startup to fail. |
| `PORT` | Optional listen port; set to the platform's assigned port. |

Access tokens last 15 minutes, refresh sessions last 30 days and rotate on use, and OTPs expire after five minutes. OTP verification allows five failed attempts; requests are limited to three per phone and ten per IP within 15 minutes. These policies are code constants rather than operator overrides. General API throttling is not implemented.

Use the development profile only through `npm run dev` (the workspace script sets `NODE_ENV=development`). The sample `.env.example` contains local-only settings and must not be copied as a production secret file. Tests run with `NODE_ENV=test`.

## OTP provider decision

No vendor-specific integration or provider credential is present in the repository. Current code exposes a provider interface and a generic HTTPS relay adapter. The previously used Cloudflare Worker relay and Resend staging-email configuration were not independently verified in provider dashboards, and no delivery message was sent. The relay must implement TrimTime's request contract: JSON `{ phone, code, expiresInSeconds }`, Bearer authorization, and an `Idempotency-Key` header. The adapter retries one transient network/5xx response and a rate-limit response only when `Retry-After` is at most one second. Provider response bodies and credentials are not logged. A failure consumes the issued OTP; a user must request another, subject to the normal limits.

Staging email delivery is not evidence of production customer SMS delivery. Confirm the existing relay endpoint, token, Resend sender/domain verification, and the SMS provider/route and regulatory setup through authorized provider dashboards before beta. Do not copy staging email settings into the production SMS path.

Provider candidates reviewed:

- **MSG91** documents a SendOTP endpoint and an OTP product for India ([API documentation](https://docs.msg91.com/otp/sendotp), [India OTP product](https://msg91.com/in/otp)). Confirm DLT/entity/template registration, sender/route requirements, delivery SLA, data handling, idempotency, and outage behavior with the provider before use.
- **Twilio Verify** documents an HTTPS-managed verification API and SMS/voice/WhatsApp and other channels ([Verify API](https://www.twilio.com/docs/verify/api)). It owns code issuance/verification, so it is not a drop-in for TrimTime's locally generated and stored OTPs; a provider-specific verify/check adapter would be needed. Confirm current India country coverage, regulatory prerequisites, sender behavior, and pricing with Twilio before selecting it.

The generic relay adapter is not proof of integration with either vendor. Select one vendor, provide test credentials, implement or configure its documented adapter, and run delivery, verification, rate-limit, expiry, retry, and outage tests before beta.

## Trusted account onboarding

- Public OTP registration creates a `customer` only; request fields cannot select a role. Development role login is unavailable outside development and tests.
- Do not create the first owner or super-admin through public registration. An authorized operator must verify the individual and business out of band, record approval/change-ticket evidence, and provision the account through a restricted administrative procedure.
- For a barber, verify the existing account holder's identity and salon engagement, then assign only the approved salon and branch. The public barber-creation route rejects `userId`; do not bind an arbitrary customer account as a barber. Complete role/membership/barber linkage in one audited, operator-controlled transaction.
- Super-admin assignment requires separate approval and a second-person review. Do not expose direct database role changes or bootstrap credentials to the application or browser.
- Review role, salon membership, branch assignment, and removal procedures periodically. Revoke active sessions when roles or employment change.

The repository does not yet include a self-service owner/barber invitation workflow or an administrative provisioning UI. Operational onboarding must remain restricted and documented until those exist.

## PostgreSQL provisioning and migration

1. Provision a separate production database with TLS, a least-privilege application role, network allowlisting, managed credentials, and provider audit logging.
2. Verify the connection URL's `sslmode=verify-full`; configure the provider CA in the database driver's trusted CA configuration when needed. Do not pass TLS-disabling overrides.
3. Apply numbered migrations using a reviewed deployment job:

   ```sh
   NODE_ENV=production TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS=true \
     DATABASE_URL="$DATABASE_URL" npm run db:migrate -w api
   ```

   The opt-in is an operational gate, not a substitute for review or authorization. The runner records applied migration names and runs each migration transactionally. Down migrations are manual SQL files; review them and restore a verified snapshot before any production rollback.
4. Verify schema version, indexes, foreign keys, tenant constraints, TLS, least privilege, and application health against the separate target before routing beta traffic.
5. Do not run tests, import scripts, down migrations, or destructive SQL against a production database.

JSON import requires an explicit `TRIMTIME_ALLOW_DATA_IMPORT=true`. Before any production import, the data owner must approve the exact source snapshot and target. Use an isolated production database, produce the per-collection import/reconciliation report, review every rejection and relationship error, and retain the original JSON and source checksum. Do not treat `ON CONFLICT DO NOTHING` as reconciliation by itself.

## Backup and recovery

- Configure the selected PostgreSQL provider's automated backups and point-in-time recovery, retention, access controls, and alerting. Values must be chosen against business recovery objectives and provider capabilities; none are configured by this repository.
- On a scheduled basis, restore a provider backup to a separate isolated database. Compare per-table counts, foreign-key/orphan checks, appointments, visits, queue entries, barber schedules, memberships, notifications, and audit records; then run application smoke tests against the restore.
- Record backup identifier/time, restore target, checksums/counts, elapsed time, operator, and defects. Keep the original JSON snapshot read-only until reconciliation and an approved cutover.
- For recovery, stop writes, preserve the failed database for investigation, restore to a new target, validate the restored data and application, then switch configuration only after approval. Reconcile writes after the backup point before reopening traffic. Never blindly switch a live PostgreSQL system back to the old JSON file.

Previous local disposable-database backup/restore verification is documented in `DATABASE_MIGRATION_PLAN.md`; it is not production-provider restore evidence. Production backup automation and a production-like restore drill remain outstanding.

## Current acceptance evidence

- Full API/security/config/provider/scheduling/PostgreSQL suite: **65 passed, 0 failed, 0 skipped** with `TRIMTIME_PG_TEST_URL=postgres:///trimtime_pg_test` on 2026-12-20.
- Frontend production build: passed after the final splash/reduced-motion adjustment. The largest initial JS chunk is 465.54 kB (128.45 kB gzip); the map is separately chunked. Vite emitted no chunk-size advisory.
- Read-only migration check confirmed migrations `001`–`013` are applied to the disposable test DB. A fresh disposable database also completed apply plus reverse rollback/reapply for migrations `009`–`013`.
- The Neon project `trimtime-staging` was identified. Its active staging branch was backed up with snapshot `trimtime-staging-pre-009-013-20261221`, migrations `009`–`013` were applied, and migrations `001`–`013` were verified by `schema_migrations`. A separate restored branch contained only migrations `001`–`008`, confirming the snapshot and restore point.
- Local JSON snapshot: source and new snapshot hashes match; all supported arrays in this source contain zero records.
- Read-only GET checks on 2026-12-20 returned HTTP 200 from `https://trimtime.pages.dev/` and `https://trimtime-api-staging.onrender.com/api/health`; the API reported PostgreSQL storage. An earlier 502/`no-deploy` observation is not current, but Render deployment history and cause were not available without dashboard access.
- Production OTP delivery, production migration, live-data reconciliation, provider backups, and production restore have not been tested.

## Go/no-go

Milestone 1 production sign-off is **BLOCKED** pending real provider credentials and delivery tests, production host/database configuration, an approved and validated production data snapshot, production backup automation, and a successful isolated restore/reconciliation drill.
