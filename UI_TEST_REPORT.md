# TrimTime UI test report

Updated: 2026-12-19

## Result

The responsive, role-aware UI is integrated with the existing APIs for the supported workflows. This does not complete every screen in the master UI specification and is not production-readiness evidence.

## Automated verification

- `npm run build -w web` — passed after discovery, owner navigation, and filter-facet changes.
- `npm run test -w api` — 43 passed, 0 failed, 1 PostgreSQL test skipped because no database URL was configured for that run. Includes new discovery helper and JSON API route tests.
- `cd api && NODE_ENV=test TRIMTIME_PG_TEST_URL=postgres:///trimtime_pg_test node --test --test-concurrency=1 test/postgres.test.js` — 9 passed, 0 failed against the verified local disposable PostgreSQL database. Includes discovery coordinates, owner branch-pin persistence, tenant isolation, saved-salon writes, and existing concurrency operations.
- Migration 010 apply, down, and reapply — passed against `trimtime_pg_test`; no production database was configured or contacted.
- Focused discovery unit tests — 4 passed, 0 failed.
- `git diff --check` — passed.
- The source JSON and the preproduction snapshot still match SHA-256 `da2bb7930d5222a3fa1d0b8c51e42085417ff289bcb9427636ff0b918b432e56`.

## Browser verification

Manual checks used the isolated development API dataset at `/tmp/trimtime-ui-test-api`; no production account, database, or JSON source was used.

- Customer OTP sign-in, salon discovery, appointment request, appointment listing, and cancellation succeeded against the local API.
- Customer walk-in enrollment appeared as `waiting` in the visit list; cancellation removed it from active visits.
- The UI did not invent a wait estimate when the API did not supply one.
- Previous local checks also verified owner walk-in creation, barber assignment, service start/completion, policy update, and the Super Admin aggregate overview.
- Responsive overflow scan on the customer discovery page: no horizontal overflow at 321px, 768px, or 1440px CSS viewport widths. Customer views were also visually checked at 375px and desktop widths.

Development OTP codes and local test accounts were used only in the isolated development environment. This does not verify delivery by a real OTP provider.

### Milestone 2 discovery/maps batch

- Used a temporary JSON fixture and a dedicated local API port; no production records or source JSON were used.
- Customer sign-in, branch discovery, map/list rendering, real-coordinate marker selection, branch preview, visible-map search, manually selected map location, distance display, filter facets, and a price/category filter returning no matching branch were exercised.
- Saved-salon state appeared in the Saved tab after an actual API write.
- Owner sign-in showed exactly four primary destinations (Dashboard, Queue, Bookings, More); More navigated to existing secondary tools. Selecting and saving a branch pin returned success and refreshed the saved coordinates.
- OpenStreetMap tile rendering and attribution were visually confirmed. Directions rendered a Google Maps URL with the branch coordinates.
- Responsive viewport scan reported no horizontal document/body overflow at 375px, 768px, 1023px, and 1440px CSS widths.
- Browser geolocation was unavailable in the test browser and displayed its fallback; the explicit permission-denied UI path was separately exercised with a browser geolocation-denial stub. A successful live location permission grant remains unverified.

### Owner payments and customer receipts

- Complete API suite with disposable PostgreSQL enabled: **60 passed, 0 failed, 0 skipped** from an isolated test working directory; JSON source was not used for test persistence.
- PostgreSQL payment coverage verifies one winner under concurrent duplicate submissions, completed-visit-only behavior, method/amount validation, actor audit evidence, salon authorization, and branch-scoped reads.
- Frontend production build, backend syntax checks, and `git diff --check` passed.
- Browser verification used temporary JSON storage under `/tmp/trimtime-ui-payment`: owner OTP sign-in, More > Reports, cash entry against a completed guest visit, persisted `paid` state after the API refresh, and confirmation text were verified. The UI explicitly states that a manually recorded UPI transfer is not provider-verified.
- Source JSON hash after test cleanup matches the known backup: `da2bb7930d5222a3fa1d0b8c51e42085417ff289bcb9427636ff0b918b432e56`.

