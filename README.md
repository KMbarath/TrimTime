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
- `DATABASE_URL` accepts `sslmode=require` or `sslmode=verify-full`. Outside local development and tests both use full certificate and hostname verification.
- `AUTH_TOKEN_SECRET` with at least 32 bytes of high-entropy secret material
- `CORS_ORIGINS` as a comma-separated allowlist of trusted HTTPS origins
- `OTP_PROVIDER=msg91-widget`, server-only `MSG91_AUTH_KEY`, public Pages build variable `VITE_MSG91_WIDGET_TOKEN` and an independent `AUTH_PROXY_SECRET` shared with the Pages Function. Follow [authentication rollout](AUTH_ROLLOUT.md) for same-origin routing, environment separation and staging email.

OTP verification has five-minute expiry, single-use codes, attempt limits, and request throttling. Real provider delivery, production provisioning of owner/barber/admin accounts, production deployment, and backup/recovery have not been verified. See [SECURITY_AUDIT.md](./SECURITY_AUDIT.md) and [PROGRESS_REPORT.md](./PROGRESS_REPORT.md); do not treat this repository as production-ready based on local tests alone.

See [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md) for controlled migration, account provisioning, provider selection, backup/restore, and beta go/no-go requirements. Production migrations require `TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS=true`; do not set it until the target and change approval are verified.

## Current scope

The web app provides responsive, role-aware customer, owner, staff, barber, and Super Admin workspaces connected to the existing OTP/session and unified scheduling APIs. Customer navigation has five primary tabs (Explore, Bookings, Saved, History, Profile); owner navigation has Dashboard, Queue, Bookings, and More. Saved salons persist per authenticated customer. The customer discovery map and list use published branch coordinates and the public discovery API; owners can manage authorized branch details and weekly opening hours and select/save branch map pins. Branch opening hours constrain discovery and server-calculated appointment slots. Appointment dates expose multi-service selection and transactional booking/rescheduling. Owners can record one cash or directly confirmed UPI payment against a completed visit; this does not initiate, verify, or reconcile a payment-provider transaction. PostgreSQL and JSON development modes remain separate.

Maps use Leaflet and OpenStreetMap tiles by default, with visible attribution. Configure `VITE_MAP_TILE_URL` and `VITE_MAP_ATTRIBUTION` when selecting a different provider. The default tile service is subject to OpenStreetMap's usage policy and is not an unlimited production tile or geocoding service. Directions link to Google Maps; no address geocoder is configured. Current-location access depends on browser permission and HTTPS in deployed environments.

Several requested screens remain unavailable because their APIs are missing or incomplete; the UI labels these gaps rather than fabricating data or behavior. The approved 35-screen UI reference is [TrimTime_Refined_UI_and_Copilot_Prompts.docx](./web/docs/TrimTime_Refined_UI_and_Copilot_Prompts.docx). See [UI_SCREEN_INVENTORY.md](./UI_SCREEN_INVENTORY.md), [API_INTEGRATION_MATRIX.md](./API_INTEGRATION_MATRIX.md), and [UI_TEST_REPORT.md](./UI_TEST_REPORT.md). This is an integrated runnable foundation, not a production deployment of the complete master specification. Browser verification of customer review submission and branch editing, owner schedule workflows, payment-provider processing, turn alerts, and real-time push remain incomplete. Production infrastructure, imported data, backups, and recovery are not verified; consult the migration and security reports before any production use.
