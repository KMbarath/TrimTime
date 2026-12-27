# TrimTime — Complete Current State Audit and Beta Readiness

**Audit scope:** read-only review of the current working tree, its tests and project documentation. No application code, user data, hosted database, deployment, provider setting, credential or account was changed. The automated PostgreSQL test suite uses a dedicated local disposable database and intentionally truncates its test tables.

## 1. Project overview

TrimTime is a mobile-first salon discovery, appointment booking and walk-in queue application. Its current source is a React SPA, an Express API, and a PostgreSQL schema with a development-only JSON persistence path.

### Architecture

1. A browser loads the Vite-built React application. Hash-based routes select customer, salon owner/staff, barber or Super Admin workspaces.
2. `web/src/api.js` sets the business API origin to `VITE_API_URL` or `http://localhost:3001`. Auth `POST` requests use that same origin unless `VITE_AUTH_SAME_ORIGIN=true`, in which case they use the current web origin.
3. With same-origin auth enabled, OTP and refresh-cookie traffic can pass through the Cloudflare Pages Function at `functions/api/auth/[action].js`. It validates the web origin, forwards a proxy proof and client IP to the API, and does not proxy ordinary business API traffic. The current build-time value was not read from local `.env*` files, so the active browser API URL cannot be asserted here.
4. The Express 5 API verifies bearer access sessions, resolves current user/role state from the server, applies tenant/branch checks, and routes persistence to PostgreSQL in production or JSON only in development/test.
5. `api/migrate.js` applies numbered SQL migrations in per-migration transactions and records them in `schema_migrations`.
6. External adapters are present for MSG91 OTP, Razorpay payments/Route, Geoapify maps/geocoding, and Cloudflare R2 photos. Their existence in source is not proof of working hosted credentials or live provider behavior.

### Git and workspace state

- Branch: `trimtime-clean-deploy`
- HEAD: `969f98e7a9dc213ffb47546a0c3005c938c90380` — `Keep discovery compatible with pre-017 databases`
- The audited working tree was already dirty: 21 modified tracked files and 17 untracked entries. The working tree, not only HEAD, was audited. The untracked local JSON data and local `.env*` contents were not read.
- This audit adds only this report; it does not alter those existing changes.

### Project structure

- `api/`: Express API, auth, config, scheduling, payment and photo adapters.
- `api/repositories/`: PostgreSQL repositories and appointment availability.
- `api/migrations/`: migrations 001–020 and available manual down scripts.
- `api/test/`: Node built-in test suite.
- `web/src/`: React SPA, API client, workspaces, maps, OTP widget, styles and localization.
- `functions/api/auth/`: Cloudflare Pages same-origin auth proxy.
- Root docs include `README.md`, `QA_HANDOVER.md`, `UI_SCREEN_INVENTORY.md`, `UI_TEST_REPORT.md`, and migration/security/deployment handovers.

### Local startup and validation

```sh
npm install
npm run dev
```

By default the web app is at `http://localhost:5173` and API at `http://localhost:3001`. PostgreSQL development mode requires `TRIMTIME_STORAGE=postgres`, `DATABASE_URL`, and `npm run db:migrate -w api`. The current local API test command is:

```sh
TRIMTIME_PG_TEST_URL=postgresql://localhost/trimtime_recurring_test_20260313_copilot npm run test -w api
```

Use only a loopback disposable database whose name contains `test`; the PostgreSQL test file truncates its named tables. Production rejects JSON/test auth and requires PostgreSQL. The frontend build is `npm run build -w web`.

### Local and hosted URLs

- Local URLs above are from the repository README; no local browser session was started for this audit.
- The latest checked-in QA handover reports `https://trimtime.pages.dev/` and `https://trimtime-api-staging.onrender.com/api/health`. These are **historical documentation**, not freshly contacted or independently verified in this audit.
- The configured production/staging Neon endpoint and current hosted migration ledger were not queried.

## 2. Technology stack and external services

| Service / technology | Purpose and source integration | Mode/configuration | Verification and limitations |
|---|---|---|---|
| React 19, Vite, MapLibre GL | SPA, workspaces and map rendering (`web/`) | `VITE_API_URL`; map bundle lazily loaded | Current production build succeeds. MapLibre chunk is unusually large; see §13–14. |
| Express 5, Node.js | API, role/tenant authorization and provider adapters (`api/server.js`) | `NODE_ENV`, `PORT`, storage config | API tests run locally. No current hosted API smoke test was made. |
| PostgreSQL / Neon | Production relational storage; migrations 001–020 | `TRIMTIME_STORAGE=postgres`, `DATABASE_URL` | Local disposable DB had migrations 001–020. Hosted state is not independently verified. |
| Cloudflare Pages | Historical documented static web host | Pages build output `web/dist`; no repository deployment manifest found | QA handover has a dated HTTP 200 observation. No fresh request or deploy. |
| Cloudflare Pages Functions | Same-origin auth proxy; forwards selected auth POSTs | `AUTH_WEB_ORIGIN`, `AUTH_API_ORIGIN`, `AUTH_PROXY_SECRET` | Proxy behavior is covered by tests. Cloudflare account/deployment settings were not checked. |
| Cloudflare R2 | Private salon photo object storage through S3-compatible API (`api/photos.js`) | `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`; optional `SALON_PHOTO_LIMIT`, `SALON_PHOTO_BYTES` | README says no R2 configuration/bucket is provisioned. No real upload was tested. |
| Render | Historical documented Express API host | `PORT`, production API env | Last QA doc records `trimtime-api-staging.onrender.com`; no current Render dashboard/log/deploy inspection. No Render manifest found. |
| MSG91 | Widget and Flow OTP integrations (`api/widget.js`, `api/otp-providers.js`) | `OTP_PROVIDER`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` for Flow, public `VITE_MSG91_WIDGET_TOKEN`, Pages proxy secret | Provider requests are mocked in tests. No real SMS/email OTP was sent; account/API entitlement and credentials are unverified. |
| Staging email relay | Generic HTTPS OTP relay contract; previously documented relay hostname | `OTP_PROVIDER=staging-email`, `OTP_DELIVERY_URL`, `OTP_DELIVERY_TOKEN`, `STAGING_OTP_TEST_PHONE` | No current Worker/provider configuration or delivery was checked. The repo contains no Resend SDK or deployment manifest; Resend references in older handover material are not current proof. |
| Razorpay | Test-only checkout, payment verification, refunds, Route transfer and optional subscriptions (`api/payments.js`) | `PAYMENT_MODE=test`, `PAYMENTS_ENABLED`, `CUSTOMER_ONLINE_PAYMENTS_ENABLED`, `OWNER_SUBSCRIPTIONS_ENABLED`, `RAZORPAY_SUBSCRIPTIONS_ENABLED`, `RAZORPAY_ROUTE_ENABLED`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Feature flags default off; live key IDs are rejected. Tests use controlled provider fixtures. No Razorpay API/account call, checkout, refund, transfer, settlement or webhook was performed. Account Route/Subscriptions enablement is unknown. Previously exposed credentials still require rotation before provider testing. |
| Geoapify | Browser reverse/forward geocoding, map style and optional routing (`web/src/components/location.js`, `MapView.jsx`) | Public build variable `VITE_GEOAPIFY_API_KEY` or `VITE_GEOAPIFY_KEY`; seed utility also accepts `GEOAPIFY_API_KEY` | Key values/restrictions were not inspected. A frontend key is necessarily public in the bundle and must be restricted in the provider dashboard. Requests are mocked in tests; no live response/quota check. |
| MapLibre demo tiles | Fallback style when Geoapify style fails or no key is configured (`MapView.jsx`) | Hard-coded `https://demotiles.maplibre.org/style.json` fallback | Fallback is not a verified production tile service or availability commitment. README still describes Leaflet/OpenStreetMap as the active default; that conflicts with the active `MapView.jsx` source. |
| Google Maps | Directions link from salon detail/list | No API key for the directions URL | Link construction is present; no external navigation was tested in this audit. |
| OpenStreetMap | Mentioned by README and an extra `MapView 2.jsx` implementation | OSM tile URL/attribution in the separate file | The active map component imports MapLibre, not that Leaflet file. README/map-source mismatch should be resolved. |
| Notifications | In-app notification records and read state in PostgreSQL | No delivery provider variable or sender in current source | API explicitly returns `deliveryConfigured: false`; no push, SMS or email notification sending is implemented. |
| Pexels / seeded image URLs | Sample/demo salon photography and test fixture URLs | Static image URLs | Not an application image-storage integration; demo URLs may fail or change. |

