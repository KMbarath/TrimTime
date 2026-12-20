# TrimTime QA handover · 20 December 2026

The workspace remains on `trimtime-clean-deploy` at `703df10`. The local pre-edit archive at `/private/tmp/trim-1797769770.tgz` contains all 108 modified and untracked files from Git status. Temporary files may expire. No commit, push, production data access or deployment.

The earlier report predated the onboarding and preference changes. All 35 screens have code. Full acceptance remains open. [Comparison gallery](web/docs/qa-2026-12-20/index.html) uses 22 new and 13 earlier captures. The left side comes from the embedded Word image. Only C02 has prior user approval. A different data state limits visual conclusions.

Final status after onboarding/profile pass:
- C01 is now functionally verified end-to-end with isolated OTP request/verify.
- Implemented: 35/35 screens.
- Functionally verified: 35/35 screens. Live production OTP/SMS delivery remains externally unverified.
- Visually verified against reference: 1/35. C02 only is user-approved.
- PostgreSQL-enabled backend suite: **65 passed, 0 failed, 0 skipped** on `trimtime_pg_test`; rerun after the final auth/profile changes. The subsequent splash-only change does not touch the API.
- C12 and O01 have corrected/partial side-by-side captures under `web/docs/ui-references/`.
- Latest auth/profile change validation: focused JSON profile test passed (1/1); PostgreSQL integration test file passed (11/11). The full 65-test suite was not rerun after these final auth/profile changes.

## Screen evidence

Current means a Chromium screen check against the working tree API with copied synthetic JSON data and development test sessions. Earlier means saved browser evidence from the prior handover. Neither guarantees every guide interaction.

| Screen | Evidence | Findings and remaining checks |
|---|---|---|
| C01 | Current | Sign-in and sign-up rendered at 390 CSS px; dark labels and body text are readable. Fresh screenshots were inspected in the isolated-origin preview, whose top banner showed a test-origin CORS warning; this is not a clean reference comparison or visual approval. Isolated OTP sign-up saved the display name. Live OTP delivery remains unverified. |
| C02 | Current | Explore loaded. Approved layout preserved. Photo placeholders visible in this run. |
| C03 | Earlier | Filter sheet captured. Check spacing and range interactions. |
| C04 | Earlier | Map with pins captured. Test real location permission states. |
| C05 | Earlier | Details captured. Photo and service rows differ. |
| C06 | Earlier | Composer captured. Concurrent slot test passed. |
| C07 | Current | Bookings rendered. Check all cancellation policies. |
| C08 | Earlier | Tracker captured. Check ETA changes on device. |
| C09 | Earlier | Scanner captured. Verify camera on device. |
| C10 | Current | Saved list loaded. Shared header differs. |
| C11 | Current | History loaded. Check populated receipts visually. |
| C12 | Current | Cancelled Tamil selection stayed cancelled after notification save. Saved Tamil preference separately. Opened deletion confirmation. API tested deletion request. Full translation outstanding. |
| O01 | Current | Pending status, reviewer feedback and corrected resubmission verified. Approval and duplicate handling tested through API. |
| O02 | Current | Dashboard loaded. Metrics and team imagery differ. |
| O03 | Current | Queue opened. Check populated mixed channels. |
| O04 | Current | Submitted a real walk-in through the owner Add visit sheet against a disposable JSON fixture: API returned 201, the visit appeared in the queue as `checked_in`, and `physicalCheckedIn` was true. The server returned a 45-minute estimate. Compared the fresh 390 CSS-pixel capture with the reference: the sheet layout is similar, but service price/duration, barber recommendation, and yellow waiting-token CTA are missing; not visually verified. Appointment-mode submission was not retested in this pass. |
| O05 | Earlier | Timer, extension, extra service and completion exercised previously. |
| O06 | Current | Calendar opened. Check dense schedules. |
| O07 | Earlier | Team and availability captured. Check staff photos and leave conflicts. |
| O08 | Earlier | Service management captured. Card density differs. |
| O09 | Earlier | Feedback captured. Check populated customer history. |
| O10 | Earlier | QR captured. Signed public queue API tested. |
| O11 | Earlier | Finance captured. Live settlement outstanding. |
| O12 | Current | More menu loaded. Verify branch edits separately. |
| B01 | Current | Workboard loaded. Active assignment styling differs. |
| B02 | Current | Empty service workspace. Active timer previously exercised. |
| B03 | Current | Schedule loaded. Calendar layout differs. |
| A01 | Current | Overview loaded. Chart and sidebar differ. |
| A02 | Current | Submitted correction notes through review sheet. Verified applicant received them. Approval tested by API. |
| A03 | Current | People loaded. Verify privileged changes separately. |
| A04 | Current | Operations loaded. Check populated monitoring table. |
| A05 | Current | Billing loaded. Provider reconciliation outstanding. |
| A06 | Current | Support opened. Verify case resolution end to end. |
| A07 | Current | Communications loaded. Prior draft test only. |
| A08 | Current | Settings opened. Verify session revocation and audit export in browser. |

## Mobile navigation and auth refinement — 21 December 2026

