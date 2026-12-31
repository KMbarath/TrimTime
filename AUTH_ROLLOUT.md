# TrimTime authentication rollout

**Local implementation only.** This update requires additive migration 014 before Widget email login. Do not enable automated deployment of unreviewed revisions. No hosted change or live delivery was performed.

## What the audit establishes

The project owner inspected the deployed Cloudflare Worker `trimtime-otp-relay`. It requires `ALLOWED_TEST_PHONE` and `TEST_EMAIL`, rejects other numbers with HTTP 403 and sends every accepted challenge to that fixed mailbox via `onboarding@resend.dev`. This intentional staging restriction explains both symptoms. An “Email accepted” response says nothing about SMS delivery.

The separate Worker remains allowlisted and dedicated to isolated staging. Both public contact methods use MSG91. Never send a public challenge through the fixed inbox. An editable profile email cannot authenticate anyone.

The previous browser and API hosts are different sites. A Strict cookie on Render cannot reliably accompany a cross-site browser refresh from Pages. CORS does not override [SameSite](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Cookies) or [WebKit third-party cookie blocking](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/). A previous client also cleared access on transport errors, rotated a session independently in each tab, reset the expiry on every rotation and used a client-only resend countdown.

## Beta launch with MSG91 OTP Widget

1. Open Login with OTP → Widgets → `366c7667786e363734323731`. Select both mobile and email with SMS and email retries. Keep India restriction for mobile. Confirm account ownership, approved Indian route and applicable sender and DLT obligations. Verify email sender authorization and inbox delivery in MSG91. Dashboard review confirms six digits, 30 seconds before retry, two resends, hCaptcha and the provider minimum of 15 minutes for OTP expiry. Keep the five-minute TrimTime reservation separate from this provider lifetime. Disable invisible verification, test bypasses and unrequested channels. Confirm actual settings on both channels before releasing.
2. Choose Custom UI / Expose Methods in the [web integration](https://msg91.com/help/sendotp/how-to-integrate-the-new-login-with-otp-widget/). Authorize the exact HTTPS frontend host. The SDK runs in its own same-origin frame with diagnostic console output suppressed. Enable iframe compatibility and CAPTCHA in MSG91. The app supplies `captchaRenderId=trimtime-captcha` and shows the frame during interactive checks. Verify the configured challenge, cancellation, expiry, retry, script blocking, allowed origins and CSP on physical devices. Never disable CAPTCHA to make a failed test pass.
3. Copy only the browser integration's `tokenAuth` into Pages build variable `VITE_MSG91_WIDGET_TOKEN`. This browser binding is publicly readable in built JS. Never put an account auth key here. The widget ID is pinned in both application layers. The SDK configuration uses that ID, `tokenAuth`, `identifier: null`, `exposeMethods: true`, and success/failure callbacks. The SDK initializes the CAPTCHA. The browser never dispatches SMS or email directly in this version. No HTML script tag is needed. The app loads `https://verify.msg91.com/otp-provider.js` or, on script-load failure only, `https://verify.phone91.com/otp-provider.js`. Allow these script sources and required provider connections in the reviewed CSP. Recheck SDK behavior on updates.
4. In Server-Side Integration select the matching account Authkey, scoped to this application where available. Store it only on Render as `MSG91_AUTH_KEY`. Set `OTP_PROVIDER=msg91-widget`. Do not configure a Flow template or email relay in this environment. Keep unrelated widgets out of the account or confirm provider key isolation. The [verified response](https://docs.msg91.com/en/otp-widget/verify-access-token) documents a mobile identity without widget audience or issuance time. Confirm cross-widget isolation before launch.
5. Configure provider-side geographic restrictions, per-number verification and resend limits, traffic alerts, a hard spend ceiling and no unapproved paid overage. Verify which controls the free plan enforces. The public SDK can be called outside TrimTime. Database reservation limits alone cannot cap direct Widget traffic. If provider controls are insufficient, hold public launch. Monitor aggregate counts only and disable request-body capture in proxies and APM.
6. The project owner reports KYC, the free subscription, ₹50 balance, ₹50 monthly cap, India restriction, both contact methods and saved hosting settings. Confirm the effective values, included email/SMS quotas, per-channel cost, limits and overage controls in the dashboards. The daily backend limit counts reservations, not rupees. No provider account or dashboard was inspected here.

### Verification boundary

The browser uses the existing Widget SDK to obtain an interactive hCaptcha response. When the security check succeeds, the Pages authentication proxy sends it with the browser tokenAuth and the chosen identifier to Render. The API reserves a five-minute challenge, normalizes the recipient and sends one request to the fixed Widget SDK send endpoint. The provider request ID comes exclusively from this server-to-provider response. The pending otp_hash text field stores the keyed binding and the server-side request ID. The binding covers the normalized identity key, application challenge, linking account where applicable and Widget token. No new columns are needed.

The existing OTP form sends the six digits to Render over the same-origin HTTPS proxy. Disable any request-body tracing or recording for these routes. The server rejects browser-supplied provider proofs and request IDs. It verifies the entered code against the bound request and sends only the resulting provider proof to [verifyAccessToken](https://docs.msg91.com/en/otp-widget/verify-access-token) with the server-only Authkey. A matching verified identity, live reservation, remaining attempts and unused proof are required. The transaction rechecks expiry and supersession before consuming the reservation. Keep redemption digests and request IDs for at least the provider lifetime. Do not copy challenge rows into diagnostics.

Resend requires another CAPTCHA and a fresh send. It supersedes the old reservation and does not call retryOtp or extend a prior request. Three sends per identifier per 15 minutes allow an initial request plus two further sends. Every send may cost money. The provider retains its 15-minute expiry. TrimTime enforces five minutes independently for each request.

**Provider compatibility hold.** The server mirrors the SDK's CAPTCHA-bearing POST to https://control.msg91.com/api/v5/widget/sendOtp and verification POST to https://control.msg91.com/api/v5/widget/verifyOtp. These are SDK transport endpoints, not a guaranteed server-side contract. [MSG91’s separate Widget REST API](https://docs.msg91.com/otp-widget) explicitly excludes CAPTCHA validation. Use authorized tests to verify invalid CAPTCHA rejection, distinct request IDs and request binding before considering any wider rollout. Provider support is still unconfirmed. Keep CAPTCHA enabled. Do not fall back to browser proof acceptance. If unsupported, hold public release for a supported integration. The mocked tests cannot establish live interoperability.

Migration 014 creates an empty verified_email_logins table with unique user and email keys. Existing profile addresses receive no login rights. Existing mobile accounts must keep using their original login. Public email signup can create a customer only. A conflicting profile address or occupied phone requires the original login or support. Never merge records based on profile data. Authenticated request-mobile and verify-mobile require a customer session, a user-bound challenge and a previously unused Indian mobile. Linking updates the existing customer and profile in one transaction. Both appointment and queue creation APIs require a mobile. After promotion privileged accounts sign in by mobile, so verify that a mobile is present before approving any email-origin customer for ownership.

### Optional legacy SMS Flow configuration

Skip this section for Widget. Flow can only be selected explicitly with `OTP_PROVIDER=msg91`. Never switch providers automatically on an error.

Use **MSG91 SMS Flow**. TrimTime generates and verifies its own six-digit code. The [MSG91 Send SMS API](https://docs.msg91.com/sms/send-sms) takes an auth key in a header and a single mobile and template variable in a JSON POST. The documented [2Factor manual OTP integration](https://dial2verify.com/corp/support-system/tkt/knowledgebase.php?article=21) carries a key, phone and code in the request URL, which requires extra URL-log protections. Pricing, route quality and final handset delivery have not been tested. This implementation uses the SMS template ID, not the separate managed OTP product.

1. Create a business MSG91 account for the authorized TrimTime entity. Complete account verification and KYC. Confirm support for the Indian domestic login OTP use case on SMS Flow, credits, spend limits and operator restrictions. Confirm the correct traffic category with the operator before registration.
2. Register the business as a principal entity on an Indian operator DLT portal. Supply that portal’s current legal entity, tax, contact and authorization documents. Retain the approved entity ID. Follow [TRAI guidance for senders](https://www.trai.gov.in/advice-to-senders) and the [MSG91 DLT checklist](https://msg91.com/en/help/dlt-registration-in-india/step-by-step-guide-to-implement-dlt-in-sms).
3. Under the entity, apply for a sender header associated with the brand and authorized use case. Supply proof of brand ownership or authorization as required. Wait for approval. Register a content template against the approved header for login and verification. Use the operator’s variable insertion control for **one** six-digit code. Example wording for review is “Your TrimTime verification code is {#var#}. Valid for 5 minutes. Do not share this code.” Use the exact approved text and variable syntax. Do not add marketing text.
4. Add the required MSG91 telemarketer chain on the DLT portal. Follow the [PE–TM binding steps](https://msg91.com/en/help/dlt-registration-in-india/pe-tm-chain-binding-on-dlt), including acceptance and final confirmation. Check the portal’s current header, template, consent, variable and traceability requirements before sending.
5. Map the approved principal entity ID and header in MSG91. In **SMS → Templates → Create Template**, enter the DLT content template ID, select the mapped sender, copy the approved wording exactly and map the sole code variable to `VAR1`. Wait for MSG91 approval. Copy the resulting **MSG91 SMS template ID** into `MSG91_TEMPLATE_ID`. The DLT ID, header and entity ID stay in the provider configuration. See [template creation](https://msg91.com/en/help/template/how-to-create-flow-id-to-send-sms-via-api).
6. Create a dedicated [MSG91 Authkey](https://msg91.com/help/api/where-can-i-find-my-authentication-ke) for this service. Grant only the necessary SMS permissions. Enter it directly as a Render secret. If the account requires IP restrictions, confirm the actual [Render outbound IPs](https://render.com/docs/outbound-ip-addresses) for the service region or its dedicated egress. Do not use the public web server’s inbound address.
7. Configure a small approved trial budget, low-balance alerts and spend monitoring before enabling SMS. Use two consenting test handsets in an isolated SMS environment. Confirm receipt, code expiry, sender and message content. Compare the send result with [MSG91 SMS → Logs](https://msg91.com/help/text-sms/where-can-i-check-the-delivery-reports). A success response acknowledges submission. Carrier failure after acceptance is visible in the provider dashboard. No asynchronous delivery webhook is deployed. Never export the message body or share codes.

## Environment configuration after approval

### Render

Open the intended API service → Environment → Edit. Keep the existing branch, start command, database and valid independent signing secret. Use **Save only** while preparing changes, then deploy only after approval. [Render environment settings](https://render.com/docs/configure-environment-variables).

| Name | Required setting |
|---|---|
| `NODE_ENV` | `staging` for the isolated staging service, `production` for an approved production service |
| `TRIMTIME_STORAGE` | `postgres` |
| `DATABASE_URL` | Keep the existing authorized Neon URL. Outside development and tests, TrimTime upgrades `sslmode=require` to `verify-full` in memory. Explicit `verify-full` is also supported. Never copy production data or credentials into a test service. |
| `AUTH_TOKEN_SECRET` | Existing independent, high-entropy secret of at least 32 bytes. Changing it invalidates access tokens and pending codes. |
| `AUTH_PROXY_SECRET` | Keep the existing shared value synchronized with the Pages Function. It must be independent of AUTH_TOKEN_SECRET and use at least 32 base64url characters. Do not rotate it during a routine deploy. |
| `TRIMTIME_DEV_AUTH` | `false` |
| `CORS_ORIGINS` | `https://trimtime.pages.dev` for the stated staging site. Use a separate exact origin for each approved environment. No wildcard, path or trailing slash. |
| `OTP_DAILY_LIMIT` | Positive integer for this database’s rolling 24-hour reservation limit. Default 500. Choose a lower approved pilot cap, for example 20. |
| `OTP_PROVIDER` | `msg91-widget` for beta |
| `MSG91_AUTH_KEY` | Server-only Authkey for Widget verification |
| `MSG91_TEMPLATE_ID` | Omit for Widget. Required only for the separate legacy Flow adapter. |
| `PORT` | Retain Render’s existing assigned port |

Keep migration and import flags disabled in normal service settings. Run the one-off migration only in the approved release job below.

**Keep email staging isolated.** To use the updated code with the existing Worker, choose `NODE_ENV=staging`, `OTP_PROVIDER=staging-email`, `OTP_DELIVERY_URL=https://trimtime-otp-relay.uzhavan-udhavi.workers.dev/` (retain the authorized path if one is configured), the existing secret `OTP_DELIVERY_TOKEN`, and `STAGING_OTP_TEST_PHONE` as the reserved, authorized test number in canonical +91 format. No MSG91 key is needed in this mode. Only this number may go to the test mailbox. Omit the public Widget token from the isolated email-relay build. The API test number must match the Worker’s ALLOWED_TEST_PHONE exactly. Keep both checks enabled. No development login or code bypass is allowed. Keep this environment separate from live customers. Use the existing service for the approved Widget pilot. Preserve the restricted Worker and its settings separately for isolated testing. Widget mode ignores the three relay-only settings. Widget failure never triggers relay fallback.

### Cloudflare Pages

1. In Workers & Pages → TrimTime Pages project → Settings → Builds and deployments, verify the selected deployment environment, branch and root directory. The new [Pages Function](https://developers.cloudflare.com/pages/functions/get-started/) is at `functions/api/auth/[action].js` relative to the repository root. The compatible root build command is `npm run build` and the output directory is `web/dist`. A static-only upload or a build rooted at `web/` will omit this function. If the current build uses another root, prepare and review that change separately before deploying.
2. Under [Settings → Variables and Secrets](https://developers.cloudflare.com/pages/functions/bindings/), set the following in the matching environment. Keep secrets out of preview builds and untrusted forks. The Pages production slot can host a staging application. Select by the actual project URL, independently of the API’s `NODE_ENV`.

   | Name | Value for the given staging hosts |
   |---|---|
   | `VITE_MSG91_WIDGET_TOKEN` | Current public tokenAuth for both SMS and email from this Widget |
   | `VITE_API_URL` | `https://trimtime-api-staging.onrender.com` |
   | `VITE_AUTH_SAME_ORIGIN` | `true` at build time |
   | `AUTH_API_ORIGIN` | `https://trimtime-api-staging.onrender.com` |
   | `AUTH_WEB_ORIGIN` | `https://trimtime.pages.dev` |
   | `AUTH_PROXY_SECRET` | Encrypted secret matching the Render value |

3. Keep existing map bindings unchanged. Do not put an SMS key, database URL, proxy secret or signing key in any `VITE_*` value. Deploy the function and UI together. Verify Functions routing for `/api/auth/request-otp`, `verify-otp`, `refresh` and `logout`. Only POST with same-origin JSON is allowed. The function forwards selected headers and only the auth cookie, sets a trusted client IP and authenticates to Render. Ensure no cache rule, redirect, analytics tool or log capture stores auth bodies, cookies or authorization headers. Other APIs still use the existing Render URL and bearer checks.
4. Use an explicit stable origin for any pilot. Random Pages preview domains are intentionally excluded. Keep the existing Worker separate and unchanged. No custom domain or third-party-cookie exemption is required.

## Session and delivery policy

- The browser keeps short-lived access tokens in memory. Refresh tokens are sent only as host-only HttpOnly, Secure, SameSite=Strict cookies scoped to `/api/auth` in hosted environments. A Render-domain cookie cannot migrate to Pages. Plan for one fresh OTP on the new origin.
- Access tokens last 15 minutes. Absolute session-family caps are 30 days for customers and owners, 24 hours for barbers and staff, and 8 hours for super admins. A rotation does not reset the cap. The API checks the active user and database session on protected calls. Logout revokes the family for this device.
- The client shares an in-flight refresh, uses [Web Locks](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API) when available and synchronizes tabs using same-origin BroadcastChannel. No refresh token crosses that channel. A coordinated collision within ten seconds returns 409 with no credentials so the tab can retry with the new cookie. Later replay revokes the family. A network failure does not deliberately clear login. If the server rotates but the replacement cookie never arrives, a fresh OTP may still be necessary.
- Safari and iPhone can block third-party cookies. Android Chrome and installed PWAs can also have separate storage or browser policies. Home Screen apps may copy cookies at installation and then use independent storage, as [WebKit documents](https://webkit.org/blog/14787/webkit-features-in-safari-17-2/). A copied rotating token is not two independent sessions. Test each installed context separately and sign in independently where necessary. Private browsing, cookie clearing, eviction, expiry and revocation can all require verification.
- For legacy Flow and the restricted staging relay, one code expires in five minutes, permits five attempts and is consumed on success, exhaustion or provider failure. A new challenge supersedes earlier ones. The server enforces 30 seconds between sends, three per phone and ten per IP each 15 minutes, and the daily cap. Failed and ambiguous submissions count toward the budget. The client supplies a per-send UUID. A repeated reservation cannot dispatch twice while its row is retained. No automatic provider retry occurs for SMS. A user-requested resend is a new billable submission. Add edge throttling and provider spend controls before public traffic.
- Sign-in and sign-up share the same send response. After valid proof, new accounts can receive only the customer role. Existing accounts preserve IDs, profile, role, memberships, appointments, history and saved salons. No duplicate profile update occurs on repeated signup. Conflicting matching rows require an authorized review. Review any ambiguous legacy international-looking numbers separately before launch, without bulk rewriting accounts.

## Controlled beta on the existing deployment

Use the existing `trimtime` Pages project, `trimtime-api-staging` Render service, existing Neon database and existing MSG91 Widget only. The operator reports both automatic deployments disabled and a regenerated private MSG91 key saved on Render. Check the saved key version against the Widget account without displaying it. An account key rotation does not establish whether Pages has the right public tokenAuth. Confirm the active Widget ID, contact channels, six digits, 30-second retries, 900-second provider expiry, 300-second application expiry, CAPTCHA and approved origins. Do not use the restricted relay as an SMS or email fallback.

Keep Render Auto-Deploy off. Verify the [Pages production and preview branch controls](https://developers.cloudflare.com/pages/configuration/branch-build-controls/) before publishing. Record the live Render deployment ID and SHA from Events, and the Pages deployment ID and SHA from Deployments. The observed frontend asset was `index-Cnn7FeD-.js` at `https://trimtime.pages.dev`, matching the prior deployment `https://986bd82a.trimtime.pages.dev` associated with `cc383bb`. Reconfirm before release. Render health does not identify its SHA. The code at cc383bb requires the legacy relay URL and token at startup. A restart with only Widget settings can fail. Preserve the matching old configuration in the secret manager for isolated rollback.

Public Widget authentication ignores OTP_PILOT_CONTACTS. Both sign-in and sign-up create a customer on first verified use and reuse an existing verified identity thereafter. Keep the restricted Worker separate. Set OTP_DAILY_LIMIT=20 in Render. This is a reservation count, not a monetary cap. Verify the ₹50 monthly limit and overage policy in MSG91. Independent SDK calls do not pass through the application limit.

## Outstanding operator actions, in order

1. Approve the reviewed commit and push, migration 014 and manual paired deployment explicitly. Refresh the Neon historical cutoff immediately before migration. Record the previous Pages deployment and Render revision.
2. Obtain consent for live testing before sending any OTP. Include existing authorized role accounts. Identify a dedicated test salon, staff member and slot before creating booking or queue records on the shared database. No real customer actions or role changes.
3. Verify public customer registration with mocks and confirm the deployed configuration before sending. Use consenting testers to complete CAPTCHA and enter codes directly. Never record request bodies. For each channel confirm missing CAPTCHA blocks dispatch and invalid CAPTCHA fails at MSG91 with no delivery. Confirm fresh send and verification, 30-second cooldown, resend with distinct request ID, rejection of the previous code against the new request, rejection of the superseded challenge, single-use replay rejection and rejection after five minutes even within MSG91's 15-minute window. Space tests across rate-limit windows. Stop on unexpected acceptance, delivery, unresolved binding or CAPTCHA failure. Roll back to the compatible restricted release on failure. Seek an officially supported CAPTCHA-capable MSG91 integration if either fails.
4. Verify reload and restart, customer booking, owner dashboard, barber queue and admin access on authorized fixtures only. Verify cross-role denials. Check wallet usage and follow rollback below on failure.

## Approved release procedure

These are future actions. Obtain explicit approval before committing, pushing, migrating, deploying or sending real challenges. Hold automatic deployments on both services before pushing. Record the working Render revision, Pages deployment ID, previous compatible secret versions and a verified Neon restore point. Never expose environment values in logs. The regenerated signing secret invalidates old access tokens and in-flight server challenges. Test refresh and reauthentication. Keep the shared proxy secret synchronized. Do not restore compromised secrets.

### Verify the actual target before any deployment

The operator reports Render service `trimtime-api-staging` at `cc383bb`, Pages root blank, build `npm run build`, output `web/dist`, automatic deploys off and Neon database `trimtime` on branch `production`. Treat this as a production-data release even though the API service name says staging. The reviewed ledger contains 001–013 and no verified_email_logins. Only 014 is expected. Render hostname and database match the production branch per operator verification. Render Shell is not required.

1. Keep the saved URL unchanged. Runtime pools preserve the supplied direct or -pooler endpoint. Both repositories and scheduling use pg.Pool. Transaction advisory locks and transactions use checked-out connections. The local TLS probe verified trust and hostname rejection, and ten transactions over two pooled connections. No hosted PgBouncer session was tested. For migration 014 inject a direct endpoint for this same branch and database into the one-off job if the runtime uses a pooler. Keep the service URL untouched.
2. Use the existing browser tokenAuth and matching Authkey. The browser binding is public. Treat the private key, database credentials and proxy proof as secrets. Verify the daily limit and provider spending controls.
3. Neon reports a 33.69 MB non-expiring snapshot from two days ago and six hours of history. The snapshot alone does not cover recent changes. Immediately before migration record the UTC cutoff, confirm it is selectable within the current recoverable range for production, and record its retention deadline. Do not initiate a restore. If the cutoff cannot be selected or the release may outlast retention, pause and obtain approval for a fresh snapshot if available. Do not discard the existing snapshot or create a new branch.

### Review and publish the approved branch only

Start in the repository root. Review the entire diff including the earlier UI and Map work. The paths below intentionally exclude unrelated placeholder and local files. A staging command assumes the complete set was approved together.

```sh
git branch --show-current
git fetch origin trimtime-clean-deploy
git status --short --branch --untracked-files=all
git diff --check
git diff --stat origin/trimtime-clean-deploy
git add -- AUTH_ROLLOUT.md PRODUCTION_DEPLOYMENT.md README.md SECURITY_AUDIT.md api/auth.js api/config.js api/email-login.js api/otp-providers.js api/server.js api/widget.js api/migrations/014_verified_email_logins.sql api/test/auth-proxy.test.js api/test/auth.test.js api/test/config.test.js api/test/otp-providers.test.js api/test/widget.test.js 'functions/api/auth/[action].js' web/src/api.js web/src/widget.js web/src/main.jsx web/src/styles.css web/src/components/SignIn.jsx web/src/components/Workspaces.jsx web/src/components/MapView.jsx web/src/components/useMapLocation.js
git diff --cached --check
git diff --cached --stat
git diff --cached
```

Stop on an unexpected branch, new upstream commit, credential, unrelated change or unapproved file. After review and explicit approval only, use a normal push without force.

```sh
test "$(git branch --show-current)" = trimtime-clean-deploy &&
git commit -m "Verify MSG91 mobile and email identities and gate bookings on mobile verification" &&
git push origin HEAD:refs/heads/trimtime-clean-deploy
git rev-parse HEAD
git ls-remote origin refs/heads/trimtime-clean-deploy
```

### Database and deployment sequence

1. Use the reviewed revision in an isolated release job with the correct environment and verified TLS. Confirm the target and run the read-only preflight below. Compare all applied names with api/migrations. Proceed only if 001–013 are present and 014 is the sole pending forward migration. Do not run the test suite on this target.

```sql
BEGIN TRANSACTION READ ONLY;
SELECT current_database(), current_schema(), current_setting('transaction_read_only');
SELECT name FROM schema_migrations ORDER BY name;
SELECT to_regclass('public.verified_email_logins');
COMMIT;
```

Compare the ordered names to the forward files from `ls api/migrations/[0-9]*.sql | grep -v '_down.sql'`. Expect the first 13 filenames exactly and a null table lookup. The runner applies **all** pending migrations. If the ledger is missing, the schema differs or the table is present without a matching ledger entry, stop. If 014 is already recorded, verify its table and constraints before deciding whether to skip the migration. Record the target, UTC time, retention window and a verified existing recovery point in [Neon Backup & Restore](https://neon.com/docs/guides/backup-restore). If a recovery point must be created, obtain approval for a manual snapshot on the current branch if supported. Do not create a database or branch. Do not start a restore. A snapshot listing alone does not establish restore success.

2. After separate database approval, inject DATABASE_URL from the target secret store. From the repository root use the migration runner directly because the npm wrapper expects a local .env file. The opt-in flag lasts for one process. The following one-off job uses production safety gates because the intended Neon branch is production. Obtain explicit approval for that target. Do not change the long-running service environment.

```sh
npm ci
(cd api && NODE_ENV=production TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS=true node migrate.js)
```

3. Recheck the migration list and table. Confirm the service role can read and insert verified identities. No email backfill or destructive cleanup is required. If migration fails, stop, inspect the transaction outcome and leave hosted services on the previous release.
4. Hold login traffic. In the existing Render service choose [Manual Deploy → Deploy a specific commit](https://render.com/docs/deploys). Select the approved SHA and preserve the start command. Check `GET /api/health` for 200, JSON status ok and storage postgres. Confirm database access separately. For Pages, run the following in an authenticated, clean release checkout of that same SHA at the repository root. Confirm the current Pages production branch really is `trimtime-clean-deploy` and that project `trimtime` exists in the selected account. Otherwise stop and reconcile the destination. Use an approved Wrangler executable on PATH and a signed-in account with access to this exact project. Check `wrangler whoami` and `wrangler pages project list` privately before uploading. Never accept a prompt to create a project.

   A manual [Wrangler upload](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/) needs the three public Vite values and existing map bindings in the **build process**. Saved dashboard build variables do not populate a local shell. Supply them from the trusted release environment. Keep runtime bindings on Pages. Do not pass private API credentials to Vite.

```sh
set -eu
test "$(git rev-parse HEAD)" = "$APPROVED_SHA"
test -z "$(git status --porcelain)"
test "$VITE_API_URL" = https://trimtime-api-staging.onrender.com
test "$VITE_AUTH_SAME_ORIGIN" = true
test -n "$VITE_MSG91_WIDGET_TOKEN"
test -f 'functions/api/auth/[action].js'
npm ci
npm run build
wrangler pages deploy web/dist --project-name=trimtime --branch=trimtime-clean-deploy --commit-hash="$APPROVED_SHA"
```

   Confirm the upload includes the Pages Function and the active deployments show the reviewed SHA. Keep traffic held until authentication checks pass.

5. Confirm same-origin POST /api/auth/refresh returns JSON 401 when signed out. Check that direct Render auth requests without the proxy proof are rejected. Only after live-test approval, verify two authorized phones, an authorized inbox, CAPTCHA, resend, wrong and expired codes, login across a restart, email-to-mobile linking, collisions, booking, queue operations, all roles, logout and Back. Monitor provider cost and service errors without logging identifiers or proofs.

## Release verification and rollback

1. Record the previous Pages deployment ID, Render revision and secret-manager versions. Keep the email Worker unchanged. After approval, validate the matched release on the existing hosts while traffic is restricted. Avoid a mixed-version window because the new API requires the proxy.
2. Confirm API health and verified PostgreSQL connectivity. In a fresh browser confirm that the same-origin refresh route returns JSON and 401 without a cookie. An HTML response indicates missing function routing. Check browser cookie flags without copying values.
3. Test two authorized +91 mobile numbers, differently formatted repeats, verified existing users of each role, wrong, expired and reused codes, cooldown, logout, Back, concurrent tabs, lost connectivity and restoration on physical Safari, Android and installed PWAs. Test unauthorized role selection and branch access. Verify provider failure and throttling in isolation without deliberately exhausting live quotas.
4. With authorized test accounts, confirm CAPTCHA precedes send, a new CAPTCHA and separate send after 30 seconds on each channel, both retry limits, rejection after five minutes on the same reservation, rejection of the earlier code on a fresh request before minute 15, rejection after provider expiry and single redemption. Confirm email-only accounts are blocked from appointments and queues until an unused mobile is verified. Verify correct account restoration, four workspaces and cost counters. Release only after both SMS recipients, applicable provider and DLT requirements, real cookie persistence, branch isolation, monitoring and rollback have been independently confirmed.
5. If login or delivery fails, pause new sends and select the recorded successful Render deployment in Events and restore its compatible settings, then use Pages → Deployments → All deployments → prior production deployment → Rollback to this deployment. Verify both versions again. Use the existing email setup only in staging. Never route public customers to a developer inbox or enable development auth. Leave the additive table, identity rows and migration ledger intact. An older version may lack email login. Keep signup paused until identity compatibility is confirmed. Do not drop data or run down migrations. A domain change may require new sign-in. Confirm health, account access, logout and request counts again.

## Local verification record

Base revision `cc383bb` on `trimtime-clean-deploy`. Changes remain uncommitted. Public health and frontend assets were checked. Dashboard values and the hosted ledger were not independently inspected.

- `npm run build` passed with the staging API URL and same-origin auth enabled. A targeted scan found no provider keys, database connection strings, development OTP accessor or development-code label in the generated client.
- The migration runner applied 014 once across two runs against a fresh test schema in the existing local QA PostgreSQL database. All 94 tests passed with zero skips. Never point the suite at shared data.
- Production-mode local WebKit and Chromium used HTTPS, a locally executed Pages handler, real Express endpoints, TLS-verified local PostgreSQL and the official Widget SDK with simulated hCaptcha and intercepted server-side MSG91 transport. Both passed two distinct signups, formatted recipient handling, duplicate submission protection, OTP paste and simulated autofill, existing profile retrieval, page reload, full browser restart with a persistent test profile, a temporary outage and retry, simultaneous tabs, access expiry, renewal, absolute expiry, logout across tabs and Back. Direct auth requests without proxy proof and foreign origins were rejected.
- The tests also covered invalid phone formats, conflicting legacy identifiers, wrong, expired, exhausted and reused codes, provider downtime, IP and phone limits, session family isolation, role and branch authorization, scheduling, queue and booking operations. Existing map and Explore source changes were preserved.
- Mobile Chromium fixtures passed 28 auth layout checks across seven viewport sizes, 16 primary Back checks, 20 nested returns and nine map scenarios. These are representative regressions, not a new visual certification of every screen.
- npm audit reported no known advisories. A separate production build included random private canaries in the build environment and none appeared in its static assets. The public Widget binding was present. WebKit and Chromium used an intercepted SDK and simulated hCaptcha. Authentication tests did not use real delivery, live CAPTCHA, physical devices or hosted infrastructure. Public HTTP checks were limited to frontend assets and API health.

### Changed files for this authentication release

| Area | Paths |
|---|---|
| API | `api/auth.js`, `api/config.js`, `api/otp-providers.js`, `api/widget.js`, `api/server.js` |
| Same-origin route | `functions/api/auth/[action].js` |
| Frontend | `web/src/api.js`, `web/src/widget.js`, `web/src/main.jsx`, `web/src/components/SignIn.jsx` |
| Tests | `api/test/widget.test.js`, `api/test/auth.test.js`, `api/test/auth-proxy.test.js`, `api/test/config.test.js`, `api/test/otp-providers.test.js` |
| Instructions | `AUTH_ROLLOUT.md`, `PRODUCTION_DEPLOYMENT.md`, `README.md`, `SECURITY_AUDIT.md` |

Earlier Map changes remain preserved. This release also touches Workspaces.jsx and styles.css for mobile verification and CAPTCHA. The new API files include api/email-login.js and api/migrations/014_verified_email_logins.sql.

## Dedicated Super Admin sign-in (migration 030)

Only the PostgreSQL API needs `ADMIN_MFA_KEY`. Use a unique 32-byte random value encoded as standard padded Base64 (44 characters, no whitespace). Generate it privately in a secret manager or with `openssl rand -base64 32` in a trusted, unrecorded terminal. Set it as a Render backend secret shared by all API instances. Never use a Vite variable, Pages configuration, a session signing key, or a committed file. Keep a separate protected backup. Missing or malformed keys disable administrator authentication. A different key cannot decrypt enrolled secrets. Do not rotate it without a reviewed re-encryption or re-enrollment procedure.

### Release sequence after production approval

1. Keep automatic deployments off. Check out the reviewed SHA and run `npm ci` from the repository root. Verify the target Neon project, production branch and database. Take and verify a fresh backup. Compare schema_migrations against api/migrations, excluding down scripts. Stop unless 030_admin_mfa.sql is the only pending migration.
2. In a trusted release job with the production DATABASE_URL injected privately, run `(cd api && NODE_ENV=production TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS=true node migrate.js)`. The runner applies all pending migrations. Keep the opt-in scoped to that process.
3. Verify the migration history entry, admin_mfa table and auth_sessions.admin_mfa_at column before switching API traffic. The API reads that column for ordinary sessions too.
4. Configure ADMIN_MFA_KEY on Render and release the reviewed API revision. Keep existing signing, proxy, OTP, payment and database settings. Verify health and normal sign-ins. Existing administrator sessions lack MFA proof and must sign in again.
5. Publish the same SHA on Pages with the existing web build and functions/api/auth/[action].js. Keep the existing API origin and proxy secrets. Verify /#/admin-login loads and the proxy forwards admin-login, admin-verify and admin-recover.
6. Only with separate authorization, independently verify the dedicated identity and check for conflicts. A trusted operator must provision a new admin privately with an Argon2id password digest and an expiring activation digest in admin_mfa. Deliver the random activation code separately from the initial password. Never use test fixtures in production. There is no public registration or production provisioning command in this release.
7. Use First-time setup, scan the private QR, verify the authenticator code and store the eight single-use recovery codes offline. Check dashboard access, logout and a fresh login. Recovery requires both an unused recovery code and a fresh TOTP. Loss of the authenticator requires separate identity review.
8. On failure, pause rollout and retain the additive schema. Do not restore a pre-MFA authentication path for privileged users. The manual down script refuses rollback while any super_admin or admin_mfa row exists. Never remove identities to defeat this guard.
