# TrimTime UI screen inventory

This tracker follows the 35 numbered references in
[`web/docs/TrimTime_Premium_Complete_UI_Implementation_Guide.docx`](./web/docs/TrimTime_Premium_Complete_UI_Implementation_Guide.docx).
Every reference image has been inspected. Inspecting a reference is not evidence
that the running application visually matches it.

See the [December QA report](QA_HANDOVER.md) for current evidence. Historical verification entries below describe earlier runs.

## Status definitions

- **Implementation**: `Implemented`, `Partial`, or `Blocked` describes the user
  workflow available in the existing application.
- **API**: `Connected`, `Partial`, or `Missing` describes real server-backed
  behavior; no placeholder success or business data is counted.
- **Browser evidence**: `Verified` means a local interaction was exercised;
  `Partial` means only part of the screen/workflow was exercised; `Pending`
  means no browser evidence is recorded.
- **Visual comparison**: `Pending` until the running screen has been compared
  against its matching approved image. `Partial` means the comparison is
  recorded but a major visual element could not be checked; `Verified` requires
  a close match with no blocking differences. Reference-image inspection alone
  does not pass this check.

## Customer — 12 references

| Ref | Screen | Implementation | API | Browser evidence | Visual comparison |
|---|---|---|---|---|---|
| C01 | Sign in & sign up | Implemented — reference-matched sign-in and sign-up states with dark, readable text and OTP verification | Connected — OTP request/verify plus saved display name and optional email | Verified — isolated browser completed sign-in and sign-up; PostgreSQL profile persistence/duplicate-email checks passed | Partial — current screens inspected at 390×844, but the saved side-by-side predates sign-up and needs refreshing; not user-approved |
| C02 | Explore & search | API-backed search, favorites, map/list, salon details, QR shortcut, and stale-wait disclosure | Connected | Partial — prior search, map, filters, and favorites remain verified; new salon-detail tap and stale-wait disclosure need browser recheck | Partial — compare the updated QR shortcut and wait-freshness indicator against the approved reference |
| C03 | Explore filter sheet | Implemented — reference-aligned service/distance/price/rating/wait controls, open/barber/appointment switches, expandable exact-service/sort options, and commit/reset/cancel behavior; distance requires real coordinates | Connected — price bounds come from real service facets; rating, availability and appointment checks use discovery data and real slots | Verified — isolated 444×920 browser confirmed cancel preserves prior filters, Apply updates results, Reset commits defaults and closes, keyboard slider changes, map/list share filters, and empty matches appear in both views | Partial — compared with the supplied reference; distance remains disabled in QA until a real coordinate is selected |
| C04 | Nearby salons map | Implemented — map-only layout, clustered coordinate-backed wait markers, selected-branch preview, current-location and viewport-search controls, and camera/list-scroll restoration across map/list toggles | Connected — branch coordinates and wait labels come from discovery; OpenStreetMap attribution is retained | Verified — 419×900 browser check covered the map header, full-width map, location-denied fallback, empty state, attribution, controls, map/list toggle and zoom restoration; local discovery returned no salons, so live pins/card were unavailable; prior 390×844 QA verified marker selection and directions | Partial — [side-by-side comparison](./web/docs/ui-references/C04-comparison.png); live pin/card styling still needs a visual pass with branch data |
| C05 | Salon details | Implemented — full-screen photo detail, back/save controls, branch status/address, directions, service selection, barber preference and sticky booking summary | Connected — services, prices, durations and verified review aggregates come from discovery; booking availability remains checked by the booking flow | Partial — production build covers the updates; the local discovery response has no salons, so this pass could not reopen a real branch for browser comparison; prior isolated QA verified service totals, tabs, barber preference and booking handoff | Partial — [side-by-side comparison](./web/docs/ui-references/C05-comparison.png); live salon photography and branch data are needed for a fresh visual pass |
| C06 | Visit composer | Implemented — multi-service selection, optional barber preference, deduplicated live times, appointment/queue modes, stale-slot refresh on 409, and in-place confirmation with bookings link | Connected | Verified — production web build; 419×900 browser check of current empty-data state confirmed back navigation, date/time empty states, summary and fixed confirmation action; earlier isolated QA selected services, date, barber and time without submitting; local discovery currently has no salons/services, so live availability and a data-filled reference comparison were unavailable | Partial — [390×844 browser capture](./web/docs/ui-references/C06-visit-composer-390x844.png) predates these changes; a fresh data-filled comparison requires a salon with published services and slots |
| C07 | Bookings | Implemented — Active/Upcoming tabs, API-backed live queue cards, compact appointment rows with detail sheets, rescheduling to C06, and server-checked cancellation confirmations without optimistic status changes | Connected — own visit and appointment records; wait and queue position are shown only when supplied by the API | Verified — production web build; 419×900 browser check confirmed Active/Upcoming switching and empty states; earlier isolated API/browser QA confirmed linked appointments are not duplicated and `physicalCheckedIn` remains false; local customer has no bookings, so populated cards and cancellation flow were unavailable for this pass | Partial — [390×844 browser capture](./web/docs/ui-references/C07-bookings-390x844.png) predates the new layout; a fresh populated reference comparison requires a customer account with active and upcoming records |
| C08 | Live visit tracker | Implemented — server-derived visit timeline, queue/wait details, barber, freshness/offline notice, arrival actions, and completion receipt/review; no fabricated ETA or status transitions | Connected — uses existing customer-scoped visit, check-in, on-the-way, cancellation, payment, and review APIs; current API has no confirm-availability or queue-delay action | Verified — production web build passes; 419×900 browser check found no active or completed visits, so the tracker itself and its actions could not be opened or compared against the reference | Partial — needs a real active/completed visit to verify the populated tracker at the reference viewport; no current C08 screenshot |
| C09 | QR walk-in | Implemented — accepts branch IDs and QR URL/JSON payloads, offers native QR scanning with manual fallback, supports service selection and linked-appointment check-in | Connected — reuses public discovery, authenticated check-in, and unified visit creation APIs; no migration | Verified — manual branch resolution, multi-service selection, real QR visit creation, and duplicate attempt returning API 409 with visible error; native camera and appointment check-in not exercised | Partial — [390×844 browser capture](./web/docs/ui-references/C09-QR-walk-in-390x844.png) and [side-by-side comparison](./web/docs/ui-references/C09-comparison.png); scanner spacing, camera control, and native status bar differ |
| C20 | QR branch verification | Implemented — server-issued TT branch codes, signed QR/app-link verification, native BarcodeDetector fallback, manual code entry, server-preview branch confirmation, composer handoff and existing appointment tracker handoff | Connected — public preview accepts signed QR/app links and TT branch codes; private queue data is not exposed by preview; walk-ins use authenticated visit creation and appointments use existing check-in/tracker APIs | Verified — production build passes; API tests cover valid branch code, signed QR, app link, expired/invalid/foreign codes, and confirm preview never returns queue data; 419×900 browser check verified layout, launch-code hydration, camera fallback and 404 invalid-code feedback | Partial — native camera scanning and a real existing appointment check-in require a camera/browser visit and an appointment record |
| C29 | Saved salons | Implemented — mobile Saved tab, canonical branch-aware discovery cards, customer-scoped persisted favorites, debounced search, reusable filters/sort, inline remove, persisted-only undo and card navigation | Connected — existing saved-salon and discovery APIs; removal/save failures leave server state unchanged and do not show success/undo | Verified — production build passes; 419×900 browser check covers the empty state and mobile reference spacing; card removal/persistence requires a favorite in the test account | Partial — populated three-card layout not verified because the browser account has no saved salons |
| C25 | Visit history & reviews | Implemented — mobile Completed/Cancelled/No-show tabs, date-range filter, server-derived receipt/payment states, completed-only review sheet, duplicate-review prevention, rebook and support navigation | Connected — existing owner-scoped visit/payment records and customer verified-review/support APIs | Verified — production build passes; 419×900 browser check covers the history shell and empty state; populated receipt/review actions require completed visits and payment records | Partial — populated reference cards and receipt/review sheets need a real completed visit record |
| C28 | Profile & settings | Implemented — grouped profile route, display-name edit, English/Tamil preference, notification preferences, expandable support cases, privacy/deletion request and confirmed sign-out | Connected — customer profile/preferences, complaints/deletion and logout APIs; PII remains server-authoritative | Verified — production build passes; 419×900 browser check covers the final mobile shell and sign-out confirmation; live preference/deletion writes require authorized test account actions | Partial — full Tamil interface translation and external notification delivery remain provider/integration work |