### Owner branch and opening-hours batch

- Complete backend suite with isolated JSON storage and disposable PostgreSQL: **61 passed, 0 failed, 0 skipped**.
- The separate payment migration 011 down/up round trip was verified against the disposable database; branch repository transactions, tenant authorization, audit logging, and the full frontend production build also passed.
- Added branch selection, creation/editing, branch map-pin targeting, and weekly opening-hours editing in the existing owner locations screen; no new primary navigation item or screen was added.
- Branch-specific hours now override salon-wide hours for discovery and live appointment availability; closed configured days produce no slots in both JSON and PostgreSQL test paths.
- Browser interaction for branch editing could not be completed safely: the available Safari window was on a different local TrimTime session/port and could not be brought forward. UI behavior is therefore **implemented but browser-unverified**; do not treat the successful build/API tests as browser evidence.
- Branch API and migration tests used only disposable local data. The tracked JSON source and its preproduction snapshot remain checksum-identical.

### C02 Customer Explore visual-redesign checkpoint

- Extracted and named all 35 embedded guide images under `web/docs/ui-references/`; visually inspected the complete reference contact sheet and C02 at full size.
- Updated only the existing Customer Explore presentation: compact header/intro, search/filter controls, category chips, salon-card proportions, status/rating/price facts, booking/map actions, and five-tab navigation. No new screen or backend behavior was added.
- Captured the populated page in a real browser at a 390×844 CSS viewport. The screenshot is 520×1126 device pixels (DPR 1.333): `web/docs/ui-references/C02-implementation-390x844.png`. Side-by-side comparison: `web/docs/ui-references/C02-comparison.png`.
- At 390×844 CSS, browser checks confirmed five customer tabs, four visible service chips, ten populated listings and markers, the marker preview and directions, location search, filters, map/list switching, and saved-salon persistence. The temporary saved state was removed after testing.
- The isolated PostgreSQL preview uses synthetic non-production salon data with coordinates, services, schedules, ratings and Pexels photos. No source JSON, production database, or production records were changed.
- Remaining visible differences from C02: the signed-in user has an initial rather than the reference portrait; the selected location text truncates in the header; the licensed preview photos differ from the reference imagery; and the live list contains more results than the two shown in the reference. These are documented for review, not treated as accepted.
- The dedicated preview database and synthetic data were not used as production data. No migration or backend change was made for this C02 pass.
- Latest `npm run build -w web` and `git diff --check` passed. C02 visual status is **approved by the user**; proceed only to reusable design-system extraction and adjacent discovery screens.

### C02 shared design-system continuation

- Extracted approved C02 design tokens into CSS variables: Electric Blue `#245CFF`, Purple `#9D4EDD`, Yellow `#FFDD00`, Midnight Navy `#1B1B3A`, Pink `#F72585`, and Soft White `#F2F2F2`.
- Added sorting to C03 discovery filters: nearest, highest rating, lowest price, and shortest wait.
- Reused C02 rounded filter-sheet, card, and map-preview component treatments for adjacent discovery surfaces.
- Browser-verified C03 at 390×844: rating, maximum wait, open-now, sorting, apply, and reset interaction state; reset stays open and restores defaults. Applying the selected supported filters closed the sheet with no discovery API error.
- Radius controls are disabled with an explanatory location prerequisite until coordinates are selected; this avoids submitting a request rejected by the discovery contract.
- Captured the actual C03 browser screenshot and [side-by-side comparison](./web/docs/ui-references/C03-comparison.png). The image identifies visual differences; it is not evidence of C03 approval.
- Physical swipe dismissal is not verified: the available browser automation could not reliably map pointer coordinates at the configured viewport/DPR. It must be retested with physical or correctly scaled pointer input.
- The prior C04 390×844 browser run verified ten coordinate-backed markers, tapping a marker to change the salon preview, directions, search-this-area, OpenStreetMap attribution, and the five-tab navigation. A later card metadata/C05 update was not recaptured.
- The existing C04 screenshot is stale relative to the latest address/open-state preview changes. Its stale comparison was removed; fresh browser capture and comparison are still required.
- C05 details implementation builds, but no browser run or screenshot is available. Repeated local mock-OTP attempts reached HTTP 429, preventing a fresh authenticated preview session.
- Frontend production build passed after the shared-token and discovery-sort changes.
- C03 remains visually unapproved, physical swipe is unverified, and C04/C05 need fresh browser screenshots and comparisons. C02 remains the only user-approved visual screen.