### Environment variable inventory

Names found in source and/or current docs (values intentionally omitted): `NODE_ENV`, `PORT`, `TRIMTIME_STORAGE`, `DATABASE_URL`, `TRIMTIME_PG_TEST_URL`, `TRIMTIME_DEV_AUTH`, `TRIMTIME_REAL_OTP`, `TRIMTIME_TEST_OTP`, `TRIMTIME_TEST_SECRET`, `TRIMTIME_ALLOW_DATA_IMPORT`, `JSON_SOURCE`, `TRIMTIME_INCLUDE_DEMO_SALONS`, `AUTH_TOKEN_SECRET`, `AUTH_PROXY_SECRET`, `AUTH_API_ORIGIN`, `AUTH_WEB_ORIGIN`, `CORS_ORIGINS`, `OTP_PROVIDER`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `VITE_MSG91_WIDGET_TOKEN`, `OTP_DELIVERY_URL`, `OTP_DELIVERY_TOKEN`, `STAGING_OTP_TEST_PHONE`, `VITE_API_URL`, `VITE_AUTH_SAME_ORIGIN`, `VITE_GEOAPIFY_API_KEY`, `VITE_GEOAPIFY_KEY`, `GEOAPIFY_API_KEY`, `PAYMENT_MODE`, `PAYMENTS_ENABLED`, `CUSTOMER_ONLINE_PAYMENTS_ENABLED`, `OWNER_SUBSCRIPTIONS_ENABLED`, `SUBSCRIPTION_ENFORCEMENT_ENABLED`, `RAZORPAY_SUBSCRIPTIONS_ENABLED`, `RAZORPAY_ROUTE_ENABLED`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SALON_PHOTO_LIMIT`, `SALON_PHOTO_BYTES`, `VITE_MAP_TILE_URL`, and `VITE_MAP_ATTRIBUTION`.

`.env.example` does not enumerate every current code setting (notably R2, MSG91 Widget, recurring subscription and some map aliases). Do not use it as a complete production environment manifest.

## 3. Complete feature inventory

Status wording below separates code presence from live-provider and current-browser evidence. “Database” means the source has a PostgreSQL persistence path; it does not assert hosted data was checked.

| Feature | User role | Frontend status | Backend status | Database persistence | Testing status | Remaining issues |
|---|---|---|---|---|---|---|
| Sign-in, sign-up and OTP | Customer; provisioned roles | Implemented | Implemented; explicit sign-in/sign-up intent | Users, OTP challenges, sessions, verified email identities | Automated tests and historical isolated browser checks; no real OTP | MSG91/relay delivery and production config unverified |
| Customer salon discovery/search/filters | Customer | Implemented | Implemented | Salon/branch/service/review records | API/unit tests; historical browser checks | No fresh browser run; public legacy list endpoints expose inactive rows |
| Current location and address search | Customer, owner | Implemented with manual map selection | Geoapify requests run from browser; server stores coordinates | Numeric and optional geography coordinates | Mocked geocoding tests; historical browser permission-denial check | No live provider/permission/quota verification |
| Map, branch markers and directions | Customer, owner | Implemented | Discovery returns branch coordinates/wait; directions link built client-side | Salon/branch locations | API tests and dated browser evidence | Current active map differs from README; demo tile fallback is not production-verified |
| Appointment availability/booking/reschedule | Customer, owner | Implemented | Transactional PostgreSQL path checks services, hours, barber skills/schedules and conflicts | appointments, visits, visit_services, queue_entries | Local PostgreSQL tests include concurrency; historical browser checks | Assignment appointment-protection bug (§9); no current E2E |
| Walk-in and QR branch enrollment | Customer, owner, staff | Implemented; manual code fallback | Unified visit creation, signed branch preview, duplicate-active checks | visits, queue entries, audit logs | PostgreSQL/API tests; historical QR and owner checks | Native camera not fully device-verified |
| Queue policy, check-in, barber assignment and service lifecycle | Owner, staff, barber; customer self-actions | Implemented | Transaction/advisory-lock PostgreSQL service plus separate JSON path | visits, schedules, queue_entries, audit_logs | Scheduling/concurrency tests; historical manual workflow evidence | State transition and appointment-protection defects; break management absent |
| Waiting-time estimates | Customer, owner, barber | Implemented and displayed with freshness labels | Computed on API reads | Derived from visits/services, not separately authoritative | Automated logic/API tests; no real salon load test | Active barber count is not actual service-capable availability/workload |
| Saved salons, profile and visit history | Customer | Implemented | Customer-scoped routes | saved_salons, user_profiles, visits, reviews, payments | Profile/DB tests; historical browser checks | Full localization, export and deletion not implemented |
| Customer reviews and complaints | Customer, owner, Super Admin | Implemented | Verified-visit review checks and moderation APIs | reviews, complaints, support_case_events, audit_logs | API tests; no full current E2E | Support resolution and broad moderation journeys need current browser checks |
| Salon application and approval | Customer/applicant, Super Admin | Implemented staged form and status display | Transactional submit, correction, reject and approve | owner_applications; approval creates salon/branch/membership and role update | PostgreSQL/API tests assert row and audit event; historical browser testing | Previously reported browser-vs-isolated-DB discrepancy not reproduced/resolved in this read-only audit |
| Owner salon/branch/hours/settings | Owner, staff | Implemented | Tenant/branch-scoped routes | salons, salon_branches, salon_working_hours, salon_policies | DB/API tests; historical browser checks | No fresh current browser check |
| Services/categories/barber profiles | Owner, staff | Implemented | CRUD and assignment paths | services, categories, barbers, barber_services | API/DB tests | Owner-created barber profile does not create/login-link an account; inactive/wrong-branch service may be added to a visit |
| Barber account invitation/provisioning | Owner, barber | Missing as self-service invitation | Trusted/out-of-band linking only; public owner API rejects `userId` | barbers.user_id and users/memberships | Development role fixtures only | No production invite/provisioning workflow found |
| Barber workboard/schedule/time away | Barber | Implemented | Self-profile, assigned visit and schedule/unavailability APIs | barbers, barber_schedules, barber_leaves | API tests and historical browser checks | Time-away endpoint writes leave; no regular break creation API |
| Explicit chair/capacity management | Owner | Missing | Missing | No chair/capacity entity found | Not applicable | Barber count is used as a queue-capacity proxy |
| Owner manual cash/UPI recording | Owner | Implemented | Server-authorized recording against completed visits | payments, audit_logs | DB/API and historical browser checks | Direct UPI recording is not provider verification |
| Customer Razorpay checkout/refunds/Route | Customer, owner, Super Admin | Implemented behind flags | Test-only order/verification/refund/reconciliation/transfer paths | payments and payment_* tables | Mocked provider tests only | No genuine provider test; provider idempotency, Route, settlement and refund behavior unverified |
| Optional recurring subscriptions | Owner, Super Admin | Implemented behind flags with explicit consent | Plan, authorization, verify, cancel, webhook and reconcile code | subscriptions, subscription_plans, subscription_transactions | Mocked/local tests only | Provider renewal lifecycle unverified; enforcement flag is not used by runtime gates |
| Notification inbox/announcement drafts | All roles; Super Admin drafts | Records/read state implemented | API writes records; `deliveryConfigured: false` | notifications, notification_preferences, device_tokens | API/DB tests; historical draft UI check | No outbound provider, push, scheduling or turn alert |
| Salon photo upload/gallery | Owner, Super Admin | Implemented | R2 adapter, image conversion and access checks | salon_photos and photo_cleanup; bytes in R2 | Mock/local tests only | No R2 configuration/bucket; upload unavailable in this environment |
| Super Admin operations/billing/support/settings | Super Admin | Implemented dashboard surfaces | Role-guarded moderation, status, audit, plans and reconciliation routes | Administered relational tables | API/DB tests; historical isolated browser checks | No general role-provisioning UI, hosted access check or current E2E |

### Screen/page and API inventory

**Unique page-level destinations:** 35: 10 customer routes (`explore`, `bookings`, `saved`, `history`, `profile`, `book`, `qr`, `notifications`, `reviews`, `onboarding`), 13 owner routes (`owner-home`, `owner-queue`, `owner-appointments`, `owner-more`, `owner-account`, `owner-team`, `owner-time-away`, `owner-policy`, `owner-salons`, `owner-reports`, `owner-schedules`, `owner-customers`, `owner-qr`), 3 barber routes, 8 Super Admin routes, and one sign-in route/component. Staff reuses owner workspace destinations. Modal, wizard-step, sheet and OTP state variations are not counted as separate routes.

The route arrays and role routing are in [web/src/main.jsx](./web/src/main.jsx#L28). The UI reference inventory separately counts 35 named references; that is a design inventory, not 35 additional routes.

The source contains **109 literal method/path pairs** when conditional JSON/PostgreSQL implementations are collapsed. Additional handlers are generated by collection loops (including JSON-only `GET /api/auditLogs` and `GET/POST` notification/subscription/complaint routes); `api/photos.js` adds five more method/path pairs. The Pages auth function proxies selected auth methods rather than adding new business endpoints. The table below includes the loop-generated route patterns; the literal count is not the total number of concrete route expansions.

| API group | Current source-defined paths |
|---|---|
| Health and public discovery | `GET /api/health`, `/api/service-categories`, `/api/discovery`, `/api/availability`, `/api/salons`, `/api/services`, `/api/barbers`; `POST /api/public/branch-preview`; `GET /api/public/queue/:token` |
| Authentication | `GET /api/auth/me`; `POST /api/auth/request-mobile`, `/api/auth/verify-mobile`, `/api/auth/request-otp`, `/api/auth/verify-otp`, `/api/auth/dev-login`, `/api/auth/refresh`, `/api/auth/logout` |
| Account and owner application | `GET /api/me/sessions`, `/api/me/profile`, `/api/me/barber`, `/api/me/onboarding/application`, `/api/me/salons`, `/api/me/salons/:salonId/branches`, `/api/me/salons/:salonId/branches/:branchId/working-hours`, `/api/me/saved-salons`; `DELETE /api/me/sessions/:id`, `/api/me/saved-salons/:salonId`; `PATCH /api/me/profile`, `/api/me/salons/:salonId/location`, `/api/me/salons/:salonId/branches/:branchId`; `POST /api/me/account-deletion-request`, `/api/me/salons/:salonId/public-token`, `/api/me/salons/:salonId/branches`, `/api/onboarding/applications`; `PUT /api/me/salons/:salonId/branches/:branchId/working-hours`, `/api/me/saved-salons/:salonId` |
| Salon/services/team and core records | `POST /api/salons`, `/api/services`, `/api/service-categories`, `/api/barbers`, `/api/appointments`, `/api/engine/appointments`, `/api/visits`, `/api/engine/visits`, `/api/reviews`, `/api/engine/visits/:visitId/payment`; `GET /api/appointments`, `/api/visits`, `/api/reviews`, `/api/payments`; `PATCH /api/services/:id`, `/api/service-categories/:id`, `/api/visits/:id/status`, `/api/appointments/:id/status`, `/api/appointments/:id/reschedule`; `DELETE /api/:collection/:id` (Super Admin only) |
| Scheduling engine | `GET /api/engine/salons/:salonId/policy`, `/api/engine/salons/:salonId/queue`, `/api/engine/barbers/:barberId/schedule`; `PUT /api/engine/salons/:salonId/policy`, `/api/engine/barbers/:barberId/schedule`; `POST /api/engine/visits/:id/assign`, `/api/engine/visits/:id/check-in`, `/api/engine/visits/:id/on-the-way`, `/api/engine/visits/:id/extend`, `/api/engine/visits/:id/services`, `/api/engine/barbers/:barberId/unavailability`; `PATCH /api/engine/visits/:id/status` |
| Customer payments and webhook | `GET /api/payments/config`, `/api/payments/:id`; `POST /api/payments`, `/api/payments/booking-orders`, `/api/payments/:id/verify`, `/api/payments/:id/cancel`, `/api/payments/:id/refund`, `/api/webhooks/razorpay` |
| Owner/platform billing | `GET /api/subscription-plans`, `/api/salons/:salonId/payment-settings`, `/api/salons/:salonId/payments`, `/api/salons/:salonId/subscription`; `PATCH /api/salons/:salonId/payment-settings`; `POST /api/subscriptions/orders`, `/api/subscriptions/recurring`, `/api/subscriptions/:id/verify`, `/api/subscriptions/:id/reconcile`, `/api/subscriptions/:id/cancel` |
| Super Admin | `GET /api/admin/overview`, `/api/admin/workspace`, `/api/admin/onboarding/applications`, `/api/admin/complaints/:id/case`, `/api/admin/subscription-plans`, `/api/admin/payment-settings`, `/api/admin/payments`, `/api/admin/payment-reconciliation`; `PATCH /api/admin/communications/drafts/:id`, `/api/admin/onboarding/applications/:id/status`, `/api/admin/salons/:id/status`, `/api/admin/users/:id/status`, `/api/admin/complaints/:id/status`, `/api/admin/reviews/:id/verified`, `/api/admin/subscription-plans/:id`, `/api/admin/payment-settings`; `POST /api/admin/communications/drafts`, `/api/admin/communications/:id/read`, `/api/admin/complaints/:id/actions`, `/api/admin/reviews/:id/moderation`, `/api/admin/subscription-plans`, `/api/admin/payment-reconciliation/:id/reconcile`, `/api/admin/payment-reconciliation/:id/refund` |
| Notifications/saved data | `GET /api/notifications`, `/api/subscriptions`, `/api/complaints`; `POST /api/notifications`, `/api/subscriptions`, `/api/complaints`; JSON-mode Super Admin `GET /api/auditLogs` |
| Photo routes (`api/photos.js`) | `GET /api/photos/:id`, `GET/POST /api/salons/:salon/photos`, `PATCH/DELETE /api/salons/:salon/photos/:id` |

Conditional branches in `api/server.js` implement some paths separately for JSON and PostgreSQL. A route existing does not mean every handler or UI journey was exercised.

## 4. Authentication and account management

- **Registration/sign-in:** `SignIn.jsx` carries an explicit sign-in vs sign-up intent to `/api/auth/verify-otp`. An unknown phone on sign-in is rejected; account creation only occurs on the explicit sign-up flow after verification. Therefore, an unregistered customer cannot silently create an account through Sign In.
- **Mobile:** MSG91 Widget or Flow integration is selected by `OTP_PROVIDER`. The server reserves a local challenge and verifies the provider token/code. Widget calls use `control.msg91.com`; no live provider call was made.
- **Email:** verified email identity records and identity-conflict checks exist. The available production provider path is still MSG91 Widget; staging email uses a generic HTTPS relay contract. No native email delivery service was verified.
- **CAPTCHA:** no independent TrimTime CAPTCHA implementation was found. Any challenge/anti-abuse inside MSG91 is provider-owned and unverified.
- **OTP controls:** 5-minute local challenge expiry, five verification attempts, 30-second resend cooldown, 3 requests per phone and 10 per IP per 15-minute window, plus a configurable daily budget (default 500). OTP material is hashed; challenge is consumed on success or attempt exhaustion. Relevant constants and checks are in [api/auth.js](./api/auth.js#L8) and [api/auth.js](./api/auth.js#L200).
- **Isolated test OTP:** requires explicit `TRIMTIME_REAL_OTP=false`, `TRIMTIME_TEST_OTP`, a separate strong `TRIMTIME_TEST_SECRET`, `NODE_ENV=development`/test, and a local disposable test database. Production config rejects this mode and development role login. It does not fall back to a test code after real provider failure. `TRIMTIME_DEV_AUTH=true` is a separate development-only role-login mode and must not be used in deployed environments.
- **Role assignment:** sign-up creates customers. Owner membership and owner role are created by Super Admin approval of a persisted application. Barber/staff accounts require trusted provisioning/linkage; the ordinary barber-create endpoint refuses a caller-supplied user ID. `dev-login` is restricted to local development/test.
- **Sessions:** 15-minute signed access tokens are kept in application memory; random opaque refresh tokens are stored hashed in `auth_sessions`, sent as `HttpOnly`, `SameSite=Strict` cookies, rotated on refresh and revoked on logout/session revocation. Authenticated requests verify the session and current account state rather than trusting identity/role headers.
- **Duplicate identities:** unique phone/email constraints plus verified email identity ownership checks prevent ordinary duplicate account linking. Ambiguous identities fail closed.
- **Account deletion:** the UI/API creates a support/deletion request; source does not perform immediate complete account/data erasure.
- **Remaining authentication risks:** provider delivery and account entitlements have not been independently verified; no global public API limiter; account provisioning for owner/barber/admin production users remains an operational procedure. The 30-second OTP cooldown is independent from longer phone/IP/daily quotas.

## 5. Customer application

- **Explore:** searches active branch-backed discovery records and supports location, service, price, rating, open, barber, appointment and wait filters. Results are server-backed; empty states do not fabricate results.
- **Location/maps:** device location is requested after explicit user action. The one-time coordinates drive distance/radius filtering; there is no continuous tracking. Manual map pin and locality/PIN entry are available if geocoding or browser permission fails. Geoapify reverse/forward geocoding requests are browser-side and use the public build key. Directions open a Google Maps URL.
- **Details/services:** branch, services/prices/durations, rating aggregates and available barbers come from discovery. Salon photos are displayed only when available; missing R2 configuration means new uploads are unavailable.
- **Booking:** a verified customer selects branch, one or more services, optional barber and a server-returned slot. The PostgreSQL booking transaction rechecks active services, branch, barber skill/schedule, business hours, existing appointments and active work before inserting an appointment, linked visit, service joins, queue entry and audit event. Cancellation/rescheduling are server-checked. A successful build or an available slot in the UI is not a reservation until the API commits.
- **Walk-ins/QR:** branch code/QR resolution uses public branch preview; joining a visit is authenticated and is constrained to walk-in/QR channels. Manual branch-code entry remains available where camera APIs are unavailable. A duplicate active visit is rejected.
- **Queue/tracker:** customer can mark on-the-way, check in, cancel eligible visits, view server state and history; the bookings view polls while visible. On-the-way is not physical check-in. The current ETA algorithm is approximate, not a true per-barber simulation (§9).
- **Payments/refunds:** manual recorded cash/UPI and optional Razorpay booking flows are different. Manual UPI is not bank/provider-verified. Online checkout is off by default and not provider-tested; refund behavior is detailed in §10.
- **Saved/history/reviews:** saved salons persist per customer. History filters completed/cancelled/no-show records. Reviews are gated by a completed/verified visit and support duplicate prevention/moderation.
- **Notifications/profile:** profile display name/locale and notification preference records exist. No outbound notifications are sent. Full Tamil localization, export and actual deletion are incomplete.
- **Owner application:** customer applies through Business/Location/Review stages; application status and feedback are server-backed. Approval is separate and does not happen at submission.

## 6. Salon owner application

- **Application and approval:** application submission writes `owner_applications` and a submission audit event in one PostgreSQL transaction. Duplicate pending/correction-requested applications are updated rather than duplicated. Super Admin status updates can request corrections, reject or approve. Approval transaction creates the salon and initial branch, membership, audit event and changes the applicant to owner. Existing integration tests assert the pending row/event and approval effects. The earlier user-reported browser-vs-isolated-database discrepancy remains unresolved by this audit because no fresh authenticated browser/API/database comparison was performed.
- **Location/onboarding:** Business, Location and Review steps support address search, reverse geocoding and manual map placement. Server validates/stores coordinates. Geocoding failure must leave manual selection available; live Geoapify permissions/quota/key restrictions were not tested.
- **Branches/hours/settings:** owner/branch-scoped read/write routes exist; branch hours override salon-level hours when configured. Tenant membership and branch scope are checked in the API.
- **Photos:** gallery metadata and object cleanup are modeled, upload bytes are normalized to WebP with dimensions/metadata limits, and R2 access is private. Without configured R2, upload returns unavailable; no success-shaped fake upload is used.
- **Services/categories:** owner/staff can create/update prices, durations, active flags and categories. Future appointments constrain some duration changes. Database and service checks prevent cross-salon service creation through ordinary endpoints.
- **Team/scheduling:** barber profiles, skill links, weekly schedules and time-away/leave APIs exist. There is no ordinary account invitation/login-link workflow; creating a barber profile does not create an account. There is no chair-capacity model. The exposed unavailability endpoint writes a leave record; no ordinary break-creation endpoint was found, though break records are read by availability code.
- **Appointments/queue:** owners/staff can view appointments, add guest walk-ins (phone optional), check in, assign barbers, extend service, add services, pause/resume/complete and mark no-show/cancel. Queue operations use server mutations and audit logs. The queue page polls every 15 seconds while visible.
- **QR/reports/manual payments:** signed public queue token and QR display are available. Basic report totals and recorded payments come from server data; this is not full analytics or live provider settlement reporting.
- **Subscriptions:** plan status/authorization UI is available behind disabled-by-default flags; no provider lifecycle has been verified.

## 7. Barber application

- Barber workspace includes a workboard, service workspace and schedule/profile destination.
- API profile lookup is based on an existing barber record linked to the authenticated user. Barber-visible visits are limited to that barber’s assignment; self schedule/time-away operations are role checked.
- Starting/pausing/completing a service, duration extension and adding services are exposed through server routes. A barber cannot use the owner’s tenant-wide workspace unless separately authorized.
- Account creation/invitation is incomplete: owner API rejects `userId`; non-development account linkage must be performed by a trusted provisioning path outside the self-service UI. No automatic invitation email/SMS workflow exists.
- Break management and customer reassignment are incomplete. An unavailable barber does not trigger automatic redistribution or customer notification.
- Historical QA describes all three barber surfaces opened in isolated browser sessions; this audit did not repeat those sessions or verify current live barber records.

## 8. Super Admin application

- **Applications:** list/review, correction request, rejection and approval; approval creates the owner relationship atomically.
- **Salon/people:** salon status and user suspend/restore operations are role guarded. User listing is masked/safe-field based; no general arbitrary role-promotion endpoint/UI was found.
- **Operations:** server-derived counts, visits, appointments and queue monitoring.
- **Billing:** plan configuration, payment settings, provider payment/transfer/reconciliation inspection, and eligible reconciliation/refund actions.
- **Support/reviews:** complaint case/actions and review verification/moderation.
- **Communications:** notification drafts/audience counts and read state persist, but API says delivery is not configured and sending/scheduling is unavailable.
- **Security/settings:** audit/session views and non-secret runtime settings exist. Audit records are ordinary mutable database rows, not a tamper-evident external log service.
- Automated authorization/API tests exist; no current live Super Admin browser session or production admin account was used in this audit.

## 9. Scheduling and queue engine

### Architecture and verified behavior

Production uses PostgreSQL transactions and `pg_advisory_xact_lock` to serialize queue/appointment mutations. Appointment creation locks the salon queue, rechecks slot availability in the transaction, then writes the appointment and linked visit/queue row. Visit creation locks the salon and customer scope and checks for an active duplicate. Barber assignment locks visit/barber/queue resources, checks active assignment conflicts, schedule, service skills, breaks and leave. Tests cover local PostgreSQL persistence and selected concurrent operations.

The JSON implementation remains a distinct development/test path; it does not share every PostgreSQL detail. Both paths provide `fair`, `appointment_priority` and `hybrid` policy names. PostgreSQL queue sorting applies the configured priority horizon, but the per-visit assignment protection code does not use all of the policy settings.

Estimates are computed from service durations and extensions and are recalculated when queue responses are requested. Owner queue and customer bookings use 15-second polling when visible. PostgreSQL queue ETA divides accumulated service minutes by the count of active barbers for the salon/branch; it does not simulate each barber’s skills, schedule, break, existing workload, appointment reservations or service-specific remaining time. It is not a realistic guaranteed ETA.

Queue writes generally append `audit_logs`; the `queue_events` table is populated by the importer but no runtime queue-event insert was found. Audit logs are not cryptographically tamper-evident.

### Thirteen required real-world scenarios

| Scenario | Actual current behavior | Unresolved issue |
|---|---|---|
| 1. Single-chair walk-in before an appointment | Queue stores visits and assignment checks a nearby appointment window. Appointment slots are transactionally checked. | No chair entity; active barber count is the proxy. The PostgreSQL assignment check looks only at appointment starts within ±15 minutes of `now()`, not overlap with the walk-in’s full duration. A walk-in can therefore be assigned even when its service overlaps a later confirmed appointment. |
| 2. Multiple unbooked customers | Visits are queued by stored position and source/status. Duplicate active visits for same customer identity/name are rejected under advisory lock. | ETA divides summed minutes by a broad active-barber count; skills/workload are ignored. |
| 3. Booked customer arrives early | Check-in marks `physical_checked_in=true`, classifies arrival as `early` if outside the grace window, and creates/retains a queue entry. | Early arrivals are not automatically held until the appointment; policy-based handling is not a robust slot simulation. |
| 4. Booked customer arrives late | Check-in classifies `late_grace` after `graceMinutes` and before `lateMinutes`, and `late` after that. Defaults are 10 and 15 minutes. | No automatic cancellation/no-show, slot release, late-arrival rebooking or customer notification. |
| 5. Customer confirms “on the way” | Status becomes `on_the_way`; physical check-in is false. Customer is not represented as physically present. | The endpoint accepts any nonterminal status, including `assigned`, `serving` and `paused`, and can reset physical check-in while retaining assignment/start fields. |
| 6. Customer does not arrive | Staff can manually set terminal `no_show`; linked appointment/queue cleanup occurs through status handling. | No scheduled no-show timer or automatic grace expiry. Status transition matrix also allows terminal visits to be reopened. |
| 7. Barber takes an unexpected break | Existing `barber_breaks` are respected by slot/assignment checks; time-away endpoint writes a barber leave interval. | No normal break-write endpoint was found; active appointments/assignments are not automatically reassigned or customers notified. |
| 8. Haircut exceeds estimate | Owner/barber can extend service duration; ETA derives service duration plus extension on subsequent reads. | Extension endpoint has no terminal-state guard; booked appointment end/protected capacity is not expanded transactionally. |
| 9. Two customers book same slot simultaneously | Appointment flow serializes on salon advisory lock and recomputes availability before commit; local PostgreSQL concurrency tests cover scheduling races. | No database exclusion constraint for overlapping appointment intervals; safety depends on all writes using the same API locking path. |
| 10. Elderly/customer without smartphone | Owner/staff can add a guest/manual walk-in with a name and optional phone; no customer account is required. | No physical ticket/print workflow is required or guaranteed outside the public QR display; notifications cannot reach an unregistered guest. |
| 11. Multiple services in one appointment | Unique selected service IDs are checked, durations summed, branch fit is validated, and service joins are written. | Barber skill constraints are treated as unrestricted when a barber has no `barber_services` rows. The add-services endpoint checks salon membership but not active status/branch and does not reject terminal visits. |
| 12. Barber becomes unavailable | Schedule, break and leave intervals affect future availability/assignment. | Existing appointment assignments are not migrated to another barber; no automated reallocation or customer alert. |
| 13. Multiple branches and barbers | Branch IDs, schedules, service branch scope and memberships constrain booking and queue reads. Queue mutation lock is salon-wide, so independent branches still serialize. | No explicit chair count; barber skills are optional data; global salon lock limits branch write concurrency. |

### Policy and lifecycle defects

- `normalizePolicy` contains `appointmentProtectedMinutes`, but PostgreSQL `assignBarber` hard-codes a 15-minute check around `now()` and never tests the full service interval. JSON assignment uses the configured value, so the two storage modes differ.
- Status values are validated against a list at the API boundary, but transitions are not validated against the current state; terminal status can return to active.
- `markOnTheWay` only rejects terminal records. It can overwrite a started/assigned state.
- `extendVisit` and `addServices` do not consistently reject terminal visits.
- New service rows are not required to be active or branch-compatible by `visits.addServices`.
- Breaks are modeled in the schema and queried, but regular UI/API time-away currently writes leave records, not break rows.

Relevant source: [api/pg-scheduling.js](./api/pg-scheduling.js#L7), [api/scheduling.js](./api/scheduling.js#L1), [api/repositories/index.js](./api/repositories/index.js#L38), [api/server.js](./api/server.js#L2884).

## 10. Razorpay payment integration

### Configuration and flow

- The only accepted mode is `PAYMENT_MODE=test`; a `rzp_live_` key ID is rejected. Payment flags default off.
- Booking order amount is calculated from active database services using integer paise arithmetic. Optional fixed/percentage advance must be positive and no greater than the service total.
- The API requires a stable idempotency key and stores a `payment_attempt`. The appointment is reserved as `payment_pending` and does not enter the queue until verified capture.
- Checkout verification checks HMAC signature and fetches the payment from Razorpay. Finalization checks provider order ID, amount, INR currency, captured state, and reservation state before committing appointment confirmation, visit, queue entry, payment and transfer rows.
- A capture after expiry/failed reservation is stored as a late capture and reconciliation/refund case; it is not allowed to confirm a cancelled/expired booking. Duplicate captures are not treated as a second booking; mismatched provider payment IDs create reconciliation cases.
- Cancel/status paths query provider payment state before releasing a reservation when the provider outcome could be ambiguous.
- Raw webhook body is preserved for HMAC verification; provider event ID is unique and duplicate processed events are acknowledged. Events map payment, refund, transfer, settlement and subscription state.
- Refund request is locked by payment and idempotency key, limited to remaining captured amount, audited and stored. Unknown outcomes become `reconciliation_required`; retry must use the same local idempotency key.
- A Razorpay Route transfer is requested after capture only for an account marked verified and settlement-eligible. The transfer amount currently passed is the captured booking amount. The platform commission settings are stored, but no commission calculation/deduction was found in the transfer service.
- Manual owner cash/UPI entries are not Razorpay transactions. Online balance collection beyond configured advance is not independently demonstrated.

### Money destination and readiness

In source, Razorpay captures the payment and the service then calls `payments.transfer(...)` to a stored Route recipient. It is therefore **not accurate to claim direct-to-salon payment at checkout**; capture precedes a separate transfer. Actual account mapping, fee, transfer, settlement timing and recipient bank outcome are unverified because no provider request was made.

### Subscriptions

Source includes monthly/yearly plans, provider subscription creation, explicit recurring consent (`autoRenew=true` and a consent version), authorization signature checks, cancellation, renewal/failed-payment webhook handling and grace period state. Provider calls and real renewals were not tested. Free beta access is represented in settings and subscription enforcement is disabled by default. `SUBSCRIPTION_ENFORCEMENT_ENABLED` is read by config but no runtime entitlement gate was found; turning it on does not currently enforce access.

### Remaining payment failure modes and tests

- Tests use mocked Razorpay/client fetch responses, not genuine Test Mode.
- A webhook receipt is marked `processing` before event work. A process crash between that write and completion leaves it stuck; the retry path returns 409 for `processing` and there is no lease/reaper for abandoned records.
- Refund retry safety depends on Razorpay honoring the custom `X-Refund-Idempotency` header; this contract was asserted by a fake transport but not verified against Razorpay Test Mode.
- Provider timeouts, Route account eligibility, webhook retries, settlement events, duplicate refunds, and subscription renewal/cancellation have not been exercised with the real provider.
- No production readiness should be inferred. Before any genuine test, rotate previously exposed Razorpay credentials and confirm account Test Mode, Route and Subscriptions access. Do not enable live payments.

Webhook path from the latest historical staging hostname: `https://trimtime-api-staging.onrender.com/api/webhooks/razorpay` (not freshly verified). Current README lists events: `payment.authorized`, `payment.captured`, `payment.failed`, `refund.created`, `refund.processed`, `refund.failed`, `transfer.processed`, `transfer.failed`, `transfer.reversed`, `settlement.processed`, `settlement.failed`, `subscription.authenticated`, `subscription.activated`, `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, and `subscription.completed`. Configure a private `RAZORPAY_WEBHOOK_SECRET`; never place it in the frontend.

