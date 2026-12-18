# TrimTime

TrimTime is a mobile-first salon discovery and queue management PWA with a small persistent Node API.

## Run

```sh
npm install
npm run dev
```

- Web app: http://localhost:5173
- API: http://localhost:3001

Set `VITE_API_URL` when running the web app against an API on another URL.

## PostgreSQL mode

The existing JSON storage remains the default. To opt in to PostgreSQL:

1. Set `NODE_ENV=development`, `DATABASE_URL`, and `TRIMTIME_STORAGE=postgres`.
2. Run `NODE_ENV=development npm run db:migrate -w api`.
3. To import, first review and preserve the JSON snapshot, then explicitly set `TRIMTIME_ALLOW_DATA_IMPORT=true`, `JSON_SOURCE`, and `DATABASE_URL` for `npm run db:import -w api`.
4. Start the API only after reviewing the import report and confirming that the target is the intended database.

The importer is additive/idempotent and does not truncate or update existing rows. JSON imports require explicit `TRIMTIME_ALLOW_DATA_IMPORT=true`. PostgreSQL integration tests require `TRIMTIME_PG_TEST_URL` to point to a local disposable database whose name contains `test`; the test refuses remote or other-named databases.

## Authentication and security

Protected API routes require a server-issued bearer access token. The frontend obtains tokens through OTP sign-in and sends the access token on API requests. Refresh tokens are stored in an HttpOnly, SameSite=Strict cookie, rotated when refreshed, and revoked on logout. `X-Role`, `X-User-ID`, and `X-Salon-ID` headers are not used as identity.

For local development, set `TRIMTIME_DEV_AUTH=true` to enable the development-only role login. It is unavailable outside `NODE_ENV=development` or `test`; do not enable it in a deployed environment. JSON persistence is also development/test-only.

The server requires an explicit `NODE_ENV`. The development script sets it locally; deployments must set `NODE_ENV=production`. Outside development and tests, configure:

- `TRIMTIME_STORAGE=postgres` and `DATABASE_URL`
- `DATABASE_URL` must use `sslmode=verify-full` so PostgreSQL validates the server certificate
- `AUTH_TOKEN_SECRET` with at least 32 bytes of high-entropy secret material
- `CORS_ORIGINS` as a comma-separated allowlist of trusted HTTPS origins
- `OTP_DELIVERY_URL` using HTTPS and `OTP_DELIVERY_TOKEN` for a real OTP provider

OTP verification has five-minute expiry, single-use codes, attempt limits, and request throttling. Real provider delivery, production provisioning of owner/barber/admin accounts, production deployment, and backup/recovery have not been verified. See [SECURITY_AUDIT.md](./SECURITY_AUDIT.md) and [PROGRESS_REPORT.md](./PROGRESS_REPORT.md); do not treat this repository as production-ready based on local tests alone.

See [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md) for controlled migration, account provisioning, provider selection, backup/restore, and beta go/no-go requirements. Production migrations require `TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS=true`; do not set it until the target and change approval are verified.

## Current scope

The repository includes role-oriented customer, owner, barber, and admin views; salon/service/barber creation; customer walk-in queue entry; appointment requests; authenticated OTP/session endpoints; reviews, complaints, payments, subscriptions, and notifications API collections; and development-only file-based persistence.

This is an integrated runnable foundation, not a production deployment of the complete master specification. Remaining provider/service work includes payment gateway/webhooks, push/SMS/email notifications, maps/directions, and real-time updates. Production infrastructure, imported data, backups, and recovery are not verified; consult the migration and security reports before any production use.