## Remaining UI/API limitations

The screen inventory and API integration matrix track partial and blocked screens. Important missing or insufficient API contracts include address geocoding, customer profile/settings, barber self-service scheduling, revenue analytics, payment-provider processing/refunds, moderation, and most Super Admin controls. The UI leaves these unavailable rather than simulating success or inventing records.

See [UI_SCREEN_INVENTORY.md](./UI_SCREEN_INVENTORY.md) and [API_INTEGRATION_MATRIX.md](./API_INTEGRATION_MATRIX.md) for the full list. Production OTP delivery, production data migration, automated provider backups, and production restore evidence remain separate deployment blockers documented in [PROGRESS_REPORT.md](./PROGRESS_REPORT.md).

### Customer screens C10–C12 continuation

- C10 now searches saved salons through the existing discovery API, applies the reusable discovery-filter sheet to live branch results, shows only returned photo/rating/wait/price/location data, and preserves API-backed save/remove and booking actions.
- Browser verification used the existing isolated QA customer and salon. The QA account saved Blue Chair Studio, the Saved page refreshed with real discovery details, a matching search retained the card, a non-matching search showed the empty state, and the filter sheet opened. The saved row is QA-only; no production data was used.
- C11 now has Completed, Cancelled, and No-show tabs. Browser verification exercised all three states and opened a review form for an actual completed QA visit. No review was submitted because doing so would create unverified customer feedback. The existing verified-review API tests remain the submission evidence; fixture history currently lacks dates/paid receipts for most rows.
- C12 now reads and updates the authenticated customer's display name through `GET/PATCH /api/me/profile`, using existing `user_profiles` storage in PostgreSQL and `userProfiles` in development JSON. The phone remains OTP-protected. Browser verification saved the same existing QA display name and received the server success response. The support/privacy composer was opened, but no support request was fabricated or submitted.
- Captured actual browser screenshots for C10, C11, and C12 at the mobile viewport; the C10 and C12 layouts were compared with their reference images. Screenshots are attached in the implementation conversation. C10–C12 remain partial visual comparisons, not user-approved or counted as visually verified.
- No migration or production data change. `api/test/profile.test.js` passed **1/1**, including display-name validation, persistence, and super-admin denial. Frontend build and `git diff --check` passed after the C10–C12 implementation.
- Remaining C12 limitations: notification preferences/delivery, app localization, and self-service data export/deletion are not implemented. Privacy requests are sent to support only.

### Salon Owner O02 dashboard continuation

- At 390×844, an isolated owner session rendered recorded payments, visit count, live queue, actual open/closed state, and available barber count for the selected QA salon.
- Verified Add walk-in navigates to the live queue intake and Bookings navigates to the appointment workflow. No write was submitted. On The Way entries are excluded from the physically-arrived queue preview.
- The actual dashboard screenshot was captured in the conversation and manually compared with `web/docs/ui-references/O02-Owner-dashboard.png`. Comparison is partial, not visually verified: the shared app shell/header differs, the screen has no QR action or reference staff photography, and the QA dataset is less populated.
- Frontend production build, whitespace validation, `http://127.0.0.1:5181/` HTTP 200, and isolated API health returned `{"status":"ok","storage":"json"}`. No backend changes, migrations, production data, or deployment were involved.

### Salon Owner O05 visit operations and timer

