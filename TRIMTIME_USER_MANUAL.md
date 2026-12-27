# TrimTime user manual and hands-on checklist

Local founder edition · 27 December 2026 · Based on the current working copy, including local payment and map work. This is a walkthrough, not a record of tests already passed.

## Start here

Open [TrimTime](http://127.0.0.1:5197/) in a fresh browser profile. Use this exact address throughout. The earlier screenshot showed port 5181. That is a different frontend. The local API is on port 3917. [Health](http://127.0.0.1:3917/api/health) must show **testOtp true**, **status ok**, **storage postgres**. On the login screen look for **TEST MODE — No real OTP will be sent.** Stop if any check fails. Never enter real identities, financial details or production credentials.

**Get the local code privately.** On this Mac open Terminal using Spotlight. Run the following command once. It copies the six digits to the clipboard without displaying them.

```sh
tr -d '\n' < /private/tmp/trimwalk.DsrNaV/code | pbcopy
```

Click the first OTP box and press Command–V. Clear the clipboard afterwards with `pbcopy < /dev/null`. This file belongs to the current local server session. If missing or empty, stop and have the local session operator restore access. No message is sent. Each attempt still needs a fresh code request even though the local digits are fixed. Do not share the code or the adjacent secret file.

**Test boundaries.** The API uses a local PostgreSQL test database. Existing fixtures may appear. Only create or edit your own synthetic records. No cloud credentials are needed for signup. Maps, place search, directions, photo storage and Razorpay checkout can depend on external services. For strictly local testing skip external actions, use manual inputs where possible and mark dependencies blocked. Test Mode alone does not make Razorpay offline. Never use live UPI, cards or banking apps. No externally delivered notification, payment or webhook is assumed.

**How to use this file.** Follow the sections in order, switching profiles when instructed. Each checkbox is a test. Read the words after → as the expected outcome. Tick only after observing it. Leave untried items blank. Add FAIL or BLOCKED plus a note beside unsuccessful items. For multiple controls on one line test each before ticking. Save screenshots without contact details, session data, QR links or codes.

| Browser profile | Example identity | Purpose |
|---|---|---|
| A | Chandru Kumar · 9000017101 | Start as customer, apply, then become owner |
| B | Meera Ravi · 9000017102 | Remain a customer for bookings and reviews |
| C | Existing authorized local Super Admin | Approve and monitor |
| D | Existing local barber assigned to this branch, called Arun below | Serve visits |
| E | meera.demo@example.test | Separate email signup and phone linking with unused 9000017103 |
| Guest | Ramasamy, no phone | In-person walk-in |

These are sample inputs, not pre-created accounts. Use only in isolated mode. Change the last digits or email if already taken. Never guess a privileged account. Ask the local operator for the authorized test identifier if missing. Separate Chrome profiles isolate sessions. Multiple Incognito windows can share a session. Sign out before changing people in the same profile.

**Navigation.** A slash path such as `#/owner-policy` means append it to the local URL in the same signed-in profile and reload. This opens a registered screen only where your role allows it. Use this for screens without a visible shortcut. A sheet is a panel over the screen. Use its close button, Cancel or Back to return without submitting. Scroll inside long sheets. Select a row to inspect it. Grey controls may require input, a different record state or permission. Wait for saving to finish before pressing again. Refresh to check persistence.

## 1 · Customer access and terms

- [ ] Open the local URL signed out → sign-in form with the test banner. If Explore opens, an existing session was restored. Use Profile → Sign out → Sign out, or use a fresh profile.
- [ ] Choose **Create account** → signup form. Enter Chandru Kumar, select mobile and enter 9000017101 after the fixed +91. Optional contact email may be left empty. Try nine digits → cannot submit. Restore ten digits.
- [ ] Inspect **Customer Terms accepted** → the indicator cannot be ticked directly. Choose **Read full terms**, close before accepting → Create account stays unavailable. Reopen, scroll the terms panel to the end and click **I Agree** → the indicator changes. This records consent for signup.
- [ ] Select **Create account** → six code boxes. Paste the local code or type one digit per box. Try deleting a digit → verification waits for six. Select **Verify and continue** if required → the new customer reaches Explore. Repeat in B for Meera.
- [ ] In B open **Profile → Sign out**. Choose **Cancel** → stay signed in. Repeat and confirm **Sign out** → login. Browser Back must not expose usable customer data.
- [ ] Select **Sign in** if necessary, enter Meera’s existing number and press **Continue** → OTP screen. Use **Change number** or the contact-change control → return to details. Correct the identifier and request a new challenge. Wait out the displayed cooldown before **Resend** → a new challenge replaces the old one.
- [ ] Enter one intentionally incorrect six-digit value → no login. Avoid repeated attempts. Complete a fresh valid request → original account returns. Reload and reopen the browser profile → an unexpired session should restore without another OTP. A signed-out visitor should see login.
- [ ] In E switch to email on signup. Enter a name, the example email, accept terms and verify → a separate customer account. Sign out, switch to email on login and repeat → same account. Optional profile email is not proof of email login ownership.
- [ ] Try booking or joining without a verified mobile → follow the mobile verification prompt, enter the unused third number and verify through a fresh challenge. Return to booking and recheck selections. An already linked number must not merge two accounts. Public signup offers no privileged role selector.

## 2 · Apply for a salon in A

- [ ] **Profile → Set up a salon** (`#/onboarding`) → Business, Location and Review. **Back to profile** exits. Check for an existing application before starting.
- [ ] **Business** → enter **Marina Studio QA 17**, **Unisex salon**, contact **Chandru Kumar**, phone **9000017101**, optional email **marina17@example.test**, hours **9 AM – 7 PM**. Other categories are Men's salon, Women's salon and Barber shop. **Save draft** → reopen on the same device and verify the values. A local draft is not an application.
- [ ] Leave a required value empty and try **Continue to Location** → remain on Business. Restore it and continue → location choices. The hours text describes the business. Publish real opening periods later.
- [ ] Choose **Enter location manually** or **Search or enter address manually**. Example street **17 Demo Lane**, locality **Adyar**, city **Chennai**, district **Chennai**, state **Tamil Nadu**, PIN **600020**, country **India**. Select a map point by tapping. If lookup is available, **Search address** locates the search text. Review the filled address manually. A street, city, six digits and pin are required. A missing map provider can block this step.
- [ ] Alternative with permission only at the salon — **Use my current location** requests device access. Deny → manual entry remains possible. Allow → review the pin and correct approximate placement. Do not share a private home location.
- [ ] **Confirm Location** → confirmed indicator. **Continue to Review** → summary and selected pin. **Edit Business**, **Edit Location**, completed step buttons and **Back to…** return to earlier steps. Reconfirm any changed location.
- [ ] **Read owner terms** → scroll to the end and press **I Agree**. Verify **Submit for verification** is unavailable without acceptance. Submit once → pending application with business and address. No owner controls yet. Sign out and back in → reopen Set up a salon and verify pending persists.
- [ ] If correction is requested, read review notes, correct the indicated fields, reconfirm and resubmit where offered. Rejected applicants use **Submit a new application**. Do not duplicate a pending submission. The wizard contains no photo picker. Upload after approval.

## 3 · Approval in C

- [ ] Sign in with the existing local administrator identifier using the test code. **Overview → Salons** (`#/admin-salons`) → Pending, Active and Restricted tabs. Search by salon name or address where applicable. Check the selected application explicitly because the first pending record can be selected automatically.
- [ ] Select Marina Studio QA 17 → inspect **Verification detail**. On separate disposable applications only, **Request correction** or **Reject** opens review notes. Enter at least five characters, e.g. “Please correct the street number.” **Cancel** abandons the decision. **Save review** records it. Check the applicant’s view.
- [ ] On the correct pending application click **Approve** once → check Active and the applicant’s status. In A sign out and sign back in → owner Dashboard. Verify one matching salon and one first branch in Business settings. Do not use Add a salon to recreate it. If admin access is missing, mark approval blocked and continue independent customer tests.

## 4 · Owner setup in A

### Dashboard, More and business settings

- [ ] **Dashboard** (`#/owner-home`) → check selected branch, open/closed status, recorded revenue, waiting and free barber counts. Compare **Waiting**, queue rows and **View all** with Queue. Team cards and **Schedules** open weekly schedules. **Add walk-in** opens Queue. **Scan QR** opens the branch poster/display page. The bell opens More. Avatar opens owner account.
- [ ] **More** (`#/owner-more`) → Team & availability, Services & categories, Customers & feedback, QR & public display, Finance & plan, Business settings and Account & support. Both team and services cards currently open the same Services screen. Check the salon or branch selector before making changes.
- [ ] **Business settings** (`#/owner-salons`) → choose the approved salon and first branch. Compare name, street, locality, city and PIN with the application. Edit a synthetic detail, save and reload → change persists.
- [ ] **Weekly opening hours** → **Add opening period**, select a weekday, Opens 09:00 and Closes 19:00. Repeat for the intended booking days. **Remove** drops a row. **Save opening hours** → reopen and check periods. Do not remove hours covering existing appointments.
- [ ] **Branch map pin** → choose a point or **Use current location**, check street, locality, city and PIN, then confirm and save → reload and compare pin. Location services may be unavailable offline.
- [ ] Optional on a dedicated fixture — **Add a branch** → Marina QA Annex, 18 Demo Lane, Adyar, Chennai, 600020, Asia/Kolkata. Submit → check the branch selector and independent hours. **Add a salon** is a separate form for a different salon, address, locality, city, PIN and optional map position. **Submit salon** → check pending status. It does not approve the new salon.

### Salon photos

- [ ] In Business settings find **Salon photos** under an authorized salon. **Reload photos** → gallery and limits or storage error. Local photo storage is not guaranteed. Missing storage is a blocker, not a reason to supply hosted keys.
- [ ] Choose **Exterior, Interior, Haircut station, Facilities, Portfolio** or **Other**. **Upload photos** opens a file picker. Choose two nonprivate still JPEG, PNG or WebP images. **Camera** requests a device photo where supported. Observe preview, progress, then gallery. Default limits are ten images, 5 MB each and 32 megapixels. Follow the displayed limit.
- [ ] For your new sample only, **Set as cover** moves a photo first. **Earlier/Later** changes order. **Replace** chooses a substitute. Reopen and verify the cover on the customer card and gallery. Tap a photo to inspect and **Close** to exit. **Delete** removes an image. Leave deletion untested on existing data.

### Menu, staff and capacity

- [ ] **More → Services & categories** (`#/owner-team`) → **Manage categories**. Enter Hair and press **Add category** if absent. Repeat for Beard. Edit a test category with **Save category** → updated label. Close the sheet.
- [ ] **Add service** → Classic Haircut, Hair, 30 minutes, ₹350. Press **Add service** in the sheet → new service card. Add Beard Trim, Beard, 15 minutes, ₹150. Prices are rupees, durations whole minutes. Uncategorized is available. Check **All / Hair / Beard / Other** filters.
- [ ] Tap a service → **Edit service**. Change price to ₹375, **Save service**, reload, then restore ₹350. Untick **Active and bookable** on an unused test service, save → inactive and unavailable to customers. Restore before testing. A card’s barber count describes compatibility.
- [ ] **Staff and chairs limitation.** No create-barber, invitation, skill-assignment or chair-count form was found in this UI. People → Memberships is for inspection. Verify an existing authorized barber appears in the selected salon. Without one, mark staff-dependent tests blocked. A fresh customer account cannot act as a barber. Do not interpret “Barbers free” as a chair editor.
- [ ] **Dashboard → Schedules** (`#/owner-schedules`) → choose salon and barber, **Add shift**, select the same booking weekday, Opens 09:30 and Closes 18:30. Remove a mistaken row, save the weekly schedule and reopen. Availability must fit both branch hours and the barber’s working periods. Resolve future conflicting bookings before shortening shifts.
- [ ] **Time away** (`#/owner-time-away`) → select barber, future start 13:00, end 13:30 in displayed time zone, reason “Lunch break”. **Record unavailability** → check the period is excluded from new availability. Use a separate test day.
- [ ] **Queue policy** (`#/owner-policy`) → inspect Hybrid, Fair and Appointment priority. Record existing appointment protection, early-arrival grace, late-arrival window and appointment priority window in minutes. Save unchanged only on an authorized fixture and recheck. Restricted users cannot edit salon-wide rules. Use the current values for timing tests.
- [ ] **Salon staff** accounts, if already assigned, have Live queue, Appointments, Team & services and Time away. Verify branch restrictions. A staff login is separate from the barber workboard.

## 5 · Customer discovery in B

- [ ] **Explore** (`#/explore`) → salon cards. Header location opens origin choices, bell opens account updates, QR opens scanner, initial opens Profile. Premium is a label, not a checkout. Look for the approved salon. A card shows cover, rating or Not yet rated, open state, wait and service availability. “No wait” is an estimate. Missing menu can disable **Book Now**.
- [ ] **Choose location** → enter Adyar, Chennai or 600020. Use search, current location or map selection. Tap the map to choose an origin when prompted. Confirm the selected area. Clear text to broaden results. Denied device permission must still permit manual search.
- [ ] Search by salon, service, area or six-digit PIN. Try Marina, Haircut and a nonexistent name separately → relevant cards or empty state. Clear the search. Scroll category chips horizontally and choose **All** to clear the category.
- [ ] Open slider icon **Filters** → Service, Distance, Price range, Rating & wait. Try 5 km with a known origin, move minimum and maximum handles to include ₹350. **More options** exposes additional rating, maximum wait, specific service and sorting. Test open now, available and appointment availability when offered. Try Recommended, Nearest, Top rated, Lowest price and Shortest wait. Apply → results reflect selections. **Reset** then apply → full eligible set. Missing price or location can disable choices.
- [ ] **Map** → on first use without location, **Skip for Now** dismisses the prompt. Reopen without location → check the subtle location-button cue instead of a repeated prompt. **Use Current Location** requests permission if needed. Pan, zoom, **Search this area**, select a marker and inspect its preview. **Directions** can open an external map. **View services & book** opens details. Return to **List**. If map fails use retry or list.
- [ ] Heart a salon → open **Saved** (`#/saved`), search favorites, open Filters and inspect availability. Unheart your sample and press **Undo** when offered → restored. **Explore more salons** returns to discovery. If All staff, Ready, Busy and Break appear here, they are display-only controls, not working staff filters.
- [ ] Tap salon or **Book Now** → inspect gallery, services, prices, duration, published barbers and verified ratings. Toggle Haircut and Beard Trim → combined ₹500 and 45 minutes at sample rates. Choose **Any available barber** or an eligible named barber. Heart toggles saved state. Back arrow returns to results. Continue carries selected services into the visit form.

## 6 · Appointment lifecycle across B and A

- [ ] B — **Plan your visit** (`#/book`) → **Appointment**, salon and services, preferred barber, name Meera Ravi. Select the next published working date and an available future time, e.g. 11:00. **Choose another date** opens date input. No slot means choose another day or check staff setup. **Edit services** and **Change barber** revisit choices. Recheck live times, duration and total after every edit.
- [ ] Select **Pay at salon** and **Confirm appointment** once → check result then **View your bookings → Upcoming**. Record the actual status, salon, day, time and barber. A requested appointment still needs confirmation. Online options are described in §10.
- [ ] A — **Bookings** (`#/owner-appointments`) → **Day view**. Use previous/next day, date picker, **Today** and barber schedule selector. **List view** shows appointment records. Find Meera, **Confirm** a requested entry → B should see updated status after refresh. Test **Decline** on a different disposable request only.
- [ ] A — guest appointment form for phone or in-person bookings → name Ravi Guest, service Haircut, preferred barber or Any available, date and a displayed time. Submit → verify it in the calendar and list. Do not double-submit a phone booking also entered through Queue.
- [ ] B — **Bookings** (`#/bookings`) → **Upcoming**, open appointment details. **Reschedule** opens the composer. Select another available slot and **Confirm reschedule** → check new time. On a separate appointment choose **Cancel appointment → Keep appointment** → unchanged. Repeat and confirm cancellation → cancelled record. A rejected change must leave the original booking intact.
- [ ] B — when arrival controls become available, open **Active → Track visit**. **I'm on my way** signals travel. **I've arrived** records physical arrival. **Scan salon QR** opens branch check-in. Verify arrival is not undone by travel status. **Back to bookings** leaves the tracker. Watch token, wait, assigned barber, services and progress as A and D update it.
- [ ] Compare separate early and late arrivals against the configured policy. While a booking is protected, check that a long walk-in cannot take the same barber across the protected time. Try an eligible alternative barber. A shorter service with enough free time should remain possible. Compare an overrun with the published wait. Do not treat a wait estimate as a promised appointment.
- [ ] On a disposable active visit, **Cancel visit → Keep visit** preserves it. Confirm cancellation on a second attempt when allowed → no active work remains. Completed visits must not reopen. **View history and receipts** or **View visit history** opens past records.

## 7 · Live queue, guest walk-ins and QR

- [ ] B — choose **Join live queue** instead of Appointment, select services, barber preference and visit name. Submit **Join live queue** → find the active visit and server-issued token. Do not join twice while testing the same visit.
- [ ] A — **Dashboard → Add walk-in** or **Queue** (`#/owner-queue`) → **Walk-in**, enter Ramasamy, select Classic Haircut and Any available. Use the recommended barber shortcut if appropriate. Submit once → locate the new waiting guest. No smartphone or customer login is required for a desk guest. **Appointment** switches to scheduled guest entry.
- [ ] Check Waiting count, Next booking and any protection notice. Switch **Waiting / Ready / In service**. Search token or customer. **Filters → All / Walk-in / QR / Appointment** narrows by source. Clear filters if a visit seems missing.
- [ ] **Open visit** → inspect customer, assigned barber, start, services, total and payment. **Back to queue** returns. **Check in** records presence. In **Assign barber** choose a compatible free barber → check the assignment on D. Controls depend on the current state. Never assign the same barber to two simultaneous services.
- [ ] **Start service** → in service. **Pause** → paused. Use **Start service** on the paused owner row or **Resume service** as barber → active. **Complete visit** ends service. **Cancel** is for eligible unfinished visits only. Use distinct guests to test cancellation and completion.
- [ ] A — **More → QR & public display** (`#/owner-qr`) → check correct branch, poster and server-issued code. **Print poster** opens print preview. Cancel printing. **Copy branch link** copies the link. Inspect its destination before opening. **Open full-screen board** shows current and next tokens. Check board changes with the queue. Exit full screen or return using Back.
- [ ] B — scanner icon (`#/qr`) → **Tap to open camera**, allow camera, align poster, then **Stop camera**. If unsupported, enter the actual displayed branch code and **Verify branch code**. Try a wrong code first → no verified branch. If multiple locations appear choose the correct branch. Confirm its name before continuing.
- [ ] Existing appointment → **Open check-in** opens the tracker. Otherwise **Continue to visit composer** → choose services and submit the visit. Scanning alone is not proof of a booking. **Back to Explore** exits. A phone’s 127.0.0.1 is the phone itself. Use manual code entry on this Mac.

## 8 · Barber in D

- [ ] **Workboard** (`#/barber-workboard`) → inspect Today, Ready, next customer, assigned visits and upcoming appointments. Only authorized work should appear. If empty, check branch membership and A’s assignment. Select a visit or **Open assigned visit** and compare name, service and token.
- [ ] **Check in** if physically present, **Start service**, **Open service** → inspect the service timer. Under **My service** (`#/barber-service`) compare ready, in-service and paused states. **Pause** stops active timing. **Resume service** continues. An unavailable start time must not be treated as measured work.
- [ ] In service actions where available enter 10 in **Extend (min)** and **Add time** → check duration and queue impact. **Add service** → choose Beard Trim and **Add** → compare total and services in the owner view. An inactive, incompatible or already finished visit should not accept invalid changes.
- [ ] **Complete visit** once → active work clears, customer history and owner transactions update. Completion does not itself prove payment. Use another guest if A already completed this one.
- [ ] **Take break** currently opens My service. It does not itself record leave. **View schedule** or **Schedule** (`#/barber-schedule`) → read published recurring hours. The December 2026 calendar, day numbers and month arrows are static in this view. Do not use them to confirm real dates.
- [ ] **Request availability change** → Starts, Ends and Reason, e.g. a future 15:00–15:20, “Tea break”. **Cancel** exits. Reopen and submit → check feedback and owner visibility before treating it as approved. **Profile** opens account controls including sign-out.

## 9 · Receipts, feedback and account

- [ ] A — **More → Finance & plan → Transactions**. Find a completed unpaid synthetic visit. Enter the actual sample total under **Amount received (₹)**. Choose **Cash**, then **Record payment** → payment appears once after reload. On another test record inspect **UPI transfer confirmed in person**. This records an already received payment, not a transfer request. Never initiate a real transfer.
- [ ] B — **History** (`#/history`) → Completed, Cancelled and No-show. Set From and To around the visit, then **Clear** → all matching dates return. **Receipt** shows the recorded amount, method, time and reference when present. An unpaid visit should show no receipt. **Rebook** opens a new visit form, not a duplicate automatic reservation.
- [ ] Open a completed visit → **Rate this visit** or **Leave a review**, pick a rating and optional comment “Clean station and punctual service.” **Cancel** discards the edit. Submit once → check submitted state and duplicate prevention. **Reviews** (`#/reviews`) lists submitted feedback. **Issue / support** opens the help path.
- [ ] A — **More → Customers & feedback** (`#/owner-customers`) → Customers, search Meera, inspect available customer records and visit details. Check **Filters** for an actual change. **Verified reviews** or **View verified reviews** shows salon feedback. Check guest privacy and absence of unrelated salon data.
- [ ] B — bell → **Notifications** (`#/notifications`) → account messages or empty state. **Back to profile** returns. In **Profile** (`#/profile`) inspect identity and role. **Edit profile** changes display name, e.g. Meera R. Save, reload and check. The verified phone is not editable here.
- [ ] **Language** → English or Tamil (தமிழ்), save and reopen. Check translated text where available. **Notifications** inside Profile changes Booking updates, Queue updates and Promotions. Toggle and save, reopen to confirm. **Cancel** abandons edits. Preferences do not guarantee delivered messages.
- [ ] **Help & support** → describe a synthetic issue, e.g. “QA 17 receipt missing after cash payment”. Submit → check Support requests and status. **Privacy & account → Request data export or review** opens a support request. **Request account deletion** asks for a reason and confirmation. Cancel before submitting on any account you need. It is a request, not instant deletion.
- [ ] A — **More → Account & support** (`#/owner-account`) → inspect available account and support options. Role-specific screens may show fewer controls. Use the sign-out confirmation only after finishing work.

## 10 · Reports and payment controls

- [ ] A — **Finance & plan** (`#/owner-reports`) → **Reports**. Compare Collected, Completed visits, Average wait, No-show and recorded methods with the test visits. **Export report** downloads a file. Inspect it privately. Missing data or an unavailable API is not proof of zero sales. **Transactions** is covered in §9.
- [ ] **Plan** → current subscription, history, available plans, recent payments and Razorpay Route status. Check linked account and settlement eligibility. Inspect **Accept online customer payments**, **Require booking advance**, fixed ₹100 or percentage 20, and **Save payment preferences**. Use a disposable eligible salon only. Settings alone do not enable checkout without provider eligibility.
- [ ] B — for eligible appointments, compare Pay at salon and online checkout, amount due and service total. **Pay online & book** starts provider checkout. In this local-only exercise stop before it. With an authorized sandbox later, verify success against the server booking. Pending reservations may offer retry or **Cancel online reservation**. Check status before retrying to prevent duplicate attempts.
- [ ] A — **Activate beta** applies an eligible free plan. **Pay once in Test Mode** starts a one-time order. **Authorize recurring billing in Test Mode** starts recurring authorization for an eligible mapped plan. **Retry Test Mode payment** resumes a pending attempt. **Cancel unpaid order** abandons an unpaid order. Inspect only unless using an approved disposable billing fixture.
- [ ] **Stop renewal at period end** and **Cancel immediately** have different effective dates. **Reconcile Test Mode subscription** checks unresolved provider status. Recent payment → **Refund (₹)** within the paid amount → **Request Test Mode refund** requests a refund, not final proof. Leave these external operations blocked offline. Never infer subscription enforcement from the presence of a plan.

## 11 · Super Admin in C

- [ ] **Overview** (`#/admin-overview`) → compare total salons, pending verification, customers, active visits and visits by day. **Refresh** updates platform health, API, database, OTP configuration and last checked. **View exceptions** opens Operations. Select Exceptions there if needed. Salons approval is in §3.
- [ ] **People** (`#/admin-people`) → Customers, Owners, Barbers, Memberships. Search and inspect masked account, role, membership and state. Check which record is selected. **Review access** invokes the same status change as **Suspend account / Restore account**. It is not a harmless preview. Test only on a dedicated disposable account. Do not suspend yourself or others. These controls do not promote a customer.
- [ ] **Operations** (`#/admin-operations`) → Appointments, Live queue and Exceptions. Search a known reference or name where supported. Compare salon, time, state and visit timeline. **Inspect visit** selects the exceptions view. Monitoring does not change service status.
- [ ] **Billing** (`#/admin-billing`) → Subscriptions shows salon, plan and status. Payments shows attempts, purpose, transfer and settlement state and separately recorded salon receipts. A recorded cash receipt is not a Razorpay charge.
- [ ] **Plan rules** → inspect Platform beta access and **Save beta setting** without changing shared policy. **Create a subscription plan** uses name, price, monthly/yearly, trial days, grace days, maximum branches or unlimited, optional provider plan ID and billing cycles. Example for review only — QA Basic, ₹499 monthly, 7 trial days, 3 grace days, 1 branch. Existing plan **Save** updates it. Do not invent a provider ID, publish a plan or change billing policy during this walkthrough.
- [ ] **Support** (`#/admin-support`) → Complaints, search QA 17, **Open case** → inspect reported evidence and history. **Assign to me**, **Reply**, **Resolve** or **Reopen** opens a form. Enter at least three characters, e.g. “Receipt checked against test visit.” Inspect notification choice, **Cancel** to discard or confirm on your test case. Check history and the customer support list after each action.
- [ ] **Reported reviews** → search, select a reported test review, inspect moderation sheet. Enter moderation reason, review notification choice and cancel unless specifically testing a disposable report. Removing verification excludes it from verified public ratings while retaining evidence. No reported cases is a valid empty state.
- [ ] **Communications** (`#/admin-communications`) → Alerts and Announcements. Search records, inspect subject, audience and state. **Create draft** → subject “QA hours”, message “Demo branch opens at 9 AM”, audience Admins, Owners, Barbers or Customers. **Save draft** → verify saved state. Schedule/send is unavailable here. Drafts do not confirm delivery.
- [ ] **Settings** (`#/admin-settings`) → **Audit log**. Filter, inspect event, actor, time and result. **Export audit** requires matching records. Filtering does not remove evidence. **Preferences** shows runtime storage, development authentication, OTP and notification delivery status. Privileged runtime edits are unavailable.
- [ ] **Account security** → inspect active sessions and creation times. **Revoke** invalidates a selected session and associated refresh access. Use only a separate disposable admin session you own. **Sign out → Cancel** preserves access. Confirm sign-out when finished → login and no usable protected screens on Back.

## 12 · Troubleshooting and test record

| What you see | What to check |
|---|---|
| Unexpected Explore or old records | Check port 5197 and profile. Existing test salons are normal. Do not erase them. |
| Reconnect screen | Check the local health link. If it fails, stop. Do not switch to a hosted URL. |
| No test banner, missing code or resend disabled | Verify loopback address and test mode. Wait for the countdown. Request a fresh challenge for the same contact and mode. Stop if the session file is gone. |
| Terms box does not respond | Open the full terms and scroll inside the panel until I Agree appears. |
| Wrong workspace | Verify the signed-in profile, pending status and approved membership. Sign out and back in. A URL cannot grant permissions. |
| Application cannot continue | Check category, phone, optional email syntax, address, city, six-digit PIN and confirmed map pin. |
| Salon absent or Book Now disabled | Check approval, active branch, published services and discovery filters. A saved but unavailable record may remain visible. |
| No barber or time | Check authorized membership, service compatibility, branch hours, weekly shifts, closures, time away, duration and conflicting bookings. |
| Invalid visit action | Refresh first. Check branch, arrival, assignment, protected time and current state. Never reopen a completed or cancelled record. |
| Upload, map or camera unavailable | Check local provider availability, file format, browser permissions and device support. Use branch code for QR. Do not change hosted settings. |
| Checkout absent or pending | Check Test Mode, salon eligibility, linked account and pending order. Never pay twice to clear an error. |
| Button has no effect | Check disabled state, required inputs and any message below the form. Record screen, label, profile and result. Static controls and shortcuts described above are known limitations. |

### Final cross-role checklist

- [ ] Registration, terms, session restore, logout and email-to-phone verification checked.
- [ ] One application survived sign-out, one approval created one salon and first branch, owner access persisted.
- [ ] Public visibility, photo controls, services, prices, branch hours and barber availability compared across profiles.
- [ ] Appointment, guest, QR and queue paths tested with distinct records. Check two customers selecting the same final slot → no double booking.
- [ ] Customer tracker, owner queue, assigned barber and public token board agree. Check another authorized branch cannot operate on the first branch’s visits.
- [ ] Receipt, review, notifications, support, finance and admin evidence compared. External-only tests labeled blocked.
- [ ] Check mobile width, keyboard visibility, close/back navigation and refresh on each role. Leave existing records intact.
- [ ] Count checked items as passed, labeled failures separately, blocked separately and remaining blanks pending. No checks are pre-certified.

| Date / role | Screen and action | Expected | Observed | Pass / Fail / Blocked / Pending |
|---|---|---|---|---|
| | | | | |

Copy the last row for each issue. Record a short synthetic reference, never the OTP, secret, private contact or session token.