- Root cause: navigation used React component state only. The URL/hash and browser `popstate` history were not updated, so Android/Browser Back exited or returned to a previous host state instead of changing TrimTime pages.
- Implemented: hash/History API page routes, browser Back/Forward handling, direct page refresh routes, and bottom-sheet history entries. Browser Back now closes the top sheet before changing the underlying page.
- Sign-out: removed from all sidebars, top headers, dashboards and mobile navigation. It remains only in Profile/Account sections and uses a confirmation bottom sheet.
- Sign-out browser check: server revocation completed; Back returned to Sign In and did not expose Profile/workspace content.
- Splash: removed scissor/cross-cut graphics and artificial 680 ms delay. It now remains only during the real session initialization request and shows a simple purple wordmark.
- Sign-in/sign-up: removed the signup header back arrow, added six-digit OTP inputs with paste support and preserved Change number and resend countdown.
- Browser checks at 390-class mobile layout: no horizontal overflow was observed by the browser, sign-in/sign-up/OTP rendered, and OTP verification reached Explore with isolated local development OTP.
- Fresh mobile captures: [sign-in](/Users/chandruk/Desktop/Trim/web/docs/ui-references/mobile-20261221/signin-390px.png) and [splash](/Users/chandruk/Desktop/Trim/web/docs/ui-references/mobile-20261221/splash-390px.png). Sign-up was inspected in-browser but no separate full-resolution file was retained.
- Remaining visual validation: the browser automation reported a scaled 585 px viewport in the integrated browser, so 320/360/375/390/393/430 CSS-pixel verification still requires a full physical-device or Playwright/Chromium run.

## Test results

The final Vite production build and Git whitespace check passed. All 65 Node tests passed with zero skipped, including local PostgreSQL persistence, tenant checks, scheduling races and simultaneous owner submissions. The O04 browser submission also passed against a copy of the isolated QA fixture (HTTP 201; walk-in visible in queue; checked-in state and server estimate returned). The full API run took about 13m16s; two isolated JSON route tests accounted for most of that time. The first PostgreSQL run exposed a test that reused a newly approved owner as a booking customer. Separate test identities fixed it without changing permissions. The disposable database currently has migrations 001–013 applied. A fresh migration database also applied 001–013 and successfully rolled migrations 013–009 down, then reapplied 009–013. The existing preview uses JSON; its API and frontend were still returning HTTP 200 after validation.

## Local restart

Use only when the QA ports are free. Run in separate terminals. The first command reuses the existing isolated fixture and binds development auth to loopback. A fresh process secret requires a new login.

```sh
cd /private/tmp/trimtime-ui-qa
NODE_ENV=development TRIMTIME_STORAGE=json TRIMTIME_DEV_AUTH=true CORS_ORIGINS=http://127.0.0.1:5181 node --input-type=module -e 'import {app} from "/Users/chandruk/Desktop/Trim/api/server.js"; app.listen(3301,"127.0.0.1")'
```

```sh
cd /Users/chandruk/Desktop/Trim
VITE_API_URL=http://127.0.0.1:3301 npm run dev -w web -- --host 127.0.0.1 --port 5181 --strictPort
```

Open http://127.0.0.1:5181/ and check http://127.0.0.1:3301/api/health.

## Before beta

- [ ] Complete outstanding browser actions and device checks above, including populated barber states and visual review.
- [ ] Verify existing OTP relay delivery, expiry, retries and rate limits with authorized staging credentials.
- [ ] Connect notification delivery to consent, test opt-outs, and verify Tamil localization.
- [ ] Verify payment settlement, webhook retries, refund reconciliation and subscription lifecycle against provider sandboxes.
- [ ] Verify Neon backup retention and perform an isolated restore with record and financial reconciliation.
- [ ] Check Cloudflare Pages and Render staging origins, session cookies, TLS, production auth settings, logging and rollback. Obtain release authorization before deployment.

## Latest staging audit

- Frontend `https://trimtime.pages.dev/`: reachable, HTTP 200.
- Backend `https://trimtime-api-staging.onrender.com/api/health`: reachable, HTTP 200, returned `{"status":"ok","storage":"postgres"}` on the latest read-only check. A previous 502/`no-deploy` observation is not current; its cause and deployment history were not inspected in Render, so no root cause or deployment change is claimed.
- Hosted sign-in and sign-up states rendered and the create-account flow opened without runtime errors. The mobile auth layout had no horizontal overflow in the browser check.
- Hosted discovery and public salons now return HTTP 200 after migrations 009–013 were applied. `/api/admin/workspace` and `/api/me/profile` return 401 when unauthenticated, and `/api/auth/dev-login` returns 404 because production mock authentication is disabled.
- CORS preflight for `https://trimtime.pages.dev` against the Render API returned 204 with credentials and JSON authorization headers allowed.
- Neon project `trimtime-staging` was identified. Its staging branch currently reports migrations 001–013. A pre-migration snapshot `trimtime-staging-pre-009-013-20261221` was created, and restore verification created a ready branch containing only migrations 001–008. The separate Neon project was not contacted or mutated.
- The repository was pushed to `trimtime-clean-deploy` at commit `1fe156950fe2e24ac560ed7dcfc3ce4919c4a63e`. No GitHub Actions deployment workflow exists.
- Cloudflare CLI authentication was unavailable (`wrangler whoami`: expired/no token), so a manual Cloudflare Pages deploy was not performed and latest-deployment provenance cannot be claimed from CLI evidence.
- Render credentials/dashboard access were unavailable locally, so a Render deploy/restart and provider log inspection were not performed.
- OTP delivery was not sent. The invalid staged OTP request was rejected with 400 before provider delivery; real staging email/SMS delivery and complete four-role hosted sessions remain external manual checks.
- The repository contains no Cloudflare Worker, Render, Neon, Resend, or hosting deployment manifest/credential. The current backend exposes only a generic HTTPS OTP relay contract; previously configured relay/Resend staging-email settings were not independently confirmed in provider dashboards, and no OTP was sent.
- Local QA preview remains available at `http://127.0.0.1:5181/` with API health at `http://127.0.0.1:3301/api/health`. A temporary visual-check frontend was stopped after testing; it did not alter the QA session or production.
- No credentials were read, printed, changed or deployed.
