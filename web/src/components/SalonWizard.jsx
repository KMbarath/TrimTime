import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import BottomSheet from "./BottomSheet.jsx";
import { readDeviceLocation } from "./location.js";
const MapView = lazy(() => import("./MapView.jsx"));
const key = import.meta.env.VITE_GEOAPIFY_KEY;
const steps = ["Business", "Location", "Review"];
const addressFields = ["address", "locality", "city", "district", "state", "pinCode", "country"];
const ownerTermsVersion = "owner-2026-12-25";

async function geocode(path, params, signal) {
  const query = new URLSearchParams({ ...params, apiKey:key, format:"json", limit:"1" });
  const response = await fetch("https://api.geoapify.com/v1/geocode/"+path+"?"+query, {signal});
  const place = response.ok && (await response.json()).results?.[0];
  if (!place || !Number.isFinite(place.lat) || !Number.isFinite(place.lon)) throw new Error();
  return place;
}

export default function SalonWizard({ application, user, submit, busy }) {
  const draftKey = `trimtime.owner-draft.${user?.id || "anonymous"}`;
  const [data, set] = useState(() => {
    let draft = null;
    try { draft = JSON.parse(localStorage.getItem(draftKey) || "null"); } catch {}
    return {
      contactName: user.displayName || "", businessPhone: user.phone || "", businessEmail: user.email || "",
      salonName: "", category: "Unisex salon", address: "", locality: "", city: "", pinCode: "",
      hours: "9 AM – 9 PM",
      ...draft,
      ...application
    };
  });
  const [step, go] = useState(0);
  const [prompt, ask] = useState(false);
  const [editing, edit] = useState(Boolean(application));
  const [pin, mark] = useState(application ? {latitude:+application.latitude,longitude:+application.longitude}:null);
  const [confirmed, confirm] = useState(false);
  const [note, notify] = useState("");
  const [search, query] = useState("");
  const [locating, locate] = useState(false);
  const [ownerTermsAgreed, ownerTermsAgree] = useState(false);
  const [ownerTermsOpen, ownerTermsOpenSheet] = useState(false);
  const [ownerTermsReachedEnd, ownerTermsReachedEndSet] = useState(false);
  const asked = useRef(Boolean(application)), job = useRef(), heading = useRef();
  const ownerTermsContentRef = useRef(null);
  function cancel() { job.current?.abort(); locate(false); }
  useEffect(()=>()=>job.current?.abort(),[]);
  useEffect(()=>{ heading.current?.focus(); },[step]);
  useEffect(() => {
    if (!ownerTermsOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const element = ownerTermsContentRef.current;
      if (element && element.scrollHeight <= element.clientHeight) ownerTermsReachedEndSet(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [ownerTermsOpen]);
  useEffect(() => {
    try { localStorage.setItem(draftKey, JSON.stringify({ ...data, ...pin })); } catch {}
  }, [data, pin]);
  function saveDraft() {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ ...data, ...pin }));
      notify("Draft saved on this device.");
    } catch {
      notify("Could not save the draft on this device.");
    }
  }
  function move(next) {
    cancel(); notify(""); go(next);
    if(next===1 && !asked.current){asked.current=true; ask(true);}
  }
  const full = addressFields.map(k=>data[k]?.trim()).filter(Boolean).join(", ");
  const business = data.salonName?.trim().length>=2 && data.category && data.contactName?.trim() &&
    /^\+?[1-9]\d{7,14}$/.test(data.businessPhone?.trim()) &&
    (!data.businessEmail || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.businessEmail.trim()));
  const valid = pin && data.address?.trim() && data.city?.trim() && /^\d{6}$/.test(data.pinCode);
  function field(k,label,required=false,type="text") {
    return <label className="field" key={k}><span>{label}{required?" *":""}</span>
      <input required={required} type={type} maxLength={k==="pinCode"?6:150} inputMode={k==="pinCode"?"numeric":undefined}
        value={data[k] || ""} onChange={e=>{
          if(step===1){cancel(); confirm(false);}
          set({...data,[k]:e.target.value});
        }}/></label>;
  }
  function start(){
    cancel(); confirm(false); notify(""); edit(true);
    job.current=new AbortController();
    return job.current.signal;
  }
  function fill(place){
    set(old=>({...old,address:place.address_line1 || place.street || "", locality:place.suburb || place.neighbourhood || "",
      city:place.city || place.town || place.village || "", district:place.county || place.district || "",
      state:place.state || "", pinCode:place.postcode || "", country:place.country || ""}));
  }
  async function pick(point,warning=""){
    const signal=start(); mark(point); notify(warning);
    if(!key){notify(warning+" Check the pin and enter the address manually.");return;}
    await new Promise(r=>setTimeout(r,650));
    if(signal.aborted)return;
    try {
      const place=await geocode("reverse",{lat:point.latitude,lon:point.longitude},signal);
      if(!signal.aborted)fill(place);
    }catch {if(!signal.aborted)notify(warning+" Address lookup unavailable. Enter or correct the address manually.");}
  }
  function current(){
    ask(false);
    const signal=start();
    function failed(error){
      if(signal.aborted)return;
      locate(false);
      notify(({1:"Location permission denied.",3:"Location timed out."}[error?.code] || "Location unavailable.")+" Enter the address and tap the map.");
    }
    if(!navigator.geolocation)return failed();
    locate(true);
    readDeviceLocation(navigator.geolocation).then((coords)=>{
      if(signal.aborted)return;
      locate(false);
      pick({latitude:coords.latitude,longitude:coords.longitude},
        coords.accuracy>100?"Approximate location. Adjust the pin before confirming.":"");
    }).catch(failed);
  }
  async function find(){
    const signal=start(); locate(true);
    try{
      const place=await geocode("search",{text:search.trim(),filter:"countrycode:in"},signal);
      if(!signal.aborted){mark({latitude:place.lat,longitude:place.lon});fill(place);}
    }catch{if(!signal.aborted)notify("No result. Enter your address and tap the map.");}
    finally{if(!signal.aborted)locate(false);}
  }
  function next(e){
    e.preventDefault();
    if(!business){notify("Enter the salon name, category, contact name and a valid business phone and email if supplied.");return;}
    if(step===0)return move(1);
    if(!valid || !confirmed){notify("Check the address, city and six-digit PIN, then confirm the map point.");return;}
    if(step===1)return move(2);
    if(step===2 && !ownerTermsAgreed){notify("Read and accept the Barber Shop Owner Terms & Conditions before submission.");return;}
    if(!busy)submit({
      ...data,
      ...pin,
      address:[data.address,data.district,data.state,data.country].filter(Boolean).join(", "),
      ownerTermsAccepted:true,
      ownerTermsAcceptedAt:new Date().toISOString(),
      ownerTermsVersion,
    });
  }
  const map = <Suspense fallback={<p>Loading map…</p>}><MapView locations={[]} center={pin} userLocation={pin}
    selectable={step===1} onPick={point=>pick(point)} className="owner-onboarding-map"/></Suspense>;
  return <form className="owner-onboarding-form salon-wizard" onSubmit={next}>
    <nav className="owner-onboarding-tabs" aria-label="Application progress">{steps.map((label,i)=><button type="button" key={label}
      disabled={busy || i>step} aria-current={i===step?"step":undefined} onClick={()=>move(i)}>{label}{i<step?" ✓":""}</button>)}</nav>
    <section className="card stack-form">
      <h2 ref={heading} tabIndex={-1}>{["Salon details","Where is your salon?","Review your application"][step]}</h2>
      {application?.reviewNotes && <p>{application.reviewNotes}</p>}
      {step===0 && <>
        {field("salonName","Salon name",true)}
        <label className="field"><span>Business category *</span><select required value={data.category||""} onChange={e=>set({...data,category:e.target.value})}>
          <option value="">Choose category</option>{["Unisex salon","Men's salon","Women's salon","Barber shop"].map(c=><option key={c}>{c}</option>)}</select></label>
        {field("contactName","Contact person name",true)}
        {field("businessPhone","Business phone",true,"tel")}
        {field("businessEmail","Business email",false,"email")}
        <label className="field"><span>Hours</span><input value={data.hours || "9 AM – 9 PM"} maxLength={80} onChange={e=>set({...data,hours:e.target.value})} /></label>
        <p className="owner-onboarding-status-note">Application status: Draft. Operations unlock only after authorized approval.</p>
        <button type="button" className="owner-onboarding-draft-button" disabled={busy} onClick={saveDraft}>Save draft</button>
      </>}
      {step===1 && <>
        <p>Set your salon location so nearby customers can find your business.</p>
        <button type="button" disabled={locating} className="button" onClick={current}>{locating?"Locating…":"Use my current location"}</button>
        {!editing ? <button type="button" className="button button-quiet" onClick={()=>edit(true)}>Search or enter address manually</button> : <>
          {key && <><label className="field">Search for a place<input value={search} onChange={e=>query(e.target.value)}/></label>
            <button className="button button-quiet" type="button" disabled={locating||!search.trim()} onClick={find}>Search address</button>
            <small>Address lookup by <a href="https://www.geoapify.com/">Geoapify</a></small></>}
          {map}
          <small>Tap the map to position or adjust your salon pin.</small>
          {field("address","Street address",true)}
          {field("locality","Locality")}{field("city","City or town",true)}
          {field("district","District")}{field("state","State")}{field("pinCode","PIN code",true)}{field("country","Country")}
          <p>{full}</p>
          <button type="button" className="button" disabled={!valid || locating || confirmed}
            onClick={()=>{cancel();confirm(true);notify("");}}>{confirmed?"Location confirmed ✓":"Confirm Location"}</button>
        </>}
      </>}
      {step===2 && <>
        <h3>{data.salonName}</h3><p>{data.category} · {data.contactName}</p><p>{data.businessPhone} {data.businessEmail}</p>
        <button type="button" disabled={busy} className="button button-quiet" onClick={()=>move(0)}>Edit Business</button>
        <h3>Selected location</h3>{map}<p>{full}</p>
        <button type="button" disabled={busy} className="button button-quiet" onClick={()=>move(1)}>Edit Location</button>
        <p>Your salon application will be reviewed by a Super Admin before your owner account is activated.</p>
        <div className="owner-terms-agreement">
          <label>
            <input type="checkbox" checked={ownerTermsAgreed} readOnly aria-label="Owner Terms accepted" />
            <span>I have read and agree to the Barber Shop Owner Terms &amp; Conditions.</span>
          </label>
          <button type="button" onClick={()=>{ownerTermsReachedEndSet(false);ownerTermsOpenSheet(true);}}>Read owner terms</button>
        </div>
      </>}
      {note && <p role="status">{note}</p>}
      {step>0 && <button type="button" disabled={busy} className="button button-quiet" onClick={()=>move(step-1)}>Back to {steps[step-1]}</button>}
      <button key={step} type="submit" disabled={busy || (step===1&&!confirmed) || (step===2&&!ownerTermsAgreed)} className="button owner-onboarding-submit">
        {busy?"Submitting…":["Continue to Location","Continue to Review","Submit for verification"][step]}</button>
    </section>
    {prompt && <BottomSheet title="Use your current location?" onClose={()=>ask(false)}>
      <div className="stack-form"><p>If you are currently at your salon, use your device location to automatically find its address.</p>
      <button type="button" className="button" onClick={current}>Use my current location</button>
      <button type="button" className="button button-quiet" onClick={()=>{ask(false);edit(true);}}>Enter location manually</button></div>
    </BottomSheet>}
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
        {ownerTermsReachedEnd && <button type="button" className="owner-terms-agree" onClick={()=>{ownerTermsAgree(true);ownerTermsReachedEndSet(false);ownerTermsOpenSheet(false);}}>
          <span>I Agree</span><span aria-hidden="true">✓</span>
        </button>}
      </article>
    </BottomSheet>}
  </form>;
}