- At 390×844, the isolated owner queue opened the O05 visit-operation sheet for a real Haircut visit.
- The server-recorded `startedAt` timestamp drove the elapsed timer. The UI showed 30 minutes initially, then 45 minutes after a real 15-minute extension and 60 minutes after adding Beard trim. The current total changed from ₹290 to ₹450.
- Browser-tested assignment, Start service, Open visit, duration extension, additional service, and Complete visit. The visit completed and disappeared from the active queue.
- The actual browser capture and reference comparison are partial: the shared app header and local QA data differ from the reference. No production data or provider was used.
- Frontend production build and `git diff --check` passed after the O05 change.

### O01 owner onboarding and C12 profile finalization

- O01 customer application form rendered at 390×844 and accepted business, address, contact and photo fields. Map tile loading is provider-dependent; the API requires a valid map coordinate.
- API submission/approval was exercised against isolated JSON and disposable PostgreSQL: pending application, customer-denied approval, Super Admin approval, salon/branch/member creation, and owner role promotion.
- C12 rendered at 390×844. Tamil preference selection and notification-preference save returned server success. Privacy & account opened; confirmed account deletion request created a support record and showed success.
- `npm run build -w web`: passed after locale/provider wiring.
- PostgreSQL-enabled API suite: **65 passed, 0 failed, 0 skipped** with `TRIMTIME_PG_TEST_URL=postgres:///trimtime_pg_test`.
- C12 and O01 final side-by-side comparisons are available; neither is marked visually verified or user-approved.

### C01 authentication finalization

- Refined sign-in and added the matching sign-up state: purple brand hero, rounded controls, yellow primary action, OTP verification step and readable dark labels/body text.
- Browser-tested OTP sign-in with an isolated development-only test account and code; no real SMS was sent.
- Browser-tested sign-up end to end using an isolated development account: requested and verified OTP, saved the entered display name, and confirmed the signed-in customer profile. No real SMS was sent.
- Added optional email persistence through the existing customer profile endpoint, with validation and duplicate-email conflict handling. Focused JSON profile tests passed (1/1); PostgreSQL integration tests passed (11/11), including profile email persistence and duplicate-email rejection.
- Real provider SMS delivery was not attempted. OTP provider credentials and staging delivery remain external blockers.
- Repeated the regular browser click flow with a second isolated development-only test account; verification opened Explore and the resend countdown changed from 24 seconds to 23 seconds. No real SMS was sent.
- The current sign-in/sign-up screens were visually inspected in the browser at 390×844. The existing comparison image predates the new sign-up state and needs refreshing before marking C01 visually verified; C01 is not user-approved.

### Remaining owner, barber, and Super Admin workspaces

- Owner O03/O04/O06–O12 were exercised in the isolated browser. O03 queue controls, O04 appointment form, O06 day/list calendar, O07 schedule, O08 category/service management, O09 customer/review records, O10 signed QR/public queue, O11 reports/transactions, and O12 branch settings were all reached.
- Barber B01–B03 were exercised. The barber workboard loaded the assigned `O05` visit, opened the server-timestamp timer, added Beard trim, completed the visit, and loaded the personal schedule/availability form.
- Super Admin A01–A08 were exercised. Overview, salons, people, operations, billing, support, communications, and settings loaded. A notification draft was created through the real API and appeared in the notice list.
- Actual 390×844 captures were saved for O03, O06, O07, O08, O09, O10, and O11. Visual comparisons remain partial and unapproved; the shared app shell, local QA data, and reference-specific imagery differ.
- Focused API test `admin-public-barber.test.js`: 1 passed, 0 failed. It verifies public signed queue tokens, public queue output, barber self-profile/schedule authorization, category creation, admin workspace access, and role denial.
- Full API suite before the focused test: 53 passed, 0 failed, 1 PostgreSQL test skipped because no test database URL was configured.
- Frontend production build and `git diff --check` passed. The isolated API and web preview remained healthy. No production data or deployment was used.
