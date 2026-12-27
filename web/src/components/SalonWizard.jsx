import BottomSheet from "./BottomSheet.jsx";
import React, { lazy, Suspense, useEffect, useRef, useState } from "react";

import { forwardGeocode, readDeviceLocation, reverseGeocode } from "./location.js";
import { loadCustomerLocation } from "./customerLocation.js";

const MapView = lazy(() => import("./MapView.jsx"));
const key = import.meta.env.VITE_GEOAPIFY_API_KEY || import.meta.env.VITE_GEOAPIFY_KEY || "";

async function lookup(kind, params, signal) {
  return kind === "reverse"
    ? reverseGeocode({ latitude: Number(params.latitude), longitude: Number(params.longitude) }, key, signal)
    : forwardGeocode(params.text, key, signal);
}

export default function SalonWizard({ application, user, submit, busy, onBack }) {
  const [basic, setBasic] = useState(true);
  const draftKey = `trimtime.owner-draft.${user?.id || "anonymous"}`;
  const [initialLocation] = useState(() => {
    let draft = {};
    try { draft = JSON.parse(localStorage.getItem(draftKey) || "{}"); } catch {}
    const savedCustomerLocation = loadCustomerLocation(user?.id);
    const applicationHasLocation = Boolean(application?.address
      || (application?.latitude != null && application?.longitude != null));
    const draftHasLocation = Boolean(draft.address
      || (draft.latitude != null && draft.longitude != null));
    const useCustomerLocation = Boolean(savedCustomerLocation
      && !applicationHasLocation && !draftHasLocation);
    return {
      fromCustomer: useCustomerLocation,
      point: useCustomerLocation ? {
        latitude: savedCustomerLocation.latitude,
        longitude: savedCustomerLocation.longitude,
      } : null,
      data: {
      ownerName: application?.profileName || user.displayName || user.name || "",
      email: "",
      name: application?.salonName || application?.name || "",
      address: application?.address || (useCustomerLocation
        ? savedCustomerLocation.formatted || savedCustomerLocation.address : ""),
      locality: application?.locality || (useCustomerLocation ? savedCustomerLocation.locality : ""),
      city: application?.city || (useCustomerLocation ? savedCustomerLocation.city : ""),
      pinCode: application?.pinCode || (useCustomerLocation ? savedCustomerLocation.pinCode : ""),
      latitude: application?.latitude == null
        ? useCustomerLocation ? savedCustomerLocation.latitude : null
        : Number(application.latitude),
      longitude: application?.longitude == null
        ? useCustomerLocation ? savedCustomerLocation.longitude : null
        : Number(application.longitude),
      ...draft,
      }
    };
  });
  const [data, setData] = useState(initialLocation.data);
  const [pin, setPin] = useState(() => data.latitude != null && data.longitude != null
    ? { latitude: data.latitude, longitude: data.longitude }
    : initialLocation.point);
  const [search, setSearch] = useState("");
  const [busyLocation, setBusyLocation] = useState(false);
  const [searching, setSearching] = useState(false);
  const [ownerTermsAgreed, ownerTermsAgree] = useState(false);
  const [ownerTermsOpen, ownerTermsOpenSheet] = useState(false);
  const [ownerTermsReachedEnd, ownerTermsReachedEndSet] = useState(false);
  const ownerTermsContentRef = useRef(null);
  useEffect(() => {
    if (!ownerTermsOpen) return;
    const article = ownerTermsContentRef.current;
    const observer = new ResizeObserver(() => {
      if (article.clientHeight && article.scrollHeight <= article.clientHeight + 1) ownerTermsReachedEndSet(true);
    });
    observer.observe(article);
    return () => observer.disconnect();
  }, [ownerTermsOpen]);
  const [confirmed, setConfirmed] = useState(false);
  const addressField = useRef(null);
  const [locationMessage, setLocationMessage] = useState(() => initialLocation.fromCustomer
    ? "Your saved customer location is prefilled. Confirm or change it before creating the salon."
    : "");
  const job = useRef(null);

  useEffect(() => () => job.current?.abort(), []);

  useEffect(() => {
    if (basic || data.address.trim() || !pin || !key) return undefined;
    const controller = new AbortController();
    job.current = controller;
    setBusyLocation(true);
    lookup("reverse", pin, controller.signal)
      .then(place => {
        if (controller.signal.aborted || !place) return;
        setData(current => current.address.trim() ? current : {
          ...current,
          address: place.formatted || place.address || "",
          locality: place.locality || "",
          city: place.city || "",
          pinCode: place.pinCode || "",
        });
        setLocationMessage("Your saved customer coordinates are prefilled. Check the address and confirm or change it.");
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setLocationMessage(`${error instanceof Error ? error.message : "Address lookup unavailable."} Enter the address manually.`);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusyLocation(false);
      });
    return () => controller.abort();
  }, [basic]);

  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({
        name: data.name,
        ownerName: data.ownerName,
        email: data.email,
        address: data.address,
        locality: data.locality,
        city: data.city,
        pinCode: data.pinCode,
        latitude: pin?.latitude ?? null,
        longitude: pin?.longitude ?? null,
      }));
    } catch {}
  }, [data, draftKey, pin]);

  const validName = data.name.trim().length >= 2;
  const validAddress = data.address.trim().length >= 4;
  const canCreate = validName && validAddress && pin && user.phone && !busy && !busyLocation;

  function applyPoint(point, place) {
    setConfirmed(false);
    setPin(point);
    setData(current => ({
      ...current,
      address: place?.formatted || place?.address || "",
      city: place?.city || "", locality: place?.locality || "", pinCode: place?.pinCode || ""
    }));
    setLocationMessage(place?.address || place?.formatted
      ? "Location selected. Check the shop address below."
      : "Pin saved. Enter your shop address below.");
  }

  async function locate(kind, selection) {
    job.current?.abort();
    const controller = new AbortController();
    job.current = controller;
    const { signal } = controller;
    const gps = kind === "gps";
    const tell = setLocationMessage;
    setConfirmed(false);
    setBusyLocation(true);
    tell("");
    let point;
    let timer;
    try {
      if (gps && !window.isSecureContext) {
        tell("Location needs HTTPS or localhost. Tap the map to place a pin.");
        return;
      }
      if (gps) point = await readDeviceLocation(navigator.geolocation);
      else if (kind === "pin") point = selection;
      if (signal.aborted) return;

      timer = setTimeout(() => {
        if (signal.aborted) return;
        controller.abort();
        setBusyLocation(false);
        if (point) applyPoint(point, null);
        else tell("Lookup timed out. Tap the map and enter the address on the setup page.");
      }, 8000);
      const place = key ? await lookup(kind === "search" ? "search" : "reverse",
        point || { text: search }, signal) : null;
      if (signal.aborted) return;
      if (!point && !place) {
        tell("Search unavailable. Tap your shop on the map.");
        return;
      }
      applyPoint(point || { latitude: place.latitude, longitude: place.longitude }, place);
      setSearching(false);
    } catch (error) {
      if (signal.aborted) return;
      if (point) applyPoint(point, null);
      else if (gps) tell((error.code === 1 ? "Location permission denied." :
        error.code === 3 ? "Location timed out." : "Device location unavailable.") + " Tap the map to select your shop.");
      else tell(point ? "Pin selected. Enter the address on the setup page." : "Couldn’t find that address. Try again or tap the map.");
    } finally {
      clearTimeout(timer);
      if (!signal.aborted) setBusyLocation(false);
    }
  }

  function editAddress(event) {
    job.current?.abort();
    setBusyLocation(false);
    setConfirmed(false);
    setData({ ...data, address: event.target.value, city: "", locality: "", pinCode: "" });
    setLocationMessage("");
  }

  if (confirmed) {
    function edit(details) {
      ownerTermsAgree(false);
      setConfirmed(false);
      setBasic(details);
      window.scrollTo(0, 0);
    }
    function readTerms() {
      ownerTermsReachedEndSet(false);
      ownerTermsOpenSheet(true);
    }
    return (
      <form className="salon-basic salon-review" onSubmit={event => {
        event.preventDefault();
        if (!canCreate || !ownerTermsAgreed || ownerTermsOpen) return;
        submit({ ...data, name: data.name.trim(), address: data.address.trim(), ...pin,
          ownerTermsAccepted: true, ownerTermsVersion: "owner-2026-12-25" });
      }}>
        <header>
          <button type="button" disabled={busy} aria-label="Back to location" onClick={() => edit(false)}>
            <svg width="15" height="20" viewBox="0 0 16 20" aria-hidden="true"><path d="M11 4 5 10l6 6" stroke="currentColor" strokeWidth="3" fill="none"/></svg>
          </button>
          <div><h1>Review and create</h1><p>Check the details once.</p></div>
        </header>
        <div className="basic-progress" aria-hidden="true"><span/><span/><span/></div>
        <strong>Step 3 of 3</strong>
        <div className="review-row">
          <div><b>{data.name.trim()}</b><p>Owner: {data.ownerName.trim()}</p>{data.email && <p>{data.email}</p>}</div>
          <button type="button" disabled={busy} aria-label="Edit basic details" onClick={() => edit(true)}>Edit</button>
        </div>
        <div className="review-row">
          <svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>
          </svg>
          <div><b>Shop location</b><p>{data.address.trim()}</p></div>
          <button type="button" disabled={busy} aria-label="Edit shop location" onClick={() => edit(false)}>Edit</button>
        </div>
        <div className="review-note">
          <b>Ready to create your salon</b>
          <p>Get owner access instantly. Finish your services, team and photos later.</p>
        </div>
        <label className="review-consent">
          <input type="checkbox" checked={ownerTermsAgreed} disabled={busy}
            onChange={() => ownerTermsAgreed ? ownerTermsAgree(false) : readTerms()}/>
          I accept the owner terms and conditions.
        </label>
        <button type="button" className="review-terms" disabled={busy} onClick={readTerms}>Read owner terms</button>
        <button className="basic-next" disabled={!canCreate || !ownerTermsAgreed}>
          {busy ? "Creating your salon…" : "Create my salon"}
        </button>
    {ownerTermsOpen && <BottomSheet title="Barber Shop Owner Terms & Conditions" className="owner-terms-sheet" onClose={()=>ownerTermsOpenSheet(false)}>
      <article className="owner-terms-content" ref={ownerTermsContentRef} onScroll={(event) => {
        const element = event.currentTarget;
        if (element.scrollHeight - element.scrollTop - element.clientHeight < 24) ownerTermsReachedEndSet(true);
      }}>
        <p><strong>Welcome to TrimTime for Business!</strong></p>
        <p>TrimTime provides barber shop owners with a digital platform to register businesses, manage services, staff schedules, appointments and bookings.</p>
        <p>By registering or using TrimTime business services, you agree to the following Terms &amp; Conditions.</p>

        <h3>1. Acceptance of Terms</h3>
        <p>You confirm that you are authorized to register and manage the barber shop, the submitted information is accurate, and you agree to applicable Indian laws and regulations.</p>

        <h3>2. Shop Registration and Verification</h3>
        <ul><li>Provide accurate business name, address, contact, location, hours and services.</li><li>TrimTime may request verification information.</li><li>Do not register businesses you do not own or are not authorized to manage.</li><li>TrimTime may reject, suspend or remove misleading or fraudulent listings.</li></ul>

        <h3>3. Shop Profile and Information</h3>
        <p>Maintain accurate business details, prices, durations, staff, availability, images and promotional content. TrimTime is not responsible for incorrect owner-submitted information.</p>

        <h3>4. Services and Pricing</h3>
        <ul><li>Display accurate prices and estimated durations.</li><li>Communicate additional charges before service.</li><li>Honor confirmed bookings unless there is a legitimate operational reason.</li><li>Update service changes promptly.</li></ul>

        <h3>5. Staff Management</h3>
        <p>Add and manage authorized staff, working schedules and access. Obtain staff permission before submitting personal information and remove access promptly when employees leave.</p>

        <h3>6. Appointment and Booking Management</h3>
        <ul><li>Maintain accurate appointment availability.</li><li>Honor appointments reasonably, update cancellations and rescheduling promptly.</li><li>Coordinate walk-ins with online bookings.</li><li>Do not manipulate availability or mislead customers.</li></ul>

        <h3>7. Walk-in Customers</h3>
        <p>Record walk-ins accurately, update staff availability and avoid online/walk-in conflicts.</p>

        <h3>8. Subscription Plans and Payments</h3>
        <p>TrimTime may offer Free, Starter, Growth, Business or other plans. Review plan features and price before purchase. Applicable taxes and billing terms apply. Failure to complete payment may restrict paid features.</p>

        <h3>9. Free Trial and Promotional Offers</h3>
        <p>Trials, discounts and promotional offers are subject to eligibility and disclosed conditions and must not be misused or transferred.</p>

        <h3>10. Customer Data and Privacy</h3>
        <ul><li>Use customer data only for legitimate booking and service purposes.</li><li>Keep it confidential and do not sell or misuse it.</li><li>Do not use contact details for unsolicited marketing without consent.</li><li>Report suspected breaches promptly and delete or stop using data when no longer legally or operationally required.</li></ul>

        <h3>11. Business Responsibilities</h3>
        <p>Owners are responsible for registrations, licences, hygiene, safety, qualified staff, legal service delivery, complaints, records and taxes. TrimTime does not own or directly supervise registered shops.</p>

        <h3>12. Prohibited Activities</h3>
        <ul><li>Do not register fake businesses or upload misleading information.</li><li>Do not create fake bookings or reviews or manipulate ratings.</li><li>Do not misuse customer information or bypass restrictions.</li><li>Do not conduct unlawful activities or interfere with platform security.</li></ul>

        <h3>13. Reviews and Ratings</h3>
        <p>Do not manipulate or threaten customers to remove reviews. TrimTime may remove reviews that violate policy or law.</p>

        <h3>14. Account Suspension and Termination</h3>
        <p>TrimTime may suspend, restrict or terminate accounts for violations, fraud, misuse, unpaid subscriptions after notices, security compromise or illegal activity. Outstanding obligations and retention duties may remain.</p>

        <h3>15. Platform Availability and Maintenance</h3>
        <p>Availability may be interrupted by maintenance or third-party failures. TrimTime does not guarantee uninterrupted access or a specific number of customer bookings.</p>

        <h3>16. Intellectual Property</h3>
        <p>TrimTime retains its software, branding and interface rights. Owners retain original business content subject to display rights needed for platform operations. Do not copy or reverse engineer the platform.</p>

        <h3>17. Limitation of Liability</h3>
        <p>To the extent permitted by law, TrimTime is not liable for cancellations, inaccurate owner information, disputes, employee issues or indirect losses. Mandatory liability cannot be excluded.</p>

        <h3>18. Indemnification</h3>
        <p>Shop owners are responsible for claims, losses or liabilities arising from unlawful conduct, term breaches, customer-information misuse or failure to fulfill business obligations.</p>

        <h3>19. Changes to Terms</h3>
        <p>TrimTime may update these terms. Material changes will be communicated and required acceptance will be requested before affected services continue.</p>

        <h3>20. Governing Law and Jurisdiction</h3>
        <p>These terms are governed by Indian law. Subject to mandatory requirements, disputes are subject to competent courts in Tamil Nadu, India.</p>

        <h3>21. Contact Information</h3>
        <p>Platform: TrimTime<br />Email: [Insert Official Business Email]<br />Website: [Insert Official Website]<br />Address: [Insert Business Address]</p>

        <p className="owner-terms-confirmation">By selecting “I Agree”, you confirm that you are authorized to register the business and have read and accepted these Barber Shop Owner Terms &amp; Conditions.</p>
      </article>
      <div className="terms-action">
        {!ownerTermsReachedEnd && <small>Scroll to the end to accept the terms.</small>}
        <button type="button" disabled={!ownerTermsReachedEnd} className="owner-terms-agree" onClick={()=>{ownerTermsAgree(true);ownerTermsReachedEndSet(false);window.history.back();}}>
          <span>I Agree</span><span aria-hidden="true">✓</span>
        </button>
      </div>
    </BottomSheet>}
      </form>
    );
  }

  if (basic) return (
    <form className="salon-basic" onSubmit={event => {
      event.preventDefault();
      if (validName && data.ownerName.trim() && user.phone && !busy) {
        setBasic(false);
        window.scrollTo(0, 0);
      }
    }}>
      <header>
        <button type="button" aria-label="Back to profile" onClick={onBack}>
          <svg width="15" height="20" viewBox="0 0 16 20" aria-hidden="true"><path d="M11 4 5 10l6 6" stroke="currentColor" strokeWidth="3" fill="none"/></svg>
        </button>
        <div><h1>Set up your salon</h1><p>Let's get your shop online.</p></div>
      </header>
      <div className="basic-progress" aria-hidden="true"><span/><span/><span/></div>
      <strong>Step 1 of 3</strong>
      <label>Salon name
        <input required minLength={2} maxLength={120} value={data.name} autoComplete="organization"
          onChange={event => setData({ ...data, name: event.target.value })}/>
      </label>
      <label>Owner / manager name
        <input required maxLength={120} autoComplete="name" value={data.ownerName}
          onChange={event => setData({ ...data, ownerName: event.target.value })}/>
      </label>
      <div className="basic-phone">
        {user.phone && <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="m2 10 5 5L18 4" fill="none" stroke="currentColor" strokeWidth="2"/></svg>}
        <div><b>{user.phone ? "Mobile number verified" : "Mobile verification required"}</b>
          <p>{user.phone ? "Use your existing account" : "Verify your mobile in Profile to continue."}</p></div>
      </div>
      <label>Email (optional)
        <input type="email" maxLength={254} placeholder="Enter email address" autoComplete="email" value={data.email}
          onChange={event => setData({ ...data, email: event.target.value })}/>
      </label>
      <p>Add services, staff and photos any time<br/>after your salon is created.</p>
      <button className="basic-next" disabled={busy || !validName || !data.ownerName.trim() || !user.phone}>Continue</button>
    </form>
  );

  return (
    <form className="salon-basic salon-location" onSubmit={event => {
      event.preventDefault();
      if (!canCreate) return;
      setConfirmed(true);
      window.scrollTo(0, 0);
    }}>
      <header>
        <button type="button" aria-label="Back to basic details" onClick={() => {
          job.current?.abort();
          setBusyLocation(false);
          setConfirmed(false);
          setSearching(false);
          setBasic(true);
        }}>
          <svg width="15" height="20" viewBox="0 0 16 20" aria-hidden="true"><path d="M11 4 5 10l6 6" stroke="currentColor" strokeWidth="3" fill="none"/></svg>
        </button>
        <div><h1>Set shop location</h1><p>Make it easy for customers to find you.</p></div>
      </header>
      <div className="basic-progress" aria-hidden="true"><span/><span/><span/></div>
      <strong>Step 2 of 3</strong>
      <button type="button" className="shop-gps" disabled={busy || busyLocation}
        onClick={() => locate("gps")}>{busyLocation ? "Finding your shop…" : "Use my current location"}</button>
      <Suspense fallback={<p>Loading map…</p>}>
        <MapView center={pin} userLocation={pin} userLocationLabel="Shop location" zoom={pin ? 16 : 5}
          selectable={!busy} onPick={point => locate("pin", point)} />
      </Suspense>
      <label>Shop address
        <textarea ref={addressField} id="shop-address" required minLength={4} maxLength={300} rows={2} value={data.address}
          disabled={busy || busyLocation} onChange={editAddress} placeholder="Street, locality, city and PIN" />
      </label>
      <div className="shop-links">
        <button type="button" disabled={busy || busyLocation} onClick={() => addressField.current.focus()}>Edit address</button>
        <button type="button" disabled={busy || busyLocation} onClick={() => setSearching(!searching)}
          aria-expanded={searching}>{searching ? "Close search" : "Search manually"}</button>
      </div>
      {searching && <div className="shop-search">
        <input autoFocus type="search" aria-label="Search address" placeholder="Search address" value={search}
          onChange={event => setSearch(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (search.trim() && !busyLocation) void locate("search");
            }
          }} />
        <button type="button" disabled={!search.trim() || busyLocation} onClick={() => locate("search")}>Search</button>
      </div>}
      <p role="status">{locationMessage || (pin && validAddress ? "Address filled from your selected location. Adjust the pin or edit if needed." :
        "Use your current location, search or tap the map to select your shop.")}</p>
      <button type="submit" className="basic-next" disabled={!canCreate}>
        Confirm location
      </button>
    </form>
  );
}
