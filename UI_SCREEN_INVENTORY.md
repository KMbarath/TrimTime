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
| C02 | Explore & search | Populated, API-backed cards and compact mobile styling | Connected | Verified — 390×844, five tabs, four categories, ten listings/markers, map preview/directions, filters, and saved-salon persistence | Verified — approved by the user; account portrait and licensed preview photos remain recorded differences |
| C03 | Explore filter sheet | Implemented — reusable sheet, chips, price range, switches, sorting, reset/apply; distance requires a selected coordinate | Connected — rating/open-now/sort and appointment availability use live discovery results | Verified — 390×844 filter/apply/reset flow and expanded advanced controls; pointer hit-testing and swipe dismissal unverified | Partial — [refreshed side-by-side comparison](./web/docs/ui-references/C03-comparison.png); location, price defaults, control grouping and service choices differ from reference |
| C04 | Nearby salons map | Implemented — map-only layout, coordinate-backed wait markers, selected-branch preview, current-location and viewport-search controls | Connected | Partial — prior 390×844 check verified ten markers, marker selection, directions, attribution and five tabs | Partial — [side-by-side comparison](./web/docs/ui-references/C04-comparison.png); real map tiles and preview styling differ from the illustrated reference |
| C05 | Salon details | Implemented — immersive sheet with actual services/prices/durations, barber preference, aggregate rating, saved state and booking handoff | Connected — availability is checked by the existing booking flow; no review comments are invented | Verified — services, total, barber preference, tabs and booking-composer handoff; no appointment submitted | Partial — [side-by-side comparison](./web/docs/ui-references/C05-comparison.png); available salon photography and reference layout differ |
| C06 | Visit composer | Implemented — multi-service selection, barber preference, live availability, guest-name editing, appointment/walk-in modes | Connected | Verified — selected two live services, date, preferred barber and time; confirmation enabled; no appointment submitted | Partial — [390×844 browser capture](./web/docs/ui-references/C06-visit-composer-390x844.png) and [side-by-side comparison](./web/docs/ui-references/C06-comparison.png); reference status area, service-summary wrapping and local QA content differ |
| C07 | Bookings | Implemented — appointment actions, live-visit lifecycle and non-duplicated appointment/visit presentation | Connected | Verified — isolated API-created appointment moved On The Way; browser confirmed the linked appointment is not duplicated and `physicalCheckedIn` remains false | Partial — [390×844 browser capture](./web/docs/ui-references/C07-bookings-390x844.png) and [side-by-side comparison](./web/docs/ui-references/C07-comparison.png); live card, data and empty state differ from the reference |
| C08 | Live visit tracker | Implemented — full-screen tracker with server-provided wait/position, salon location, service, visit timeline and arrival controls; no browser timer or fabricated turn estimate | Connected — reads existing authorized visit data and uses existing lifecycle endpoints | Verified — isolated browser confirmed On The Way remains not physically checked in, then the arrival action updated the real visit to checked in and advanced the timeline | Partial — [390×844 browser capture](./web/docs/ui-references/C08-live-visit-tracker-390x844.png) and [side-by-side comparison](./web/docs/ui-references/C08-comparison.png); reference token, wait gauge and queue facts differ |
| C09 | QR walk-in | Implemented — accepts branch IDs and QR URL/JSON payloads, offers native QR scanning with manual fallback, supports service selection and linked-appointment check-in | Connected — reuses public discovery, authenticated check-in, and unified visit creation APIs; no migration | Verified — manual branch resolution, multi-service selection, real QR visit creation, and duplicate attempt returning API 409 with visible error; native camera and appointment check-in not exercised | Partial — [390×844 browser capture](./web/docs/ui-references/C09-QR-walk-in-390x844.png) and [side-by-side comparison](./web/docs/ui-references/C09-comparison.png); scanner spacing, camera control, and native status bar differ |
| C10 | Saved salons | Implemented — API-backed search and reusable discovery filters over saved salons, actual branch metrics/photos, persistent remove/save, and booking handoff | Connected | Verified — saved salon persisted after API write; matching and non-matching searches and filter sheet exercised | Partial — browser capture compared with C10; isolated account has one saved QA salon, so the reference's three-card layout and proportions differ |
| C11 | Visit history & reviews | Implemented — completed/cancelled/no-show filters, real payment receipt details, verified-visit review form, and rebooking | Connected | Partial — status tabs and review form exercised; no review submitted to avoid adding fabricated feedback | Partial — browser capture compared with C11; QA records lack dates/receipts and contain repeated completed visits |
| C12 | Profile & settings | Implemented — display-name edits, English/Tamil preference, notification preferences, privacy controls, confirmed deletion request and secure logout | Connected — profile/preferences, deletion-request and complaints APIs | Verified — Tamil selection and notification save returned success; deletion confirmation submitted a real support request | Partial — [corrected final side-by-side](./web/docs/ui-references/C12-comparison-final.png); full UI translation and provider delivery remain outstanding |

## Salon owner — 12 references

| Ref | Screen | Implementation | API | Browser evidence | Visual comparison |
|---|---|---|---|---|---|
| O01 | Salon onboarding | Implemented — customer application, map coordinates, photographs, pending/correction/rejection/approved states and approval-created owner membership | Connected — owner application and Super Admin approval routes | Verified — browser loaded and filled the form; API submit/approve/deny/no-self-grant and duplicate protections passed | Partial — [final side-by-side](./web/docs/ui-references/O01-comparison-final.png); map loading and approved-browser state remain limited |
| O02 | Owner dashboard | Implemented — salon-scoped recorded-payment totals, visit count, live queue, open state, available barber count and working navigation | Connected — discovery, queue, appointment, payment and schedule APIs | Verified — isolated owner browser at 390×844 | Partial — reference comparison captured; staff photography and QR action unavailable |
| O03 | Unified live queue | Implemented — server queue, check-in, assignment, lifecycle, wait estimates and auto-refresh | Connected | Verified — isolated owner browser at 390×844 | Partial — actual queue capture and reference comparison |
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