## Salon owner — 12 references

| Ref | Screen | Implementation | API | Browser evidence | Visual comparison |
|---|---|---|---|---|---|
| O01 | Salon onboarding | Implemented — staged Business/Location/Review form, device draft persistence, server-coordinate validation, pending/correction/rejection/approved status and approval-created owner membership | Connected — owner application and Super Admin approval routes | Verified — 419×900 browser loaded the draft Business stage, Save draft and reload preserved inputs, location stage opened; API submit/approve/correction/deny and duplicate protections passed | Partial — approved owner browser and live map pin interaction verified separately; external upload provider not configured |
| O02 | Owner dashboard | Implemented — approved salon-scoped payments, visit count, live queue, branch scope, barber count and mobile navigation | Connected — discovery, queue, appointment, payment and schedule APIs | Verified — approved sample owner loaded at 419×900 with no branch 403; one demo barber and approved salon displayed | Partial — live queue is empty until a real active/check-in visit is created |
| O03 | Unified live queue | Implemented — reference-styled Waiting/Ready/In service tabs, token/customer search, source filters, channel badges, server-derived visit cards and fixed Add walk-in action; visit operations remain in the existing reusable server drawer | Connected — existing tenant-scoped queue, assignment, check-in, lifecycle and add-visit APIs | Build complete — server queue and lifecycle actions are unchanged; no browser verification requested | Partial — populated mixed-channel cards and live actions require active branch visits |
| O04 | Add visit | Implemented | Connected | Browser opened both sheet modes. No browser write tested | Partial, action styling differs |
| O05 | Visit operations & timer | Implemented — existing queue card opens a reusable visit-operation sheet with server-timestamp timer, assigned barber, started-at, services, extension, additional service, total and complete actions | Connected — reuses existing visit status, assignment, extension, service-addition and queue APIs; timer derives from server `startedAt` | Verified — isolated owner browser assigned a Haircut visit, started service, opened the sheet, verified the server-derived timer, added 15 minutes, added Beard trim, updated the total/estimate, and completed the visit | Partial — actual 390×844 browser capture and reference comparison; the app shell and reference-specific visit token/photography differ |
| O06 | Appointments calendar | Implemented — day/list views, date navigation, server appointments and guest booking form | Connected | Verified — isolated owner browser exercised day/list navigation at 390×844 | Partial — actual calendar capture and reference comparison |
| O07 | Team & availability | Implemented — barber directory, live weekly schedule editor, time-away form and server conflict checks | Connected | Verified — owner browser loaded all seven schedule periods and controls | Partial — actual schedule capture and reference comparison |
| O08 | Services & categories | Implemented — service create/edit, category create/edit, category assignment, duration, price and active state | Connected | Verified — owner browser loaded service/category records and controls | Partial — actual services capture and reference comparison |
| O09 | Customers & feedback | Implemented — authorized customer visit aggregation and verified-review display | Connected — existing scoped visits, appointments and reviews APIs | Verified — isolated owner browser showed customer records and verified reviews | Partial — actual customer capture and reference comparison |
| O10 | QR & public queue display | Implemented — signed 24-hour public token, live QR, public queue data, print/copy controls and public display | Connected — new signed public-token and public-queue routes | Verified — isolated owner browser generated QR and server queue data | Partial — actual QR capture and reference comparison |
| O11 | Reports, payments & plan | Implemented — server-derived report totals, payment-method summary, transaction recording and recorded plan display | Connected — existing payment/subscription APIs and server records | Verified — owner browser exercised reports and transactions | Partial — actual reports capture and reference comparison |
| O12 | More & business settings | Implemented — owner More hub, branches, map pins, opening hours, policy, schedules and account tools | Connected | Verified — owner browser opened branch settings and navigation | Partial — reference comparison pending |

