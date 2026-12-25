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

### Isolated local OTP testing

The normal `.env.example` setup uses the existing development-auth flow. It does not enable the isolated fixed-code OTP mode. To use that mode, create a **separate local PostgreSQL database** whose name includes `test`, and start a fresh API process with:

```sh
export NODE_ENV=development
export TRIMTIME_STORAGE=postgres
export DATABASE_URL=postgresql://LOCAL_USER@127.0.0.1:5432/trimtime_test
export TRIMTIME_REAL_OTP=false
export TRIMTIME_TEST_OTP=123456
export TRIMTIME_TEST_SECRET="$(openssl rand -hex 32)"
export CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
unset TRIMTIME_DEV_AUTH OTP_PROVIDER MSG91_AUTH_KEY AUTH_PROXY_SECRET AUTH_TOKEN_SECRET
npm run db:migrate -w api
npm run start -w api
```

Replace `LOCAL_USER` with a local PostgreSQL role that can access this test database. Run the Vite frontend separately against this API. The API binds only to loopback in this mode and rejects forwarded requests; test challenges and sessions use the isolated database and a dedicated derived signing key. The local sign-in screen displays **“TEST MODE — No real OTP will be sent.”** Use synthetic identities only. Do not copy production data into this database or reuse its credentials/secrets in any deployed environment.

To return to real provider delivery, stop the test API and start a separate process against the intended non-test database with `TRIMTIME_REAL_OTP=true`, the existing configured real provider, and its normal credentials. Remove `TRIMTIME_TEST_OTP` and `TRIMTIME_TEST_SECRET`; never switch a test database into customer service or a customer database into test mode. If `TRIMTIME_REAL_OTP` is absent, isolated fixed-code mode is not selected. Provider failure does not fall back to the test code.

### Salon photos and onboarding geocoding

Salon photo uploads require persistent Cloudflare R2 configuration on the API only: `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`. None is currently configured here, so upload/list operations stay unavailable until an authorized owner configures storage. No bucket or paid service has been provisioned. The implementation uses private server-side object access and public API reads only for photos belonging to active salons. Upload defaults are 10 photos per salon and 5 MiB per file; images are re-encoded to WebP and metadata is not retained.

Cloudflare's published R2 pricing currently lists a 10 GB-month Standard free tier, 1 million Class A and 10 million Class B operations per month, and no egress charge. The published Standard rate is $0.015/GB-month before the announced January 1, 2027 rate change to $0.0185/GB-month for new subscriptions. Request costs, image traffic through the API host, retention, access control, and account limits still need an owner-approved deployment review. See [R2 pricing](https://developers.cloudflare.com/r2/pricing/). Do not provision storage without explicit approval.

Onboarding address search/reverse geocoding uses Geoapify only when `VITE_GEOAPIFY_KEY` is configured; without it, manual address entry and map selection remain available. Geoapify currently publishes a free tier of 3,000 credits/day and up to 5 requests/second; geocoding requests generally use one credit. Configure a domain-restricted key, monitor quotas, and keep the required Geoapify/data attribution visible. See [Geoapify pricing](https://www.geoapify.com/pricing/). No key is configured in this repository.

Migration 015 adds photo metadata and a pending-object-cleanup table. Do not roll it back while the application is serving photos. Before a rollback, preserve the photo metadata and inventory/delete or retain the R2 objects deliberately; the SQL down migration removes references and does not delete remote objects. Apply migrations only to an authorized isolated database during testing; hosted Neon is not changed by this work.

### Location discovery and isolated demo salons

Customer current-location discovery requests browser geolocation only after the user selects the location action. It stores the one-time point in client state, reports device accuracy, uses straight-line Haversine distances, and does not continuously track users. Geoapify supplies optional reverse-geocoded address labels; without `VITE_GEOAPIFY_KEY`, address lookup is unavailable but nearby coordinates, manual area/PIN search, and map-pin selection continue to work. Leaflet/OpenStreetMap remains the map provider. Public discovery radius is limited to 50 km; supported UI choices are 1, 3, 5, 10, 20, and 50 km. PostgreSQL uses parameterized Haversine filtering because this schema has numeric coordinates and no PostGIS geography columns/extension.

Migration 017 adds demo markers to salons and synthetic barber users. Demo records are excluded from normal discovery and the API refuses to expose them unless `TRIMTIME_INCLUDE_DEMO_SALONS=true` is set with development/test mode and a loopback PostgreSQL database whose name contains `test`. The seed utility independently enforces the local disposable database guard. Do not copy demo database rows into a customer-serving database. Migration 017 down refuses to remove the markers while any demo records remain.

After setting up the isolated PostgreSQL test database described above, set `GEOAPIFY_API_KEY` (or `VITE_GEOAPIFY_KEY`) for the server-side seed utility. It geocodes the requested areas using Geoapify, validates provider-returned Indian address data and coordinates, rejects duplicate points, and never substitutes guessed coordinates. Seeding performs one request per location with a one-second delay.

```sh
# Apply migrations only after DATABASE_URL points to your local *_test database.
npm run db:migrate -w api

# Seed the 20 requested Chennai / Tamil Nadu areas.
node --env-file=.env api/seed-demo-salons.js --chennai

# Seed a deterministic spread around an explicitly selected point (maximum 50 km).
node --env-file=.env api/seed-demo-salons.js --nearby --latitude=13.0827 --longitude=80.2707 --count=20 --radius-km=10

# Enable the demo-only discovery path for a local test API, then list seeded rows.
export TRIMTIME_INCLUDE_DEMO_SALONS=true
node --env-file=.env api/seed-demo-salons.js --list

# Reset booking/visit data only for explicitly named demo salon UUIDs, then optionally remove those salons.
node --env-file=.env api/seed-demo-salons.js --reset-bookings --ids=SALON_UUID
node --env-file=.env api/seed-demo-salons.js --remove --ids=SALON_UUID
```

The app's location code can be exercised with mocked geolocation through `npm test -w api`. For real device checks, serve the frontend over HTTPS (or localhost), allow location for the site in Android Chrome/iOS Safari, select **Use current location**, and verify the displayed accuracy and that the blue marker and salon distances use that point. To test denial, revoke the site permission and use locality/PIN search or choose a map point. Device GPS behavior, browser screenshots, and real Geoapify responses have not been verified in this environment.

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

Maps use Leaflet and OpenStreetMap tiles by default, with visible attribution. Configure `VITE_MAP_TILE_URL` and `VITE_MAP_ATTRIBUTION` when selecting a different provider. The default tile service is subject to OpenStreetMap's usage policy and is not an unlimited production tile or geocoding service. Directions link to Google Maps. Onboarding geocoding is optional and requires the Geoapify configuration above. Current-location access depends on browser permission and HTTPS in deployed environments.

Several requested screens remain unavailable because their APIs are missing or incomplete; the UI labels these gaps rather than fabricating data or behavior. The approved 35-screen UI reference is [TrimTime_Refined_UI_and_Copilot_Prompts.docx](./web/docs/TrimTime_Refined_UI_and_Copilot_Prompts.docx). See [UI_SCREEN_INVENTORY.md](./UI_SCREEN_INVENTORY.md), [API_INTEGRATION_MATRIX.md](./API_INTEGRATION_MATRIX.md), and [UI_TEST_REPORT.md](./UI_TEST_REPORT.md). This is an integrated runnable foundation, not a production deployment of the complete master specification. Browser verification of customer review submission and branch editing, owner schedule workflows, payment-provider processing, turn alerts, and real-time push remain incomplete. Production infrastructure, imported data, backups, and recovery are not verified; consult the migration and security reports before any production use.