Source: [api/payments.js](./api/payments.js#L19), [api/payments.js](./api/payments.js#L931), [api/payments.js](./api/payments.js#L1070), [api/payments.js](./api/payments.js#L1445), [api/payments.js](./api/payments.js#L1870), [api/server.js](./api/server.js#L1592), [api/server.js](./api/server.js#L1675).

## 11. Database audit

### PostgreSQL tables (49)

| Domain | Tables and purpose |
|---|---|
| Identity/auth | `users` (identity/role/status), `user_profiles` (display/locale/preferences metadata), `customer_profiles` (customer preferences), `auth_sessions` (hashed refresh sessions/families), `otp_verifications` (challenge hashes, attempts, expiry/IP hash), `verified_email_logins` (verified email ownership), `idempotency_keys` (request idempotency) |
| Salon/tenant | `salons`, `salon_branches`, `salon_members` (tenant/branch membership and role), `owner_applications` (pending/correction/rejection/approval lifecycle), `salon_working_hours`, `salon_policies` |
| Service/team | `service_categories`, `services`, `barbers`, `barber_services` (skill mapping), `barber_schedules`, `barber_breaks`, `barber_leaves` |
| Scheduling/queue/audit | `appointments`, `visits`, `visit_services`, `queue_entries`, `queue_events`, `audit_logs` |
| Payment/subscription | `payments`, `refunds`, `invoices`, `subscription_plans`, `subscriptions`, `salon_payment_settings`, `salon_payment_accounts`, `payment_attempts`, `payment_reconciliation_cases`, `payment_webhook_events`, `payment_rate_limits`, `subscription_transactions`, `payment_transfers`, `platform_payment_settings` |
| Customer support/communication | `saved_salons`, `notifications`, `notification_preferences`, `device_tokens`, `reviews`, `complaints`, `support_case_events` |
| Photo lifecycle | `salon_photos` (metadata/order/category), `photo_cleanup` (pending R2 object cleanup) |

### Relationships, constraints and indexes

- UUID primary keys and foreign keys connect users, memberships, salons/branches, barbers/services, appointments, visits and payments. Salon/branch membership is unique per salon/user; service/visit links use composite keys; queue entries are unique per visit.
- User phone/email are unique; roles and core status/amount fields have checks. Service duration must be positive and price non-negative. Appointment service IDs are stored on appointments and normalized in `visit_services`.
- Payment schema adds provider IDs, currency/positive-amount checks, attempt/refund statuses, unique refund idempotency keys, unique webhook event IDs, unique transfer per payment, reconciliation indexes and subscription request-key uniqueness.
- Important indexes cover salon/status/date, assigned barber, queue, notification, payment/subscription, audit timestamps and photo ordering.
- No database exclusion constraint prevents overlapping appointments, and no unique partial constraint enforces one active customer visit. Those guarantees depend on API transaction/advisory-lock paths.
- Tenant isolation is primarily application authorization, not PostgreSQL row-level security. Foreign keys are not uniformly composite `(salon_id, resource_id)` constraints; the service/API must enforce that relationship.
- `queue_events` exists but current runtime writes to `audit_logs`, not queue_events.

### Migrations and state

Numbered forward migrations exist from `001_initial.sql` through `020_recurring_subscriptions.sql`. The local isolated database used in this audit was reported/observed as having ledger entries through 020. The last documented hosted staging ledger is 001–013 in the 2026-12-21 QA handover; README says 019/020 had not been applied to hosted Neon. Hosted state is **not independently verified** here. Treat 014–020 as pending until an authorized live ledger check proves otherwise.

`api/migrate.js` runs each forward SQL file and its ledger insert in one `BEGIN`/`COMMIT`, rolling back on failure. It does not provide an automated rollback command; down files are manual SQL. `014_verified_email_logins.sql` is the only migration in the current folder without a matching `_down.sql`. Migration 018 optionally adds PostGIS geometry; discovery checks for PostGIS and falls back to Haversine. README statements that the current schema has no PostGIS and uses Leaflet as the active map are stale relative to current source.

### Data protection and recovery

- PostgreSQL test runner refuses a remote/non-test target; the current test DB is local and disposable.
- JSON-to-PostgreSQL import is additive/idempotent and requires explicit `TRIMTIME_ALLOW_DATA_IMPORT=true`.
- No production backup/restore automation or retention config is present in source. QA handover reports an isolated Neon snapshot/restore exercise in December 2026, but provider backup policy and current restore readiness were not inspected.
- Photo metadata is in PostgreSQL; image bytes are intended for R2. Payment attempts, verified payments, refunds, transfers and reconciliation cases are PostgreSQL records.
- Local-vs-hosted schema differences cannot be confirmed without a fresh authorized hosted ledger query.

## 12. Security audit

No confirmed critical/high exploit was established in this static review. Parameterized SQL is used for user values; dynamic table names come from fixed maps. Production config requires HTTPS CORS origins, full PostgreSQL TLS verification, a strong auth secret, isolated auth proxy secret, and rejects test/JSON modes. Access tokens are session-checked, refresh cookies are HttpOnly/SameSite Strict, upload size/image validation exists, and Razorpay webhook/order signatures are checked.

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | api/pg-scheduling.js | 79–98 | The status API validates values but not allowed transitions. A completed/cancelled/no-show visit can be moved back to an active status, leaving completed business records reopenable and queue state inconsistent. | 9/10 |
| 2 | 🟡 MEDIUM | api/pg-scheduling.js | 100–110 | `markOnTheWay` accepts any nonterminal visit, including assigned/serving/paused, and clears physical check-in without clearing assignment/start fields; this can free a barber’s active slot while the visit still retains its assignment. | 9/10 |
| 3 | 🟡 MEDIUM | api/pg-scheduling.js | 205–210 | Confirmed appointment protection checks only whether its start is within ±15 minutes of current time. It does not test overlap with the assigned job’s full duration and ignores the configured protection window in PostgreSQL mode. | 9/10 |
| 4 | 🟡 MEDIUM | api/repositories/index.js | 887–899 | `addServices` accepts same-salon services without requiring active status or branch compatibility and does not reject terminal visits. An owner/staff/barber can mutate a completed visit’s service total/history. | 8/10 |
| 5 | 🟡 MEDIUM | api/server.js | 459–470 | No application-wide request limiter is visible for unauthenticated discovery, availability, public branch preview/queue and public list endpoints. OTP/payment-specific limits exist, but public database-heavy routes rely on unverified hosting-edge controls. | 8/10 |
| 6 | ⚪ LOW | api/payment-config.js | 17, 45–55 | `SUBSCRIPTION_ENFORCEMENT_ENABLED` is parsed/validated and exposed as configuration, but no runtime entitlement enforcement was found. Enabling the flag can create a false sense that access is gated; no impact while intentionally disabled. | 9/10 |
| 7 | ⚪ LOW | api/server.js | 2167–2212 | Public legacy salon/service lists are not consistently filtered to active/public records. This can disclose pending/inactive business names, locations or unpublished service listings; no customer authentication data is returned by these handlers. | 8/10 |

### Additional security limitations / recommendations

- Add a real per-IP/route limiter at the API or verified edge for unauthenticated endpoints; keep OTP phone/IP/daily quotas.
- Set a restrictive Content Security Policy and verify it against the widget/map needs; current common headers include `nosniff`, frame denial, referrer policy and production HSTS, but no CSP was found.
- Restrict the public Geoapify key by deployed origins and permitted APIs; the value is embedded in the browser bundle by design. Restrictions were not checked.
- Ensure previously exposed Razorpay credentials are rotated before any Test Mode call. This audit did not inspect any key values.
- Add webhook recovery for abandoned `processing` events and verify external refund idempotency semantics in Test Mode before live use.
- Tenant protections are in API code rather than RLS; keep all new routes using the membership/branch helpers. No SQL injection or auth role escalation was confirmed, but a static review cannot prove absence.

## 13. UI/UX audit

- Role navigation exists for Customer (five primary destinations), Owner (Dashboard, Queue, Bookings, More), Staff (reuses owner queue/team pages), Barber and Super Admin.
- Historical QA handover documents browser checks at roughly 390–419 CSS-pixel viewports and no horizontal overflow in selected checks. The reports are dated and include rows explicitly marked partial/unverified. No browser regression suite or current authenticated browser run was performed for this audit.
- UI docs claim 35/35 functionally verified in one summary, while individual screen rows mark some actions as untested or only opened. Only C02 is recorded as visually/user approved; visual approval must not be inferred for the other 34.
- Loading/error/empty states are present across many flows and submission handlers generally await API responses; no current visual pass was performed to find clipping, misalignment, broken images or nonfunctional controls in the dirty working tree.
- Accessibility has semantic labels/roles in some screens but no current automated axe, keyboard-only or screen-reader acceptance evidence.
- The build creates a 565.72 kB main JS chunk and a 1,068.09 kB MapView JS chunk (289.32 kB gzip). Map loading is lazy, but the size is a mobile performance concern.
- Current active `web/src/components/MapView.jsx` uses MapLibre and falls back to the public MapLibre demo style. README describes Leaflet/OpenStreetMap; a separate `MapView 2.jsx` contains Leaflet code. Confirm the intended production provider and update documentation/deployment configuration.

## 14. Testing and quality

### Automated suite inventory

- 15 API test files under `api/test/`, using Node’s built-in `node:test`.
- Categories include config, OTP providers/widget, auth/session flows, profile, onboarding, location, discovery, photos, admin/public/barber, scheduling, payment configuration/provider edge cases, and PostgreSQL integration.
- No Playwright/Cypress browser suite or browser test script was found. Dated manual browser evidence is not an automated E2E suite.
- Payment/provider tests use injected fake Razorpay clients/fetch implementations. OTP tests use fake provider transports. They do not prove live provider integration.
- PostgreSQL integration tests run only when `TRIMTIME_PG_TEST_URL` is set and truncate tables in that dedicated test DB.
- The PostgreSQL test file includes 25 numbered scheduling/lifecycle scenarios, including duplicate active visit concurrency, simultaneous status updates, same-barber booking races, on-the-way/check-in separation, appointment protection, early/late classification, skill checks and ETA recalculation.

### Current verification

| Check | Result |
|---|---|
| Full API suite | **Passed: 134 passed, 0 failed, 0 cancelled, 0 skipped, 0 todo.** Command: `TRIMTIME_PG_TEST_URL=postgresql://localhost/trimtime_recurring_test_20260313_copilot npm run test -w api`. |
| PostgreSQL target | Local loopback disposable test DB only; migration ledger through 020 had been verified before this run. No hosted Neon connection. |
| Frontend production build | **Passed** (`vite build`, 44 modules). Build warns that the main and map chunks exceed 500 kB. |
| Production dependency audit | **Passed: 0 vulnerabilities** (`npm audit --omit=dev`). This is not a full security assessment of hosted services/config. |
| `git diff --check` | **Passed** before report creation. |
| Browser regression | Not run in this audit. Historical manual evidence is dated and partially contradictory. |
| Genuine MSG91/Geoapify/Razorpay/R2 tests | Not run. No real OTP/payment/provider requests. |

Earlier QA docs report 65 API tests passing in December 2026; the prior conversation summary reported 134 backend tests and migration 020 round-trip results. These are historical claims, not substitutes for the current suite result above.

## 15. Deployment readiness

- **Git branch:** `trimtime-clean-deploy`; no branch-to-deploy configuration or GitHub Actions deploy workflow found.
- **Frontend:** Vite production build exists; Pages is historically documented, but no `wrangler.toml`, Pages deployment workflow or current deployment verification was found.
- **Backend:** Express API can use `PORT`; Render hostname is historically documented. No `render.yaml` or Dockerfile found.
- **Database:** local schema through 020; last documented hosted ledger 001–013. Migrations 014–020 need authorized staging verification/review before deployment. Do not run these against hosted Neon without explicit approval.
- **R2:** not provisioned/configured per README; photos remain unavailable.
- **MSG91/relay:** code and configuration guard exist; delivery, account entitlements, callback/origin setup and secret rotation are not verified.
- **Razorpay:** payments disabled by default and test-only. No current provider/account verification; test keys/secrets need authorized rotation after prior exposure. Never enable live payments on this evidence.
- **Geoapify:** public key/restrictions/credits unverified; map fallback is a public demo style.
- **Monitoring/logging:** server uses console logs with some safe event labels; no APM, alerting or external audit sink was found.
- **Backups/rollback:** no in-repo production backup automation. Historical QA reports an isolated Neon snapshot/restore exercise, not current provider retention assurance. Forward migration runner is transactional; rollback is manual SQL and migration 014 has no down file.
- **Hosting/scaling:** no load/performance test or multi-instance session/rate-limit assessment; application uses PostgreSQL pools and advisory locks, but no demonstrated capacity plan.
- **Environment documentation:** `.env.example` is incomplete; current production requirements also include Cloudflare auth proxy and provider settings.

## 16. Beta launch readiness

| Audience/use | Decision | Evidence and blockers | Required next action |
|---|---|---|---|
| Internal local development | **GO, with isolated data only** | App can start locally; source has JSON/dev auth and a disposable PostgreSQL test path. Current build passes. | Use synthetic accounts and a local test DB; keep dev auth out of deployment. |
| Friends/family hosted testing | **NO-GO** | Real OTP/provider delivery and hosted auth/session settings are not verified; no current browser regression. | Verify approved staging auth delivery, session/CORS behavior and privacy controls first. |
| First salon onboarding | **NO-GO** | Local/API owner approval exists, but browser-vs-DB discrepancy remains unverified; R2 and barber account provisioning are incomplete. | Reconcile staging API/database identity, test approval end-to-end, provision safe accounts and confirm photo fallback. |
| Five salons | **NO-GO** | ETA/appointment protection defects, missing break workflows, no monitoring/load test and no verified restore. | Fix scheduling findings; test branch concurrency and backup/restore. |
| Twenty salons | **NO-GO** | No load/capacity evidence; salon-wide locks serialize multi-branch writes; provider/notification operations and dashboards unverified. | Load-test a representative isolated environment and establish operational monitoring/capacity. |
| Public beta | **NO-GO** | Hosted state, OTP, notifications, maps restrictions, support operations, privacy deletion, backup/restore and browser flows not accepted. | Close P0/P1 blockers and obtain explicit launch authorization. |
| Live payment processing | **NO-GO** | Test-only config, no genuine provider reconciliation, Route/settlement/refunds/subscriptions unverified, old credential rotation unconfirmed, commission not implemented. | Rotate credentials; verify account capabilities; complete controlled Test Mode end-to-end and reconciliation. |
| Full production | **NO-GO** | No deployment pipeline/manifest, hosted migration proof, backup SLA, load/security acceptance or complete E2E. | Complete controlled staging plan and release sign-off; do not infer readiness from local tests. |

## 17. Overall completion assessment

Percentages are cautious estimates of functional scope present, not acceptance percentages, uptime claims or production-readiness scores.

| Module | Completion estimate | Implemented features | Pending features / evidence basis |
|---|---:|---|---|
| Authentication | 75% | OTP flows, explicit signup, roles, session refresh/revocation, tenant auth | Real provider delivery, production provisioning and hosted browser verification |
| Customer application | 70% | Discovery, booking, walk-in/QR, history, saved, profile/review | Current E2E, real map/provider and notification delivery; ETA fidelity |
| Owner application | 65% | Application/approval, branches/hours, services, queue, manual payment, reports | Invitations, chair capacity, breaks, R2 and current verified browser flow |
| Barber application | 55% | Workboard, assigned visits, service actions, schedule/time-away | Account invitation/provisioning, breaks, reallocation and current live role test |
| Super Admin | 65% | Overview, application/moderation, status controls, billing/reconciliation UI | Role provisioning, notifications delivery, hosted role checks and complete audit/ops |
| Scheduling/queue | 60% | Transactional slot checks, queue lifecycle, duplicate locks, policy sorting | Correct interval protection, valid transition matrix, realistic ETA, breaks/chair model |
| Payments | 45% | Test-mode code, signatures, attempt/reconciliation/refund/Route/subscription persistence | Genuine Test Mode, provider idempotency, settlement/commission and webhook recovery |
| Notifications | 20% | In-app records/preferences/read state | No outbound SMS/email/push or scheduled/turn notifications |
| Maps | 55% | Coordinate-backed discovery, MapLibre, manual pin, Geoapify geocoding code | Provider restrictions/quota/live response, intended tile provider and browser verification |
| Image management | 35% | Upload validation, metadata, R2 adapter and cleanup model | R2 provisioning/configuration and real storage test |
| Database | 70% | 49 tables, migrations through 020, PostgreSQL transaction paths | Hosted ledger, restore/backup assurance, migration 014 rollback and production imports |
| Security | 65% | Session checks, role/tenant guards, parameterized DB queries, provider signatures | Findings in §12, public route limits, CSP, external settings and full threat test |
| Deployment | 25% | Historical host docs and local build | No deploy manifests/CI; hosted current state, secrets, monitoring, backups unverified |
| Testing | 60% | 15 API test files, local PG integration and current build | Current suite result pending at report draft; no automated browser suite or genuine providers |

## 18. Final handover and prioritized next steps

### Executive summary

TrimTime is an integrated and substantial local implementation, not a verified production service. It has a functional role-based SPA, transactional PostgreSQL booking/queue code, owner application approval, OTP/session security, and Test-Mode-only Razorpay code. The frontend build passes, the production dependency audit reports zero advisories, and local migrations are present through 020. Provider accounts, hosted database state, R2, live OTP, payment capture/refund/settlement, backup/restore and a current authenticated browser suite are not verified.

The highest correctness risks are scheduling status reversals, on-the-way overriding active work, the ineffective PostgreSQL appointment overlap guard, and post-completion service mutation. Queue ETA is an approximation. Do not enable public beta or live payments on current evidence.

### Prioritized next steps

1. **P0 — Scheduling integrity:** implement legal transition rules and terminal-state guards; constrain on-the-way to arrival-eligible states; protect the full appointment interval using policy configuration; reject inactive/wrong-branch services and terminal visits in add-services.
2. **P0 — Payment safety:** before any provider test, rotate previously exposed Razorpay secrets; verify exact refund idempotency semantics, webhook retry/recovery, late capture, duplicate refund and settlement flows using only Razorpay Test Mode.
3. **P0 — Database/deployment:** obtain explicit approval before hosted checks/migrations; verify hosted migration ledger and transactional deployment plan, then apply only in authorized staging with snapshot and rollback rehearsal. Migration 014 has no down script.
4. **P1 — Owner/barber operations:** add trusted barber invitation/account linking, break creation, schedule conflict handling/reassignment and explicit chair capacity if product requires it.
5. **P1 — Integrations:** configure and verify restricted Geoapify key, intended map tile provider/attribution, R2 bucket, MSG91/relay, and notification delivery. Never expose server secrets.
6. **P1 — Security/entitlements:** add public API rate controls; either implement subscription entitlement checks or keep the flag unavailable and explicitly no-op; filter public lists to publishable active data; add/verify CSP.
7. **P1 — Verification:** run a fresh authenticated browser suite for Customer, Owner, Barber and Super Admin against the isolated staging fixture; validate the reported owner application persistence discrepancy and all map/OTP paths.
8. **P2 — Operations/performance:** add monitoring/alerts, backup retention and restore proof, load tests, and lazy chunk/performance tuning for MapLibre/mobile.

### Final state and evidence boundary

- No application functionality, hosted service, secret or production/customer record was changed by this audit.
- The only requested deliverable created is `TRIMTIME_COMPLETE_CURRENT_STATE_AUDIT.md`.
- The isolated PostgreSQL test suite completed successfully against local `trimtime_recurring_test_20260313_copilot`; hosted Neon was not used.
- Historical QA and deployment claims are explicitly labeled as historical. No claim of production readiness is made.

### Key source references

- [api/server.js](./api/server.js) — routes, auth gates, tenant scope, admin, onboarding, payments and scheduling.
- [api/auth.js](./api/auth.js) and [api/config.js](./api/config.js) — OTP, sessions, rate limits and production config.
- [api/pg-scheduling.js](./api/pg-scheduling.js), [api/scheduling.js](./api/scheduling.js), [api/appointment-availability.js](./api/appointment-availability.js) — lifecycle, queue and slot policy.
- [api/repositories/index.js](./api/repositories/index.js) — PostgreSQL availability, appointments, visits and services.
- [api/payments.js](./api/payments.js), [api/payment-config.js](./api/payment-config.js), [api/migrations/019_payments.sql](./api/migrations/019_payments.sql), [api/migrations/020_recurring_subscriptions.sql](./api/migrations/020_recurring_subscriptions.sql) — Test Mode payment and recurring subscription model.
- [api/migrate.js](./api/migrate.js) — migration transaction/ledger behavior.
- [api/photos.js](./api/photos.js) — image validation and R2 adapter.
- [functions/api/auth/[action].js](./functions/api/auth/[action].js) — Pages auth proxy.
- [web/src/main.jsx](./web/src/main.jsx), [web/src/components/Workspaces.jsx](./web/src/components/Workspaces.jsx), [web/src/components/MapView.jsx](./web/src/components/MapView.jsx), [web/src/components/location.js](./web/src/components/location.js) — routes, role workspaces and map/geocoding UI.
- [README.md](./README.md), [QA_HANDOVER.md](./QA_HANDOVER.md), [UI_SCREEN_INVENTORY.md](./UI_SCREEN_INVENTORY.md), [UI_TEST_REPORT.md](./UI_TEST_REPORT.md) — dated operational and browser evidence; not all claims are current or internally consistent.