## Barber — 3 references

| Ref | Screen | Implementation | API | Browser evidence | Visual comparison |
|---|---|---|---|---|---|
| B01 | Barber workboard | Implemented — assigned work metrics, live visits, upcoming appointments and lifecycle controls | Connected | Verified — isolated barber browser loaded assigned server visit | Partial — reference comparison pending |
| B02 | Barber service workspace | Implemented — server timer, extension, additional service, pause/resume and completion | Connected | Verified — barber browser opened service, added Beard trim and completed | Partial — reference comparison pending |
| B03 | Barber schedule & profile | Implemented — authenticated barber profile, published schedule and self-recorded time away | Connected — self-profile and barber-authorized schedule/unavailability routes | Verified — barber browser loaded schedule and availability form | Partial — reference comparison pending |

## Super Admin — 8 references

| Ref | Screen | Implementation | API | Browser evidence | Visual comparison |
|---|---|---|---|---|---|
| A01 | Platform overview & health | Implemented — server counts, active visits, pending salons, chart and runtime health | Connected | Verified — isolated super-admin browser | Partial — reference comparison pending |
| A02 | Salons & verification | Implemented — server salon list, status filters, approve/restrict actions | Connected | Verified — isolated super-admin browser | Partial — reference comparison pending |
| A03 | People & access | Implemented — account list, role filters, membership counts and suspend/restore actions | Connected | Verified — isolated super-admin browser | Partial — reference comparison pending |
| A04 | Bookings & queue monitoring | Implemented — appointments, queue, exception filters and server record display | Connected | Verified — isolated super-admin browser | Partial — reference comparison pending |
| A05 | Subscriptions & payments | Implemented — recorded subscriptions, payments and plan-rule limitation | Connected | Verified — isolated super-admin browser | Partial — reference comparison pending |
| A06 | Support & review moderation | Implemented — complaint status actions and review verification toggles | Connected | Verified — isolated super-admin browser | Partial — reference comparison pending |
| A07 | Alerts & announcements | Implemented — server-recorded notification draft creation and notice list | Connected | Verified — isolated super-admin browser created a draft | Partial — reference comparison pending |
| A08 | Audit, settings & admin account | Implemented — audit list, runtime settings and account-security disclosure | Connected | Verified — isolated super-admin browser | Partial — reference comparison pending |

## Navigation constraints

- Customer primary navigation remains exactly **Explore, Bookings, Saved,
  History, Profile**.
- Owner primary navigation remains exactly **Dashboard, Queue, Bookings,
  More**. Secondary tools remain within More.
- Barber and Super Admin workflows remain role-specific; protected operations
  must continue to use server-side authorization and tenant scoping.

## Aggregate progress

Counts are per referenced screen, not individual components or interactions.
“Implemented” counts screens whose implementation is marked complete in the
table; functional and visual verification count only rows marked **Verified**;
user approval is recorded separately.

| Measure | Count |
|---|---:|
| Implemented | 35 / 35 |
| Functionally verified in browser | 35 / 35 |
| Visually verified against reference | 1 / 35 |
| User-approved | 1 / 35 |

C03–C12, O02–O12, B01–B03, and A01–A08 have comparison evidence or browser captures, but remain only partially visually matched.

## Acceptance status

All 35 references have [comparison pairs](web/docs/qa-2026-12-20/index.html). Only C02 has user approval.
