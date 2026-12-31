import { Checkout, BookingResult, PaymentSettings, Subscription, Collections, PaymentReceipt, outstanding } from "./Billing";
import AppointmentSummary, { PaymentChoice, checkoutPrice } from "./AppointmentSummary";
import {AccountSecurity} from "./PasswordFields.jsx";
import {Preview,Ticket,MyToken,arrivalLabel,clock as queueClock} from "./LiveQueue.jsx";
import "./live-owner.css";
import {ServiceCard,ServiceEditor} from "./ServiceEditor.jsx";
import {Setup,NewBarber,BranchList,BranchForm} from "./OwnerSetup.jsx";
import BusinessHours from "./BusinessHours.jsx";
import SmartServices from "./SmartServices.jsx";
import { ProfilePhoto, PrivatePhoto, ImageAdmin, PhotoManager, photoUrl, Cover } from "./Photos.jsx";
import SalonWizard from "./SalonWizard.jsx";
import SignIn from "./SignIn.jsx";
import React, { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { API_BASE_URL, refreshSession, request } from "../api.js";
import { QRCodeSVG } from "qrcode.react";
import {
  Card,
  EmptyState,
  Feedback,
  Field,
  formatCurrency,
  formatDate,
  readField,
  SelectField,
  StatusPill
} from "./ui.jsx";
import BottomSheet from "./BottomSheet.jsx";
import useMapLocation from "./useMapLocation.js";
import DiscoveryFilters, { emptyDiscoveryFilters } from "./DiscoveryFilters.jsx";
import SalonDetailsSheet from "./SalonDetailsSheet.jsx";
import { forwardGeocode, readDeviceLocation, reverseGeocode } from "./location.js";

const MapView = lazy(() => import("./MapView.jsx"));
const MapViewFallback = () => <div className="map-view map-view-loading" role="status">Loading interactive map…</div>;
const geoapifyKey = import.meta.env.VITE_GEOAPIFY_API_KEY || import.meta.env.VITE_GEOAPIFY_KEY || "";

function loadRazorpayCheckout() {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  const existing = document.querySelector('script[data-trimtime-razorpay="true"]');
  if (existing) return new Promise((resolve, reject) => {
    existing.addEventListener("load", () => resolve(window.Razorpay), { once: true });
    existing.addEventListener("error", () => reject(new Error("Razorpay Checkout could not be loaded.")), { once: true });
  });
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.dataset.trimtimeRazorpay = "true";
    script.onload = () => window.Razorpay
      ? resolve(window.Razorpay)
      : reject(new Error("Razorpay Checkout did not initialize."));
    script.onerror = () => { script.remove(); reject(new Error("Razorpay Checkout could not be loaded.")); };
    document.head.appendChild(script);
  });
}

const activeVisitStatuses = new Set(["requested", "on_the_way", "checked_in", "waiting", "assigned", "serving", "paused"]);
const staleWaitEstimateAfterMs = 15 * 60 * 1000;

function salonIsBookable(salon) {
  return !salon.status || salon.status === "active";
}

function localDateTimeToIso(value, timeZone = "Asia/Kolkata") {
  const [year, month, day, hour, minute] = value.split(/[-T:]/).map(Number);
  const wallTime = Date.UTC(year, month - 1, day, hour, minute);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  let instant = wallTime;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant))
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]));
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    instant -= represented - wallTime;
  }
  return new Date(instant).toISOString();
}

function dateAtTimezone(timeZone = "Asia/Kolkata", date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date)
    .filter((part) => part.type !== "literal")
    .map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function dateOffset(date, offset) {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + offset));
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`;
}

function formatScheduleTime(value) {
  const match = String(value || "").match(/^(\d{1,2}):(\d{2})/);
  if (!match) return value || "—";
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return value;
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function formatAppointmentSummary(value, timeZone = "Asia/Kolkata") {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  const dateLabel = dateAtTimezone(timeZone, date) === dateAtTimezone(timeZone)
    ? "Today"
    : new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone }).format(date);
  const timeLabel = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).format(date);
  return `${dateLabel} · ${timeLabel}`;
}

function discoveryPath({ query, location, filters, sort, origin, bounds, offset = 0 }) {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  if (location.trim()) params.set("location", location.trim());
  for (const key of ["service", "category", "minPrice", "maxPrice", "minRating", "radiusKm", "maxWait"]) {
    if (filters[key] !== "") params.set(key === "radiusKm" ? "radiusKm" : key, filters[key]);
  }
  if (filters.openNow) params.set("openNow", "true");
  if (filters.available) params.set("available", "true");
  if (filters.appointmentAvailable) params.set("appointmentAvailable", "true");
  if (origin) {
    params.set("latitude", origin.latitude);
    params.set("longitude", origin.longitude);
  }
  if (bounds) params.set("bounds", [bounds.west, bounds.south, bounds.east, bounds.north].join(","));
  params.set("sort", sort);
  params.set("limit", "40");
  params.set("offset", String(offset));
  return `/api/discovery?${params}`;
}

function ServiceName({ serviceIds, serviceId, services }) {
  const ids = serviceIds || (serviceId ? [serviceId] : []);
  const names = ids.map((id) => services.find((service) => service.id === id)?.name).filter(Boolean);
  return <>{names.length ? names.join(", ") : "Service details unavailable"}</>;
}

function safeImageSource(source) {
  if (typeof source !== "string" || !source.trim()) return null;
  try {
    const image = new URL(source, window.location.origin);
    return image.protocol === "https:" || image.origin === window.location.origin ? image.href : null;
  } catch {
    return null;
  }
}

function safeImageUrl(location) {
  return photoUrl(location?.photoIds?.[0])
    || safeImageSource(location?.imageUrl || location?.coverImageUrl || location?.photoUrl);
}

function paidSummary(payments,visitId) {
  const paid=payments.filter(p=>(p.visitId||p.visit_id)===visitId && p.status==="paid");
  if(!paid.length) return null;
  return {...paid[0],id:paid.length===1?paid[0].id:null,
    method:paid.map(p=>p.method||p.paymentMethod||"recorded").join(" + "),
    amount:paid.reduce((sum,p)=>sum+Math.round(Number(p.amount??p.amountInr??p.amount_inr)*100),0)/100};
}

function CustomerVisitTracker({
  visit, salon, barbers, services, payment, reviewed, reviewVisitId, reviewRating, reviewComment,
  setReviewRating, setReviewComment, onSubmitReview, onCancelReview, onStartReview,
  onClose, onTheWay, onLate, onCheckIn, onCancel, onReschedule, onScanQr, onViewHistory,
  busy, error, syncError, lastRefreshAt
}) {
  const dialogRef = useRef(null);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [isOnline, setIsOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const status = visit.status;
  const isComplete = status === "completed";
  const isNoShow = status === "no_show";
  const isCancelled = status === "cancelled";
  const isTerminal = isComplete || isNoShow || isCancelled;
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (isTerminal) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 10000);
    const updateOnline = () => setIsOnline(typeof navigator === "undefined" || navigator.onLine);
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    };
  }, [isTerminal]);

  const imageUrl = safeImageSource(salon?.imageUrl || salon?.coverImageUrl || salon?.photoUrl);
  const address = [salon?.locality, salon?.city].filter(Boolean).join(", ") || salon?.address;
  const timeZone = salon?.timezone || "Asia/Kolkata";
  const isOnTheWay = ["on_the_way", "checked_in", "waiting", "assigned", "serving", "paused", "completed"].includes(status);
  const isArrived = Boolean(visit.physicalCheckedIn);
  const serviceStarted = ["serving", "paused", "completed"].includes(status);
  const estimatedTurn = visit.estimatedTurnAt || visit.estimatedStartAt;
  const waitMinutes = Number(visit.estimatedWaitMinutes);
  const hasWaitEstimate = visit.estimatedWaitMinutes !== undefined
    && visit.estimatedWaitMinutes !== null && visit.estimatedWaitMinutes !== ""
    && Number.isFinite(waitMinutes) && waitMinutes >= 0;
  const queuePosition = Number(visit.position);
  const hasPosition = visit.position !== undefined && visit.position !== null
    && Number.isFinite(queuePosition) && queuePosition > 0;
  const assignedBarberId = readField(visit, "assignedBarberId", "assigned_barber_id", "barberId", "barber_id");
  const assignedBarber = barbers.find((barber) => barber.id === assignedBarberId);
  const lastRefreshMs = lastRefreshAt == null ? NaN : Number(lastRefreshAt);
  const refreshAge = Number.isFinite(lastRefreshMs) ? Math.max(0, now - lastRefreshMs) : NaN;
  const refreshAgeLabel = !Number.isFinite(refreshAge)
    ? "not available"
    : refreshAge < 60000 ? "just now" : `${Math.floor(refreshAge / 60000)} min ago`;
  const offline = !isOnline || Boolean(syncError);
  const stale = !Number.isFinite(refreshAge) || refreshAge > 45000;
  const freshnessMessage = offline
    ? `Connection issue. Showing the last server update from ${refreshAgeLabel}.`
    : stale
      ? `Queue data may be stale. Last server update: ${refreshAgeLabel}.`
      : `Updated ${refreshAgeLabel} · Refreshes automatically every 15 seconds.`;
  const onTheWayAt = readField(visit, "onTheWayAt", "on_the_way_at")
    || (status === "on_the_way" ? visit.updatedAt : null);
  const calledAt = readField(visit, "calledAt", "called_at")
    || (status === "assigned" ? visit.updatedAt : null);
  const completedAt = readField(visit, "completedAt", "completed_at")
    || (isComplete ? visit.updatedAt : null);
  const arrivalLabels = {
    early: "Arrival recorded as early by the salon.",
    on_time: "Arrival recorded as on time by the salon.",
    late_grace: "Arrival recorded within the salon's grace window.",
    late: "Arrival recorded as late by the salon."
  };
  const arrivalClassification = readField(visit, "arrivalClassification", "arrival_classification");
  const timeLabel = (value) => {
    if (!value || Number.isNaN(new Date(value).getTime())) return "Unavailable";
    return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(value));
  };
  const steps = [
    { title: "Queue joined", detail: visit.createdAt ? formatDate(visit.createdAt, { timeZone }) : "Time unavailable", complete: true, current: ["requested", "waiting"].includes(status) },
    { title: "On the way", detail: onTheWayAt ? formatDate(onTheWayAt, { timeZone }) : isOnTheWay ? "The salon has been notified" : "Head to the salon when ready", complete: isOnTheWay, current: status === "on_the_way" },
    { title: "Arrived at salon", detail: isArrived ? (visit.checkedInAt ? formatDate(visit.checkedInAt, { timeZone }) : "Arrival confirmed by the server") : "Check in at the front desk", complete: isArrived, current: isArrived && !serviceStarted },
    { title: "Barber called", detail: calledAt ? formatDate(calledAt, { timeZone }) : assignedBarber ? "Your barber is assigned" : "Waiting for a barber assignment", complete: ["assigned", "serving", "paused", "completed"].includes(status), current: status === "assigned" },
    { title: "In service", detail: serviceStarted ? "Service status is confirmed by the salon" : "Service begins when the salon updates your visit", complete: serviceStarted, current: ["serving", "paused"].includes(status) },
    { title: "Completed", detail: completedAt ? formatDate(completedAt, { timeZone }) : "Waiting for salon confirmation", complete: isComplete, current: isComplete }
  ];

  if(!isTerminal)return <dialog ref={dialogRef} className="customer-tracker-overlay" aria-label="Live queue" onCancel={e=>{e.preventDefault();onClose()}}>
    <MyToken cover={safeImageUrl(salon)} visit={visit} salon={salon} services={services} close={onClose} travel={onTheWay} late={onLate} arrive={onCheckIn} cancel={onCancel} scan={onScanQr} busy={busy} error={error||syncError} reschedule={onReschedule}/>
  </dialog>;
  return (
    <dialog ref={dialogRef} className="customer-tracker-overlay" aria-label="Live visit tracker"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="customer-tracker-header">
        <button type="button" className="tracker-close" onClick={onClose} aria-label="Back to bookings">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5m7 7-7-7 7-7" /></svg>
        </button>
        <div className="tracker-brand"><span aria-hidden="true">✂</span> BYS</div>
        <span aria-hidden="true" />
        <h1>{isComplete ? "Visit complete" : isNoShow ? "No-show" : isCancelled ? "Visit cancelled" : "Live queue"}
          {!isTerminal && <span className={`tracker-live${offline ? " offline" : ""}`}><i />{offline ? "Offline" : "Live"}</span>}
        </h1>
      </header>
      <main className="customer-tracker-content">
        <section className="tracker-salon-card">
          {imageUrl ? <img src={imageUrl} alt="" /> : <div className="tracker-salon-placeholder" aria-hidden="true">{(salon?.name || "B").trim().slice(0, 1).toUpperCase()}</div>}
          <div className="tracker-salon-name"><h2>{salon?.name || "Salon visit"}</h2><p>{address || "Location details unavailable"}</p></div>
          {visit.tokenNumber && <div className="tracker-token"><span>Token</span><strong>{visit.tokenNumber}</strong></div>}
        </section>
        {isTerminal
          ? <section className={`tracker-terminal-summary${isComplete ? " complete" : ""}`} role="status">
              <span aria-hidden="true">{isComplete ? "✓" : isNoShow ? "!" : "×"}</span>
              <div>
                <strong>{isComplete ? "Visit completed" : isNoShow ? "Visit marked as no-show" : "Visit cancelled"}</strong>
                <small>{isComplete
                  ? completedAt ? `Completed ${timeLabel(completedAt)}` : "The salon marked this visit complete."
                  : isNoShow ? "The salon recorded this visit as a no-show."
                    : "This visit was cancelled by the server."}</small>
              </div>
            </section>
          : <>
              <section className="tracker-wait-card" aria-label="Server-provided queue wait estimate">
                <div className="tracker-wait-ring">
                  <svg aria-hidden="true" viewBox="0 0 180 180"><circle cx="90" cy="90" r="77" /></svg>
                  <div><span>Estimated wait</span><strong>{hasWaitEstimate ? `${waitMinutes} min` : "Unavailable"}</strong></div>
                </div>
                <p>Server estimate · not a guaranteed start time</p>
              </section>
              <section className="tracker-queue-facts">
                <article><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="8" r="3" /><path d="M3.5 19v-1.2a5.5 5.5 0 0 1 11 0V19M16 5.5a3 3 0 0 1 0 5.8M18 14a4 4 0 0 1 2.5 3.8V19" /></svg><strong>{hasPosition ? queuePosition === 1 ? "Next" : `${queuePosition - 1}` : "—"}</strong><small>{hasPosition ? queuePosition === 1 ? "Next up" : "Ahead of you" : "Position unavailable"}</small></article>
                <article><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="16" rx="3" /><path d="M7.5 3v4M16.5 3v4M3.5 10h17" /></svg><strong>{estimatedTurn ? timeLabel(estimatedTurn) : "—"}</strong><small>{estimatedTurn ? "Estimated turn" : "Turn time unavailable"}</small></article>
              </section>
            </>}
        <p className="tracker-barber"><span>Barber</span><strong>{assignedBarber?.name || "Not assigned yet"}</strong></p>
        <p className="tracker-service"><span>YOUR SERVICE</span><strong><ServiceName serviceIds={visit.serviceIds} serviceId={visit.serviceId} services={services} /></strong></p>
        {!isTerminal && <p className={`tracker-freshness${offline || stale ? " stale" : ""}`} role="status" aria-live="polite">{freshnessMessage}</p>}
        {arrivalClassification && <p className="tracker-arrival-result">{arrivalLabels[arrivalClassification] || `Arrival recorded: ${arrivalClassification.replaceAll("_", " ")}.`}</p>}
        <ol className="tracker-timeline" aria-label="Visit progress">
          {steps.map((step) => (
            <li className={`${step.complete ? "complete" : ""}${step.current ? " current" : ""}`} key={step.title}>
              <span className="tracker-step-mark" aria-hidden="true">{step.complete ? "✓" : ""}</span>
              <div><strong>{step.title}</strong><small>{step.detail}</small></div>
            </li>
          ))}
        </ol>
        {!isArrived && !isTerminal && <p className="tracker-arrival-note">On the way is not check-in. Confirm arrival only when you're physically at the salon.</p>}
        {isComplete && (
          <section className="tracker-completion-card" aria-labelledby="tracker-completion-heading">
            <h2 id="tracker-completion-heading">Visit receipt</h2>
            {payment
              ? <div className="tracker-receipt">
                  <strong>{checkoutPrice(payment.amount ?? payment.amountInr ?? payment.amount_inr)}</strong>
                  <span>Received · {(payment.method || payment.paymentMethod || "payment").toUpperCase()}</span>
                  <small>{payment.createdAt ? `Recorded ${formatDate(payment.createdAt, { timeZone })}` : "Payment recorded by the salon"}</small>
                  {payment.id && <small>Reference {payment.id}</small>}
                </div>
              : <p>No paid receipt has been recorded by the salon yet.</p>}
            {reviewed
              ? <p className="tracker-review-done">Review submitted for this visit.</p>
              : reviewVisitId === visit.id
                ? <form className="tracker-review-form" onSubmit={onSubmitReview}>
                    <SelectField label="Rating" value={reviewRating} onChange={(event) => setReviewRating(event.target.value)} required>
                      {[5, 4, 3, 2, 1].map((rating) => <option value={rating} key={rating}>{rating} / 5</option>)}
                    </SelectField>
                    <Field label="Comment (optional)">
                      <textarea value={reviewComment} maxLength={2000} onChange={(event) => setReviewComment(event.target.value)} rows={3} />
                    </Field>
                    <div className="button-row">
                      <button className="button button-primary" disabled={busy} type="submit">{busy ? "Submitting…" : "Submit review"}</button>
                      <button className="button button-secondary" disabled={busy} type="button" onClick={onCancelReview}>Cancel</button>
                    </div>
                  </form>
                : <button type="button" className="button button-secondary tracker-review-action" onClick={onStartReview}>Leave a review</button>}
          </section>
        )}
      </main>
      <footer className="customer-tracker-actions">
        {error && <Feedback error={error} />}
        {status === "requested" && <button type="button" className="button button-primary" disabled={busy} onClick={onTheWay}>I'm on my way <span aria-hidden="true">→</span></button>}
        {!isArrived && !isTerminal && <button type="button" className="button button-secondary" disabled={busy} onClick={onCheckIn}>I've arrived</button>}
        {!isArrived && !isTerminal && <button type="button" className="button button-secondary" disabled={busy} onClick={onScanQr}>Scan salon QR</button>}
        {onReschedule && !isTerminal && <button type="button" className="button button-secondary" disabled={busy} onClick={onReschedule}>Reschedule appointment</button>}
        {isComplete && <button type="button" className="button button-primary" onClick={onViewHistory}>View history and receipts</button>}
        {(isNoShow || isCancelled) && <button type="button" className="button button-secondary" onClick={onViewHistory}>View visit history</button>}
        {!isTerminal && !cancelConfirmOpen && <button type="button" className="tracker-cancel" disabled={busy} onClick={() => setCancelConfirmOpen(true)}>Cancel visit</button>}
        {!isTerminal && cancelConfirmOpen && (
          <div className="tracker-cancel-confirm" role="group" aria-label="Confirm visit cancellation">
            <p>The salon's cancellation policy will be checked by the server. Your visit stays unchanged if cancellation is not allowed.</p>
            <button type="button" className="button button-primary" disabled={busy} onClick={onCancel}>{busy ? "Cancelling…" : "Confirm cancellation"}</button>
            <button type="button" className="tracker-cancel" disabled={busy} onClick={() => setCancelConfirmOpen(false)}>Keep visit</button>
          </div>
        )}
      </footer>
    </dialog>
  );
}

function QrWalkInScreen({
  visits, appointments, setPage, initialCode, onCodeConsumed, onStartVisit, onOpenTracker
}) {
  const [branchCode, setBranchCode] = useState(initialCode || "");
  const [matches, setMatches] = useState([]);
  const [selectedLocation, setSelectedLocation] = useState(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [error, setError] = useState("");
  const [verifying, setVerifying] = useState(false);
  const videoRef = useRef(null);
  const verifyLock = useRef(false);
  const processedInitialCode = useRef("");

  async function verifyBranchValue(value) {
    const code = String(value || "").trim();
    if (!code || verifyLock.current) return;
    verifyLock.current = true;
    setVerifying(true);
    setError("");
    setSelectedLocation(null);
    setMatches([]);
    try {
      const result = await request("/api/public/branch-preview", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      const locations = result.locations || [];
      if (locations.length === 1) setSelectedLocation(locations[0]);
      else if (locations.length > 1) setMatches(locations);
      else setError("No active branch matches this code. Ask staff for help.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      verifyLock.current = false;
      setVerifying(false);
    }
  }

  useEffect(() => {
    if (!initialCode || processedInitialCode.current === initialCode) return;
    processedInitialCode.current = initialCode;
    setBranchCode(initialCode);
    void verifyBranchValue(initialCode);
    onCodeConsumed();
  }, [initialCode]);

  useEffect(() => {
    if (!cameraOpen) return undefined;
    let active = true;
    let stream;
    let scanTimer;
    const startCamera = async () => {
      if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
        setCameraError("Camera scanning is unavailable. Enter the branch code or ask staff for help.");
        setCameraOpen(false);
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false
        });
        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
        const scan = async () => {
          if (!active || !videoRef.current) return;
          try {
            const results = await detector.detect(videoRef.current);
            if (results[0]?.rawValue) {
              const scannedCode = results[0].rawValue;
              setBranchCode(scannedCode);
              setCameraOpen(false);
              void verifyBranchValue(scannedCode);
              return;
            }
            scanTimer = window.setTimeout(scan, 250);
          } catch {
            setCameraError("The camera couldn't read this QR. Enter its branch code manually.");
            setCameraOpen(false);
          }
        };
        void scan();
      } catch (cameraRequestError) {
        const denied = cameraRequestError.name === "NotAllowedError" || cameraRequestError.name === "SecurityError";
        setCameraError(denied
          ? "Camera permission is unavailable. Enter the branch code or ask staff for help."
          : "Couldn't start the camera. Enter the branch code or ask staff for help.");
        setCameraOpen(false);
      }
    };
    void startCamera();
    return () => {
      active = false;
      window.clearTimeout(scanTimer);
      stream?.getTracks().forEach((track) => track.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [cameraOpen]);

  const canScan = typeof window !== "undefined"
    && "BarcodeDetector" in window
    && Boolean(navigator.mediaDevices?.getUserMedia);
  const matchingVisits = selectedLocation ? visits.filter((visit) =>
    visit.salonId === selectedLocation.salonId
    && (visit.branchId || null) === (selectedLocation.branchId || null)
    && visit.appointmentId
    && ["requested", "on_the_way"].includes(visit.status)
    && !visit.physicalCheckedIn) : [];

  function verifyBranch(event) {
    event.preventDefault();
    void verifyBranchValue(branchCode);
  }

  function selectLocation(location) {
    setSelectedLocation(location);
    setMatches([]);
    setError("");
  }

  return (
    <section className="workspace customer-qr-page">
      <header className="customer-qr-heading">
        <button type="button" className="qr-back-button" aria-label="Back to Explore" onClick={() => setPage("explore")}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5m7 7-7-7 7-7" /></svg>
        </button>
        <div><h1>Scan salon QR</h1><p>Walk-in or appointment check-in</p></div>
      </header>
      <div className={`qr-camera-frame${cameraOpen ? " scanning" : ""}`}>
        {cameraOpen
          ? <video ref={videoRef} autoPlay playsInline aria-label="Camera QR scanner" />
          : <button type="button" className="qr-camera-placeholder" disabled={!canScan || verifying} onClick={() => { setCameraError(""); setCameraOpen(true); }}>
              <strong>Align QR in frame</strong>
              {canScan && <small>Tap to open camera</small>}
            </button>}
        <i className="qr-corner top-left" /><i className="qr-corner top-right" /><i className="qr-corner bottom-left" /><i className="qr-corner bottom-right" />
      </div>
      {!canScan && <p className="qr-camera-fallback" role="status">Camera unavailable. Enter the branch code or ask staff for help.</p>}
      {cameraOpen && <div className="qr-camera-actions">
        <button type="button" className="button button-secondary" onClick={() => setCameraOpen(false)}>Stop camera</button>
      </div>}
      {cameraError && <p className="qr-message" role="status">{cameraError}</p>}
      <form id="qr-branch-form" className="qr-code-form" onSubmit={verifyBranch}>
        <label htmlFor="qr-branch-code">Or enter branch code</label>
        <input id="qr-branch-code" autoComplete="off" autoCapitalize="characters" value={branchCode} onChange={(event) => {
          setBranchCode(event.target.value);
          setSelectedLocation(null);
          setMatches([]);
          setError("");
        }} placeholder="e.g. TT-ABC12345" />
        <p>After scan, confirm the salon and choose join queue or check in.</p>
        {error && <Feedback error={error} />}
      </form>
      {verifying && <p className="loading-inline qr-verifying" role="status">Verifying branch…</p>}
      {matches.length > 1 && <section className="qr-branch-options" aria-label="Choose branch">
        <h2>Select your branch</h2>
        {matches.map((location) => <button type="button" key={location.branchId || location.salonId} onClick={() => selectLocation(location)}>
          <strong>{location.branchName || location.name}</strong><span>{[location.locality, location.city].filter(Boolean).join(" · ") || location.address}</span>
        </button>)}
      </section>}
      {selectedLocation && <section className="qr-confirmation">
        <div className="qr-branch-card">
          <span className="qr-branch-mark" aria-hidden="true">✓</span>
          <div><p>Verified branch · {selectedLocation.branchCode}</p><h2>{selectedLocation.branchName || selectedLocation.name}</h2><span>{[selectedLocation.address, selectedLocation.locality, selectedLocation.city].filter(Boolean).join(" · ") || "Address not published"}</span></div>
        </div>
        {matchingVisits.length > 0 && <div className="qr-appointment-checkins">
          <h3>Your appointment at this branch</h3>
          {matchingVisits.map((visit) => {
            const appointment = appointments.find((item) => item.id === visit.appointmentId);
            return <div key={visit.id}>
              <span>{formatDate(appointment?.startAt || appointment?.startsAt || visit.appointmentAt)}</span>
              <button type="button" className="button button-secondary" onClick={() => onOpenTracker(visit.id)}>Open check-in</button>
            </div>;
          })}
        </div>}
        <p className="qr-queue-note">Joining a walk-in opens the visit composer. Your queue visit is created only after you confirm there.</p>
      </section>}
      <button
        type={selectedLocation ? "button" : "submit"}
        form={selectedLocation ? undefined : "qr-branch-form"}
        className="button qr-verify-button"
        disabled={verifying || (!selectedLocation && !branchCode.trim())}
        onClick={selectedLocation ? () => onStartVisit(selectedLocation) : undefined}
      >
        {verifying ? "Verifying…" : selectedLocation ? "Continue to visit composer" : "Verify branch code"}
        <span aria-hidden="true">→</span>
      </button>
    </section>
  );
}

function SalonSelect({ salons, value, onChange, required = true }) {
  return (
    <SelectField label="Salon" value={value} onChange={onChange} required={required}>
      <option value="">Choose a salon</option>
      {salons.map((salon) => <option value={salon.id} key={salon.id}>{salon.name}</option>)}
    </SelectField>
  );
}

function CustomerWorkspace({
  onMobileVerified, page, data, user, refresh, setPage, signOut, dataLoading, syncError, lastRefreshAt,
  qrLaunchCode, setQrLaunchCode, hasOwnerAccess, onSwitchWorkspace, onSalonCreated
}) {
  const salons = data.salons.filter(salonIsBookable);
  const [query, setQuery] = useState("");
  const [locationQuery, setLocationQuery] = useState("");
  const [savedQuery, setSavedQuery] = useState("");
  const [savedDiscovery, setSavedDiscovery] = useState([]);
  const [savedDiscoveryLoading, setSavedDiscoveryLoading] = useState(false);
  const [savedDiscoveryError, setSavedDiscoveryError] = useState("");
  const [savedFilterSheetOpen, setSavedFilterSheetOpen] = useState(false);
  const [savedFilters, setSavedFilters] = useState(emptyDiscoveryFilters);
  const [savedDraftFilters, setSavedDraftFilters] = useState(emptyDiscoveryFilters);
  const [savedSort, setSavedSort] = useState("name");
  const [removedSavedSalon, setRemovedSavedSalon] = useState(null);
  const [discovery, setDiscovery] = useState([]);
  const [discoveryServices, setDiscoveryServices] = useState([]);
  const [discoveryLoading, setDiscoveryLoading] = useState(false);
  const [discoveryError, setDiscoveryError] = useState("");
  const [discoveryHasMore, setDiscoveryHasMore] = useState(false);
  const [discoveryOffset, setDiscoveryOffset] = useState(0);
  const [freshnessClock, setFreshnessClock] = useState(() => Date.now());
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [filters, setFilters] = useState(emptyDiscoveryFilters);
  const [draftFilters, setDraftFilters] = useState(emptyDiscoveryFilters);
  const [sort, setSort] = useState("name");
  const [viewMode, setViewMode] = useState("list");
  const previousViewMode = useRef(viewMode);
  const listScrollPosition = useRef(0);
  const [mapBounds, setMapBounds] = useState(null);
  const [mapViewport, setMapViewport] = useState(null);
  const [searchedBounds, setSearchedBounds] = useState(null);
  const {
    origin, originSource, locationLabel, locationAccuracy, searchingLocation,
    selectingOrigin, promptOpen, highlight, guidance, announcement,
    dismissPrompt, requestCurrentLocation, stopLocationRequest, clearOrigin, toggleMapPick,
    chooseMapLocation, searchLocation
  } = useMapLocation({ userId: user.id, mapOpen: page === "explore" && viewMode === "map", setSort });
  const [selectedLocationId, setSelectedLocationId] = useState(null);
  const [detailLocationId, setDetailLocationId] = useState(null);
  const [salonId, setSalonId] = useState("");
  const [branchId, setBranchId] = useState(null);
  const [serviceId, setServiceId] = useState("");
  const [selectedServiceIds, setSelectedServiceIds] = useState([]);
  const [selectedOfferId, setSelectedOfferId] = useState("");
  const [offerCategory, setOfferCategory] = useState("");
  const [showComboOffers, setShowComboOffers] = useState(false);
  const selectedServiceKey = selectedServiceIds.join(",");
  const [barberId, setBarberId] = useState("");
  const [customerName, setCustomerName] = useState(user.displayName || user.name || "");
  const [nameEditorOpen, setNameEditorOpen] = useState(!user.displayName && !user.name);
  const [startAt, setStartAt] = useState("");
  const [availabilityDate, setAvailabilityDate] = useState("");
  const [availabilitySlots, setAvailabilitySlots] = useState([]);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [onlinePaymentsAvailable, setOnlinePaymentsAvailable] = useState(false);
  const [paymentConfig, setPaymentConfig] = useState(null);
  const [paymentOption, setPaymentOption] = useState("pay_at_salon");
  const [paymentConfigError, setPaymentConfigError] = useState("");
  const [pendingPaymentOrder, setPendingPaymentOrder] = useState(null);
  const bookingPaymentIdempotencyKey = useRef("");
  const [availabilityRefreshToken, setAvailabilityRefreshToken] = useState(0);
  const [showAllSlots, setShowAllSlots] = useState(false);
  const [servicePickerOpen, setServicePickerOpen] = useState(false);
  const [bookingStep, setBookingStep] = useState("services");
  const customDateInputRef = useRef(null);
  const [reschedulingAppointmentId, setReschedulingAppointmentId] = useState("");
  const [mode, setMode] = useState("appointment");
  const [bookingChannel, setBookingChannel] = useState("walk_in");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [reviewVisitId, setReviewVisitId] = useState("");
  const [trackedVisitId, setTrackedVisitId] = useState(() => window.history.state?.trackedVisitId || "");
  const [bookingResult,setBookingResult] = useState(null);
  const [checkoutState,setCheckoutState] = useState("");
  useEffect(()=>{ if(page!=="bookings") setBookingResult(null); },[page]);
  useEffect(()=>{
    if (!pendingPaymentOrder?.expiresAt || !["created","authorized"].includes(pendingPaymentOrder.status)) return;
    const timer=setTimeout(()=>setCheckoutState("expired"),Math.max(0,Date.parse(pendingPaymentOrder.expiresAt)-Date.now()));
    return ()=>clearTimeout(timer);
  },[pendingPaymentOrder]);
  const [appointmentDetailsId, setAppointmentDetailsId] = useState("");
  const [appointmentCancelConfirmOpen, setAppointmentCancelConfirmOpen] = useState(false);
  useEffect(() => {
    let current = true;
    setOnlinePaymentsAvailable(false);
    setPaymentConfig(null);
    setPaymentOption("pay_at_salon");
    setPaymentConfigError("");
    if (page !== "book" || mode !== "appointment" || !salonId || reschedulingAppointmentId) return undefined;
    const params = new URLSearchParams({ salonId, serviceIds: selectedServiceKey });
    if (branchId) params.set("branchId", branchId);
    if (selectedOfferId) params.set("offerId", selectedOfferId);
    request(`/api/payments/config?${params}`)
      .then((config) => {
        if (!current) return;
        setOnlinePaymentsAvailable(config.onlinePaymentsAvailable === true && Boolean(config.quote));
        setPaymentConfig(config);
      })
      .catch(() => {
        if (current) setPaymentConfigError("Online payment options could not be checked. Pay at salon remains available.");
      });
    return () => { current = false; };
  }, [page, mode, salonId, branchId, selectedServiceKey, selectedOfferId, reschedulingAppointmentId]);
  useEffect(() => {
    bookingPaymentIdempotencyKey.current = "";
  }, [page, salonId, branchId, barberId, startAt, selectedServiceKey, selectedOfferId, paymentOption]);
  useEffect(() => {
    const restoreTracker = (event) => setTrackedVisitId(event.state?.trackedVisitId || "");
    window.addEventListener("popstate", restoreTracker);
    return () => window.removeEventListener("popstate", restoreTracker);
  }, []);

  function openTracker(visitId) {
    window.history.pushState({ ...window.history.state, trackedVisitId: visitId }, "", window.location.href);
    setTrackedVisitId(visitId);
  }
  const [reviewRating, setReviewRating] = useState("5");
  const [reviewComment, setReviewComment] = useState("");
  const [bookingView, setBookingView] = useState("active");
  const [historyFilter, setHistoryFilter] = useState("completed");
  const [historyStartDate, setHistoryStartDate] = useState("");
  const [historyEndDate, setHistoryEndDate] = useState("");
  const [historyDetailId, setHistoryDetailId] = useState("");
  const savedSalons = data.savedSalons || [];
  const savedSalonIds = new Set(savedSalons.map((salon) => salon.id));
  const reviewedVisitIds = new Set(data.reviews.map((review) => review.visitId || review.visit_id).filter(Boolean));
  const selectedDiscoveryLocation = discovery.find((location) =>
    location.salonId === salonId && (!branchId || location.branchId === branchId))
    || discovery.find((location) => location.salonId === salonId);
  const selectedSalon = salons.find((salon) => salon.id === salonId)
    || (selectedDiscoveryLocation ? { ...selectedDiscoveryLocation, id: selectedDiscoveryLocation.salonId } : null);
  const selectedBranch = (data.branches || []).find((branch) =>
    branch.id === (branchId || selectedSalon?.branchId));
  const selectedSalonLocation = selectedBranch?.locality || selectedBranch?.city
    || selectedSalon?.locality || selectedSalon?.address;
  useEffect(() => {
    if (page !== "book") setSuccess("");
  }, [page]);
  const listedSalonServices = data.services.filter((service) =>
    service.salonId === salonId && service.active !== false
    && (!branchId || !service.branchId || service.branchId === branchId));
  const discoveredSalonServices = (selectedDiscoveryLocation?.services || []).map((service) => ({
    ...service,
    salonId,
    branchId: selectedDiscoveryLocation.branchId || null,
    active: true
  }));
  const salonServices = [...new Map([...listedSalonServices, ...discoveredSalonServices]
    .map((service) => [service.id, service])).values()];
  const salonBarbers = data.barbers.filter((barber) =>
    barber.salonId === salonId && barber.active !== false
    && (!branchId || !barber.branchId || barber.branchId === branchId));

  const filtersKey = JSON.stringify(filters);
  const savedFiltersKey = JSON.stringify(savedFilters);
  const originKey = origin ? `${origin.latitude},${origin.longitude}` : "";
  const boundsKey = searchedBounds
    ? [searchedBounds.west, searchedBounds.south, searchedBounds.east, searchedBounds.north].join(",")
    : "";
  useEffect(() => {
    if (page !== "explore") return undefined;
    let active = true;
    setDiscoveryLoading(true);
    setDiscoveryError("");
    const timer = window.setTimeout(async () => {
      try {
        const result = await request(discoveryPath({
          query, location: locationQuery, filters, sort, origin, bounds: searchedBounds
        }));
        if (!active) return;
        setDiscovery(result.items || []);
        setDiscoveryServices(result.facets?.services || []);
        setDiscoveryOffset((result.items || []).length);
        setDiscoveryHasMore(Boolean(result.hasMore));
      } catch (requestError) {
        if (active) setDiscoveryError(requestError.message);
      } finally {
        if (active) setDiscoveryLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [page, query, locationQuery, filtersKey, sort, originKey, boundsKey]);

  useEffect(() => {
    if (page !== "explore") return undefined;
    const timer = window.setInterval(() => setFreshnessClock(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, [page]);

  useEffect(() => {
    if (page !== "saved") return undefined;
    let active = true;
    setSavedDiscoveryLoading(true);
    setSavedDiscoveryError("");
    const timer = window.setTimeout(async () => {
      try {
        const result = await request(discoveryPath({
          query: savedQuery,
          location: "",
          filters: savedFilters,
          sort: savedSort,
          origin
        }));
        if (active) setSavedDiscovery(result.items || []);
      } catch (requestError) {
        if (active) setSavedDiscoveryError(requestError.message);
      } finally {
        if (active) setSavedDiscoveryLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [page, savedQuery, savedFiltersKey, savedSort, originKey]);

  useEffect(() => {
    if (viewMode !== "map") return;
    const selectedExists = discovery.some((location) =>
      (location.branchId || location.salonId || location.id) === selectedLocationId);
    if (selectedExists) return;
    const firstMappable = discovery.find((location) =>
      location.latitude !== null && location.latitude !== undefined
      && location.longitude !== null && location.longitude !== undefined);
    setSelectedLocationId(firstMappable
      ? firstMappable.branchId || firstMappable.salonId || firstMappable.id
      : null);
  }, [viewMode, discovery, selectedLocationId]);

  useEffect(() => {
    if (page !== "book" || mode !== "appointment" || !salonId || !availabilityDate || !selectedServiceIds.length) {
      setAvailabilitySlots([]);
      setAvailabilityError("");
      setAvailabilityLoading(false);
      return undefined;
    }
    let active = true;
    const params = new URLSearchParams({
      salonId,
      serviceIds: selectedServiceKey,
      date: availabilityDate,
    });
    if (branchId) params.set("branchId", branchId);
    if (barberId) params.set("barberId", barberId);
    setAvailabilitySlots([]);
    setAvailabilityLoading(true);
    setAvailabilityError("");
    request(`/api/availability?${params}`)
      .then((result) => {
        if (active) setAvailabilitySlots(result.slots || []);
      })
      .catch((requestError) => {
        if (active) {
          setAvailabilitySlots([]);
          setAvailabilityError(requestError.message);
        }
      })
      .finally(() => { if (active) setAvailabilityLoading(false); });
    return () => { active = false; };
  }, [page, mode, salonId, branchId, selectedServiceKey, availabilityDate, barberId, availabilityRefreshToken]);

  // Remove expired slots even if the customer leaves checkout open.
  useEffect(() => {
    if (!availabilitySlots.length || page !== "book" || mode !== "appointment") return;
    const next = Math.min(...availabilitySlots.map(slot => Date.parse(slot.startAt)));
    const delay = next - Date.now();
    if (!Number.isFinite(delay) || delay > 2147483646) return;
    const timer = window.setTimeout(() => {
      setAvailabilitySlots(slots => slots.filter(slot => Date.parse(slot.startAt) > Date.now()));
      setStartAt(value => Date.parse(value) > Date.now() ? value : "");
    }, Math.max(0, delay + 1));
    return () => window.clearTimeout(timer);
  }, [availabilitySlots, page, mode]);

  const selectedLocation = discovery.find((item) =>
    (item.branchId || item.salonId || item.id) === selectedLocationId) || null;
  const mapCenter = origin || selectedLocation
    || discovery.find((item) => item.latitude !== null && item.latitude !== undefined
      && item.longitude !== null && item.longitude !== undefined) || null;
  const mapAreaLabel = origin
    ? locationLabel || locationQuery.trim() || "Selected location"
    : locationQuery.trim()
      || [selectedLocation?.locality, selectedLocation?.city].filter(Boolean).join(", ") || "Choose a location";
  const selectedLocationImage = selectedLocation ? safeImageUrl(selectedLocation) : null;

  useLayoutEffect(() => {
    if (previousViewMode.current === "map" && viewMode === "list") {
      window.scrollTo(0, listScrollPosition.current);
    }
    previousViewMode.current = viewMode;
  }, [viewMode]);

  function changeDiscoveryView(nextMode) {
    if (viewMode === "list" && nextMode === "map") listScrollPosition.current = window.scrollY;
    setViewMode(nextMode);
  }

  useEffect(() => {
    const showExploreList = () => setViewMode("list");
    window.addEventListener("trimtime:explore-home", showExploreList);
    return () => window.removeEventListener("trimtime:explore-home", showExploreList);
  }, []);

  function useCustomerCurrentLocation() {
    setLocationQuery("");
    setSearchedBounds(null);
    requestCurrentLocation();
  }

  function chooseCustomerMapLocation(point) {
    setLocationQuery("");
    setSearchedBounds(null);
    chooseMapLocation(point);
  }

  function chooseSalon(id, selectedBranchId = null, serviceIds = [], preferredBarberId = "", offerId = "") {
    setDetailLocationId(null);
    setSalonId(id);
    setBranchId(selectedBranchId);
    setServiceId(serviceIds[0] || "");
    setSelectedServiceIds(serviceIds);
    setSelectedOfferId(offerId);
    setServicePickerOpen(serviceIds.length > 0);
    setBarberId(preferredBarberId);
    setStartAt("");
    setShowAllSlots(false);
    setServicePickerOpen(false);
    setMode("appointment");
    setBookingStep(offerId ? "details" : "services");
    setReschedulingAppointmentId("");
    setBookingChannel("walk_in");
    const salon = salons.find((item) => item.id === id)
      || discovery.find((location) => location.salonId === id && (!selectedBranchId || location.branchId === selectedBranchId));
    setAvailabilityDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setPage("book");
  }

  async function toggleSavedSalon(salonId) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const isSaved = savedSalonIds.has(salonId);
      await request(`/api/me/saved-salons/${encodeURIComponent(salonId)}`, {
        method: isSaved ? "DELETE" : "PUT"
      });
      if (isSaved) {
        const removed = data.savedSalons.find((salon) => salon.id === salonId);
        setRemovedSavedSalon(removed ? { ...removed } : null);
      } else {
        setRemovedSavedSalon(null);
      }
      await refresh();
      setSuccess(isSaved ? "Salon removed from Saved." : "Salon added to Saved.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitReview(event) {
    event.preventDefault();
    if (!reviewVisitId) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await request("/api/reviews", {
        method: "POST",
        body: JSON.stringify({
          visitId: reviewVisitId,
          rating: Number(reviewRating),
          comment: reviewComment.trim(),
        }),
      });
      setReviewVisitId("");
      setReviewRating("5");
      setReviewComment("");
      setSuccess("Your verified visit review was submitted.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function rebook(record) {
    const serviceIds = record.serviceIds || (record.serviceId ? [record.serviceId] : []);
    setSalonId(record.salonId || "");
    setBranchId(record.branchId || null);
    setServiceId(serviceIds[0] || "");
    setSelectedServiceIds(serviceIds);
    setSelectedOfferId("");
    setBarberId("");
    setMode("appointment");
    setBookingChannel("walk_in");
    setStartAt("");
    setShowAllSlots(false);
    setServicePickerOpen(false);
    setBookingStep("services");
    setReschedulingAppointmentId("");
    const salon = salons.find((item) => item.id === record.salonId);
    setAvailabilityDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setPage("book");
  }

  function reschedule(appointment) {
    const serviceIds = appointment.serviceIds || (appointment.serviceId ? [appointment.serviceId] : []);
    const salon = salons.find((item) => item.id === appointment.salonId);
    setSalonId(appointment.salonId || "");
    setBranchId(appointment.branchId || null);
    setServiceId(serviceIds[0] || "");
    setSelectedServiceIds(serviceIds);
    setSelectedOfferId(appointment.offerId || "");
    setBarberId("");
    setStartAt("");
    setShowAllSlots(false);
    setServicePickerOpen(false);
    setBookingStep("details");
    setReschedulingAppointmentId(appointment.id);
    setAvailabilityDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setMode("appointment");
    setPage("book");
  }

  async function loadMoreDiscovery() {
    setDiscoveryLoading(true);
    setDiscoveryError("");
    try {
      const result = await request(discoveryPath({
        query, location: locationQuery, filters, sort, origin, bounds: searchedBounds, offset: discoveryOffset
      }));
      setDiscovery((current) => [...current, ...(result.items || [])]);
      setDiscoveryOffset((current) => current + (result.items || []).length);
      setDiscoveryHasMore(Boolean(result.hasMore));
    } catch (requestError) {
      setDiscoveryError(requestError.message);
    } finally {
      setDiscoveryLoading(false);
    }
  }

  function renderSalonCards(items) {
    return (
      <div className="salon-grid">
        {items.map((salon, index) => {
          const services = data.services.filter((service) => service.salonId === salon.id && service.active !== false);
          const isSaved = savedSalonIds.has(salon.id);
          return (
            <Card className="salon-card" key={salon.id}>
              <div className={`salon-art salon-art-${index % 4}`} aria-hidden="true"><span>TT</span></div>
              <div className="salon-card-body">
                <div className="salon-card-title">
                  <div><p className="eyebrow">{salon.timezone || "Asia/Kolkata"}</p><h2>{salon.name}</h2></div>
                </div>
                <p className="muted">{salon.address || "Address not provided"}</p>
                <p className="salon-meta">{services.length ? `${services.length} listed services` : "Service menu not listed"}</p>
                <div className="salon-card-actions">
                  <button type="button" className="button button-full" onClick={() => chooseSalon(salon.id)}>View services & book</button>
                  <button
                    type="button"
                    className="button button-quiet save-salon-button"
                    aria-pressed={isSaved}
                    disabled={busy}
                    onClick={() => toggleSavedSalon(salon.id)}
                  >{isSaved ? "Saved" : "Save"}</button>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    );
  }

  function bookingInfo() {
    const selected = data.services.filter(item=>selectedServiceIds.includes(item.id));
    const offer = data.offers?.find(item=>item.id===selectedOfferId);
    return { salon:selectedSalon?.name, date:startAt, zone:selectedSalon?.timezone || "Asia/Kolkata",
      services:selected.map(item=>item.name).join(" + "),
      balance:paymentConfig?.quote?.total ?? offer?.offerPriceInr ?? selected.reduce((sum,item)=>sum+Number(item.price??item.priceInr),0) };
  }

  async function paymentUpdate(order, result) {
    if(result.status!=="captured") {
      setCheckoutState(result.status);
      return;
    }
    setPendingPaymentOrder(null);
    bookingPaymentIdempotencyKey.current="";
    setBookingResult({...order.details, id:order.appointmentId, status:"confirmed",
      reference:order.id, paid:order.amount/100, balance:order.remainingAmount/100, paidAt:result.capturedAt || new Date()});
    setPage("bookings");
    await refresh();
  }

  async function viewBookingPayment(appointment, salon, zone) {
    setBusy(true);
    setError("");
    try {
      const order=await request("/api/payments/"+appointment.bookingPaymentId);
      order.details={salon:salon?.name,zone,date:appointment.startAt,
        services:(appointment.serviceSnapshot || data.services.filter(s=>appointment.serviceIds?.includes(s.id))).map(s=>s.name).join(" + ")};
      setAppointmentDetailsId("");
      if(order.status==="captured") await paymentUpdate(order,order);
      else {
        setPendingPaymentOrder(order);
        setCheckoutState(order.status);
        setPage("book");
      }
    } catch(e) {setError(e.message);}
    finally {setBusy(false);}
  }

  async function checkOrder(order, cancel=false) {
    setBusy(true);
    setError("");
    try {
      const result=await request(`/api/payments/${order.id}`+(cancel?"/cancel":""),cancel?{method:"POST"}:undefined);
      if(cancel && result.status!=="captured" && (result.cancelled || ["failed","expired","refunded"].includes(result.status))) {
        setPendingPaymentOrder(null);
        setCheckoutState("");
        bookingPaymentIdempotencyKey.current="";
        setStartAt("");
        setAvailabilityRefreshToken(n=>n+1);
        setSuccess("Online reservation closed. Choose an available time.");
      } else await paymentUpdate(order,result);
    } catch(e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function launchPaymentCheckout(order, method) {
    if(busy || Date.parse(order.expiresAt)<=Date.now()) return;
    setBusy(true);
    setError("");
    try {
      const Razorpay=await loadRazorpayCheckout();
      const checkout=new Razorpay({
        key:order.keyId,amount:order.amount,currency:order.currency,name:"BYS",
        description:"Appointment payment (Test Mode)",order_id:order.orderId,
        ...(method ? {config:{display:{blocks:{preferred:{name:"Selected payment method",instruments:[{method}]}},
          sequence:["block.preferred"],preferences:{show_default_blocks:true}}}} : {}),
        notes:{paymentAttemptId:order.id},theme:{color:"#1B274A"},
        modal:{ondismiss:()=>checkOrder(order)},
        handler:async response=>{
          setCheckoutState("verifying");
          try {
            const result=await request(`/api/payments/${order.id}/verify`,{method:"POST",body:JSON.stringify({
              orderId:response.razorpay_order_id,paymentId:response.razorpay_payment_id,signature:response.razorpay_signature
            })});
            await paymentUpdate(order,result);
          } catch { await checkOrder(order); }
          finally {setBusy(false);}
        }
      });
      checkout.on("payment.failed",()=>{setCheckoutState("failed");setError("Payment unsuccessful. Check its status before retrying.");});
      checkout.open();
    } catch(e) {setError(e.message);setBusy(false);}
  }

  function validSlot() {
    return !availabilityLoading && !availabilityError && Date.parse(startAt) > Date.now()
      && availabilitySlots.some(slot => slot.startAt === startAt && (!barberId || slot.barberId === barberId));
  }

  async function submitBooking(event) {
    event.preventDefault();
    if (busy || pendingPaymentOrder || !customerName.trim() || (mode === "appointment" && !validSlot())) return;
    setBusy(true);
    setError("");
    setSuccess("");

    try {
      let createdVisit = null;
      if (mode === "appointment") {
        if (paymentOption !== "pay_at_salon" && !reschedulingAppointmentId) {
          if (!bookingPaymentIdempotencyKey.current) {
            bookingPaymentIdempotencyKey.current = window.crypto.randomUUID();
          }
          const order = await request("/api/payments/booking-orders", {
            method: "POST",
            headers: { "Idempotency-Key": bookingPaymentIdempotencyKey.current },
            body: JSON.stringify({
              customer: customerName.trim(),
              paymentOption,
              salonId,
              branchId,
              serviceIds: selectedServiceIds,
              offerId: selectedOfferId || null,
              barberId: barberId || null,
              startAt,
            }),
          });
          const saved={...order,details:bookingInfo()};
          if(order.status==="captured") await paymentUpdate(saved,order);
          else {
            setPendingPaymentOrder(saved);
            setCheckoutState(order.status);
            window.scrollTo(0,0);
          }
          return;
        }
        const booked=await request(reschedulingAppointmentId
          ? `/api/appointments/${reschedulingAppointmentId}/reschedule`
          : "/api/appointments", {
          method: reschedulingAppointmentId ? "PATCH" : "POST",
          body: JSON.stringify({
            customer: customerName.trim(),
            salonId,
            branchId,
            serviceId,
            serviceIds: selectedServiceIds,
            ...(selectedOfferId ? { offerId: selectedOfferId } : {}),
            barberId: barberId || null,
            startAt
          })
        });
        if(!reschedulingAppointmentId) setBookingResult({...bookingInfo(),id:booked.id,status:booked.status,paid:0});
        setSuccess(reschedulingAppointmentId
          ? "Appointment rescheduled. The server confirmed the new time."
          : "Appointment request sent. The server confirmed your appointment.");
        setReschedulingAppointmentId("");
      } else {
        createdVisit = await request("/api/engine/visits", {
          method: "POST",
          body: JSON.stringify({
            customer: customerName.trim(),
            salonId,
            branchId,
            serviceId,
            serviceIds: selectedServiceIds,
            preferredBarberId: barberId || null,
            remote:bookingChannel==="walk_in",channel: bookingChannel
          })
        });
        setSuccess("You're in the queue. Your visit status will update here.");
      }
      await refresh();
      setStartAt("");
      if (mode === "appointment") {
        setPage("bookings");
      } else if (createdVisit?.id) {
        setPage("bookings");
        openTracker(createdVisit.id);
      }
    } catch (requestError) {
      const activeVisitConflict = requestError.status === 409 && /active visit/i.test(requestError.message);
      if (requestError.status === 409 && mode === "appointment" && !activeVisitConflict) {
        setStartAt("");
        setAvailabilitySlots([]);
        setAvailabilityRefreshToken((token) => token + 1);
      }
      if (activeVisitConflict) setError("You already have an active visit. Finish or cancel it before booking again.");
      else setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancelVisit(visit) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await request(`/api/visits/${visit.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: "cancelled" })
      });
      setTrackedVisitId("");
      window.history.back();
      setSuccess("Visit cancelled.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancelAppointment(appointment) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await request(`/api/appointments/${appointment.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: "cancelled" })
      });
      setAppointmentDetailsId("");
      setAppointmentCancelConfirmOpen(false);
      if (window.history.state?.trimtimeSheet) window.history.back();
      setSuccess("Appointment cancelled.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function markOnTheWay(visit, late=false) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      if (late) await request(`/api/engine/visits/${visit.id}/arrival`,{method:"POST",body:JSON.stringify({kind:"late"})});
      else await request(`/api/engine/visits/${visit.id}/on-the-way`, { method: "POST" });
      setSuccess(late?"Running late recorded. Your check-in deadline is unchanged.":"The salon has been notified that you're on the way. You are not marked as physically checked in.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function checkInVisit(visit) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await request(`/api/engine/visits/${visit.id}/check-in`, { method: "POST" });
      setSuccess("You're physically checked in. The salon queue has been updated.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  if (page === "explore") {
    const savedIds = savedSalonIds;
    const todayForOffers = new Date().toISOString().slice(0, 10);
    const currentOffers = (data.offers || []).filter((offer) =>
      offer.active !== false && (!offer.validFrom || offer.validFrom <= todayForOffers)
      && (!offer.validUntil || offer.validUntil >= todayForOffers));
    const offerCategories = [...new Set(currentOffers.map((offer) => offer.category).filter(Boolean))].sort();
    const visibleOffers = currentOffers.filter((offer) => !offerCategory || offer.category === offerCategory);
    const availableCategories = [...new Set(discoveryServices.map((service) => service.categoryName).filter(Boolean))];
    const featuredCategories = ["Haircut", "Beard", "Unisex"];
    const categoryNames = [
      ...featuredCategories.filter((name) => availableCategories.includes(name)),
      ...availableCategories.filter((name) => !featuredCategories.includes(name)).sort()
    ];
    const quickFilters = categoryNames.length
      ? categoryNames.map((name) => ({ label: name, type: "category", value: name }))
      : [...new Set(discoveryServices.map((service) => service.name).filter(Boolean))]
        .sort()
        .map((name) => ({ label: name, type: "service", value: name }));
    const mapHasCoordinates = discovery.some((item) =>
      item.latitude !== null && item.latitude !== undefined
      && item.longitude !== null && item.longitude !== undefined);
    const boundsChanged = mapBounds && (!searchedBounds
      || ["west", "south", "east", "north"].some((key) =>
        Math.abs(mapBounds[key] - searchedBounds[key]) > 0.0005));
    const directionsFor = (location) => {
      const hasCoordinates = location.latitude !== null && location.latitude !== undefined
        && location.longitude !== null && location.longitude !== undefined;
      const destination = hasCoordinates
        ? `${location.latitude},${location.longitude}`
        : location.address || [location.locality, location.city, location.pinCode].filter(Boolean).join(", ");
      return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`;
    };
    const priceRange = (location) => {
      if (location.minimumPrice === null || location.minimumPrice === undefined) return "Prices unavailable";
      if (Number(location.minimumPrice) === Number(location.maximumPrice)) return formatCurrency(location.minimumPrice);
      return `${formatCurrency(location.minimumPrice)} – ${formatCurrency(location.maximumPrice)}`;
    };
    const hasStaleWaitEstimate = (location) => {
      if (location.waitMinutes == null || Number(location.waitMinutes) <= 0) return false;
      const lastUpdate = Date.parse(location.waitEstimateUpdatedAt || "");
      return !Number.isFinite(lastUpdate) || freshnessClock - lastUpdate > staleWaitEstimateAfterMs;
    };
    const locationKey = (location) => location.branchId || location.salonId || location.id;
    const detailLocation = discovery.find((location) =>
      locationKey(location) === detailLocationId) || null;
    const detailBarbers = detailLocation
      ? data.barbers.filter((barber) => barber.salonId === detailLocation.salonId
        && barber.active !== false
        && (!detailLocation.branchId || !barber.branchId || barber.branchId === detailLocation.branchId))
      : [];
    const selectedLocationLabel = origin
      ? locationLabel || "Selected location"
      : locationQuery.trim() || "Choose location";
    const exploreQuickActions = (
      <div className="customer-explore-quick-actions">
        <button type="button" aria-label="Notifications" onClick={() => setPage("notifications")}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /><path d="M20 3v4M18 5h4" /></svg>
        </button>
        <button type="button" aria-label="Scan salon QR" onClick={() => setPage("qr")}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM20 14v2M17 20h4M20 18v3" /></svg>
        </button>
        <button type="button" className="customer-profile-shortcut" aria-label="Profile" onClick={() => setPage("profile")}>
          {(user.displayName || user.name || "B").trim().slice(0, 1).toUpperCase() || "B"}
        </button>
      </div>
    );
    return (
      <section className={`workspace customer-explore${viewMode === "map" ? " is-map-view" : ""}`}>
        <header className="customer-explore-header">
          <button type="button" className="customer-explore-brand" onClick={() => setPage("explore")} aria-label="BYS Explore">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" />
              <path d="m8 7 12 11M8 17 20 6M13.5 11.5l2-2" />
            </svg>
            <span>BYS</span>
          </button>
          {viewMode !== "map" && (
            <button type="button" className="customer-location-button" onClick={() => { stopLocationRequest(); setLocationPickerOpen(true); }} aria-label={`Choose search location. Current: ${selectedLocationLabel}`}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" />
              </svg>
              <span>{selectedLocationLabel}</span>
              <svg className="customer-location-chevron" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m7 10 5 5 5-5" /></svg>
            </button>
          )}
          {viewMode === "map" && exploreQuickActions}
        </header>
        <div className="explore-title">
          {viewMode === "list" && <h1>Find &amp; book salons</h1>}
          {viewMode !== "map" && exploreQuickActions}
        </div>
        {viewMode === "map" && (
          <div className="customer-explore-intro map-mode-intro">
            <h1>Explore map</h1>
            <button type="button" className="customer-map-area-picker" aria-label={`Choose search location. Current: ${mapAreaLabel}`} onClick={() => { stopLocationRequest(); setLocationPickerOpen(true); }}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></svg>
              <span>{mapAreaLabel}</span>
              {selectedLocation?.isOpen === true && <span className="open">Open</span>}
              {selectedLocation?.isOpen === false && <span className="closed">Closed</span>}
              <svg className="customer-map-area-chevron" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m7 10 5 5 5-5" /></svg>
            </button>
          </div>
        )}
        <div className="customer-discovery-search">
          <label className="customer-search-field">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></svg>
            <input
              type="search"
              aria-label="Search salons, services, locality, city or PIN code"
              placeholder="Search salons, services or area"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button type="button" className="customer-filter-button" aria-label="Open search filters" onClick={() => { setDraftFilters(filters); setFilterSheetOpen(true); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="9" cy="6" r="2" fill="currentColor" /><circle cx="15" cy="12" r="2" fill="currentColor" /><circle cx="10" cy="18" r="2" fill="currentColor" /></svg>
          </button>
          {viewMode === "map" && (
            <div className="customer-map-mode-switch" role="group" aria-label="Map or list view">
              <button type="button" aria-label="Map view" aria-pressed="true" onClick={() => changeDiscoveryView("map")}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z" /><path d="M9 3v15M15 6v15" /></svg>
              </button>
              <button type="button" aria-label="List view" aria-pressed="false" onClick={() => changeDiscoveryView("list")}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6h12M9 12h12M9 18h12" /><circle cx="4" cy="6" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="4" cy="18" r="1" /></svg>
              </button>
            </div>
          )}
        </div>
        <div className="explore-filters">
        <div className="customer-service-chips" aria-label="Filter by service category">
            <button type="button" className={!showComboOffers && !filters.category && !filters.service ? "active" : ""} aria-pressed={!showComboOffers && !filters.category && !filters.service} onClick={() => {
              const next = { ...filters, category: "", service: "" };
              setFilters(next);
              setDraftFilters(next);
              setShowComboOffers(false);
            }}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" /><path d="m14.8 9.2-2 4.1-4.1 2 2-4.1 4.1-2Z" />
              </svg>
              <span>All</span>
            </button>
            {quickFilters.map((item) => {
              const active = !showComboOffers
                && (item.type === "category" ? filters.category === item.value : filters.service === item.value);
              const label = item.label.toLowerCase();
              return <button type="button" key={`${item.type}:${item.value}`} className={active ? "active" : ""} aria-pressed={active} onClick={() => {
                const next = { ...filters, category: item.type === "category" ? item.value : "", service: item.type === "service" ? item.value : "" };
                setFilters(next);
                setDraftFilters(next);
                setShowComboOffers(false);
              }}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  {label.includes("hair") || label.includes("cut")
                    ? <><circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><path d="m8 7 12 11M8 17 20 6" /></>
                    : label.includes("beard")
                      ? <><path d="M5 9c2-3 12-3 14 0v5l-3 5h-8l-3-5V9Z" /><path d="M8 12c2 2 6 2 8 0M9 15h.01M15 15h.01" /></>
                      : label.includes("unisex")
                        ? <><circle cx="8" cy="8" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M2.5 20c.4-3.3 2.2-5 5.5-5s5.1 1.7 5.5 5M14 15c3.9-.5 6.4 1.2 7 5" /></>
                        : <><circle cx="12" cy="12" r="8" /><path d="M4 12h16M12 4c2.4 2.2 3.2 4.9 3.2 8s-.8 5.8-3.2 8c-2.4-2.2-3.2-4.9-3.2-8S9.6 6.2 12 4Z" /></>}
                </svg>
                <span>{item.label}</span>
              </button>;
            })}
            {currentOffers.length > 0 && <button type="button"
              className={`combo-offer-filter${showComboOffers ? " active" : ""}`}
              aria-pressed={showComboOffers}
              onClick={() => {
                setOfferCategory("");
                setShowComboOffers(true);
                if (viewMode === "map") changeDiscoveryView("list");
              }}>
              <span>Combo offers</span>
            </button>}
        </div>
        {viewMode !== "map" && (
          <div className="customer-results-heading">
            <h2 className="sr-only">{origin || locationQuery.trim() ? "Near you" : "Explore salons"}</h2>
            <div className="customer-results-actions">
              <button type="button" className="customer-map-toggle" aria-pressed="false" onClick={() => changeDiscoveryView("map")}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></svg>
                Map
              </button>
            </div>
          </div>
        )}
        </div>
        <Feedback error={error || discoveryError} success={success} />
        {viewMode === "list" && showComboOffers && (
          <section className="combo-offers" aria-labelledby="combo-offers-title">
            <div className="combo-offers-heading">
              <div><h2 id="combo-offers-title">Combo offers</h2><p>More services together, for less</p></div>
            </div>
            {offerCategories.length > 1 && <div className="combo-offer-categories" role="group" aria-label="Filter combo offers by category">
              <button type="button" className={!offerCategory ? "active" : ""} aria-pressed={!offerCategory}
                onClick={() => setOfferCategory("")}>All</button>
              {offerCategories.map((category) => <button type="button" key={category}
                className={offerCategory === category ? "active" : ""} aria-pressed={offerCategory === category}
                onClick={() => setOfferCategory(category)}>{category}</button>)}
            </div>}
            <div className={`combo-offer-list${visibleOffers.length === 1 ? " is-single" : ""}`}>
              {visibleOffers.map((offer) => {
                const includedServices = offer.serviceIds.map((id) =>
                  data.services.find((service) => service.id === id && service.salonId === offer.salonId)).filter(Boolean);
                const regularPrice = includedServices.length === offer.serviceIds.length
                  ? includedServices.reduce((sum, service) => sum + Number(service.priceInr ?? service.price ?? 0), 0)
                  : null;
                const saved = regularPrice === null ? null : Math.max(0, regularPrice - Number(offer.offerPriceInr));
                const salon = salons.find((item) => item.id === offer.salonId);
                return <article className="combo-offer-card" key={offer.id}>
                  <div className="combo-offer-card-top">
                    <span className="combo-offer-category">{offer.category}</span>
                    {saved > 0 && <span className="combo-offer-savings">Save {formatCurrency(saved)}</span>}
                  </div>
                  <h3 className="combo-offer-salon">{offer.salonName || salon?.name || "Salon"}</h3>
                  <p className="combo-offer-name" title={offer.name}>{offer.name}</p>
                  <p className="combo-offer-services">{includedServices.map((service) => service.name).join(" + ")}</p>
                  <div className="combo-offer-card-footer">
                    <div className="combo-offer-price">
                      <strong>{formatCurrency(offer.offerPriceInr)}</strong>
                      {regularPrice !== null && <del>{formatCurrency(regularPrice)}</del>}
                    </div>
                    <button type="button" className="combo-offer-book" disabled={!salon}
                      onClick={() => chooseSalon(offer.salonId, offer.branchId || null, offer.serviceIds, "", offer.id)}>
                      Book combo <span aria-hidden="true">→</span>
                    </button>
                  </div>
                </article>;
              })}
            </div>
            {!visibleOffers.length && <p className="inline-note">There are no active combo offers right now.</p>}
          </section>
        )}
        <span className="sr-only" role="status">{announcement}</span>
        {guidance && <p className="map-location-guidance" role="status">{guidance}</p>}
        {origin && viewMode !== "map" && <p className="inline-note">
          Showing salons near {locationLabel || "your selected point"} using straight-line distances
          {locationAccuracy !== null ? ` (device accuracy about ${Math.round(locationAccuracy)} m).` : "."}
        </p>}
        {origin && viewMode === "map" && <p className="inline-note">
          Distances are straight-line, not road travel. {locationAccuracy !== null
            ? `Device location accuracy is about ${Math.round(locationAccuracy)} m.`
            : originSource === "search" ? "Location was selected by address search." : "Location was selected manually."}
        </p>}
        {viewMode === "map" && (
          <section className={`discovery-map-panel ${selectingOrigin ? "selecting-location" : ""}`}>
            <Suspense fallback={<MapViewFallback />}>
              <MapView
                locations={discovery}
                selectedId={selectedLocationId}
                center={origin || mapViewport?.center || mapCenter}
                zoom={mapViewport?.zoom}
                userLocation={origin}
                userLocationLabel={originSource === "device" ? "Your location" : "Selected search location"}
                clustered
                zoomControlPosition="bottom-right"
                onSelect={(location) => setSelectedLocationId(locationKey(location))}
                onBoundsChange={setMapBounds}
                onViewportChange={(viewport) => setMapViewport((current) => {
                  if (current && current.zoom === viewport.zoom
                    && Math.abs(current.center.latitude - viewport.center.latitude) < 0.000001
                    && Math.abs(current.center.longitude - viewport.center.longitude) < 0.000001) return current;
                  return viewport;
                })}
                selectable={selectingOrigin}
                onPick={chooseCustomerMapLocation}
              />
            </Suspense>
            {!selectingOrigin && (
              <button
                type="button"
                className={`map-location-button${highlight ? " location-hint" : ""}`}
                aria-label="Use current location"
                onClick={useCustomerCurrentLocation}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2" /><path d="M12 2v3M22 12h-3M12 22v-3M2 12h3" />
                </svg>
              </button>
            )}
            {selectingOrigin && <p className="map-pick-banner">Tap the map to choose your search location.</p>}
            {boundsChanged && !selectingOrigin && (
              <button type="button" className="button search-area-button" onClick={() => setSearchedBounds(mapBounds)}>Search this area</button>
            )}
            {selectedLocation && !selectingOrigin && (
              <Card className={`customer-map-preview${selectedLocationImage ? " has-image" : ""}`}>
                {selectedLocationImage && (
                  <img src={selectedLocationImage} alt="" loading="lazy" />
                )}
                <div className="customer-map-preview-content">
                  <div className="customer-map-preview-heading">
                    <div>
                      <h2>{selectedLocation.name}</h2>
                      <p>
                        {selectedLocation.rating !== null && selectedLocation.rating !== undefined
                          ? <>★ {Number(selectedLocation.rating).toFixed(1)} ({selectedLocation.verifiedReviewCount} reviews)</>
                          : "Not yet rated"}
                        {selectedLocation.distanceKm !== null && selectedLocation.distanceKm !== undefined
                          ? ` · ${Number(selectedLocation.distanceKm).toFixed(1)} km`
                          : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={`customer-map-save-button${savedIds.has(selectedLocation.salonId) ? " is-saved" : ""}`}
                      aria-label={savedIds.has(selectedLocation.salonId) ? `Remove ${selectedLocation.name} from Saved` : `Save ${selectedLocation.name}`}
                      aria-pressed={savedIds.has(selectedLocation.salonId)}
                      disabled={busy}
                      onClick={() => toggleSavedSalon(selectedLocation.salonId)}
                    >
                      <svg aria-hidden="true" viewBox="0 0 24 24" fill={savedIds.has(selectedLocation.salonId) ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M20.8 8.6c0 5.3-9.8 11-9.8 11S1.2 13.9 1.2 8.6A4.6 4.6 0 0 1 10 6.4a4.6 4.6 0 0 1 10.8 2.2Z" />
                      </svg>
                    </button>
                  </div>
                  <p className="customer-map-preview-location">
                    {[selectedLocation.locality, selectedLocation.city, selectedLocation.pinCode].filter(Boolean).join(" · ") || "Address unavailable"}
                  </p>
                  <p className="customer-map-preview-facts">
                    <span className={selectedLocation.isOpen === true ? "open" : selectedLocation.isOpen === false ? "closed" : ""}>
                      {selectedLocation.isOpen === true ? "Open" : selectedLocation.isOpen === false ? "Closed" : "Hours unavailable"}
                    </span>
                    {selectedLocation.waitMinutes !== null && selectedLocation.waitMinutes !== undefined
                      ? ` · ${Number(selectedLocation.waitMinutes) === 0 ? "No wait" : `~${selectedLocation.waitMinutes} min wait`}`
                      : ""}
                    {hasStaleWaitEstimate(selectedLocation) && <span className="customer-stale-wait"> · estimate may be stale</span>}
                    {` · ${priceRange(selectedLocation)}`}
                  </p>
                  <div className="customer-map-preview-actions">
                    <button
                      type="button"
                      className="button"
                      disabled={!selectedLocation.services.length}
                      onClick={() => setDetailLocationId(locationKey(selectedLocation))}
                    >
                      View salon <span aria-hidden="true">→</span>
                    </button>
                    <a className="button button-quiet" href={directionsFor(selectedLocation)} target="_blank" rel="noreferrer">Directions</a>
                  </div>
                </div>
              </Card>
            )}
            {discovery.length === 0 && !discoveryLoading && (
              <p className="map-warning" role="status">No salons match these criteria. Try another search or adjust your filters.</p>
            )}
            {discovery.length > 0 && !mapHasCoordinates && !discoveryLoading && (
              <p className="map-warning" role="status">No published branch coordinates match this search. Use the list, area/PIN search, or current location.</p>
            )}
          </section>
        )}
        {viewMode === "list" && !showComboOffers && (discoveryLoading && discovery.length === 0 ? (
          <div className="customer-skeleton-list" role="status" aria-label="Loading salons">
            {[0, 1, 2].map((item) => (
              <div className="customer-skeleton-card" key={item} aria-hidden="true">
                <span className="customer-skeleton-image" />
                <span className="customer-skeleton-line wide" />
                <span className="customer-skeleton-line" />
                <span className="customer-skeleton-line short" />
              </div>
            ))}
          </div>
        )
          : discovery.length === 0 ? <EmptyState title="No salons match these criteria">Try another search, choose a different location, or adjust your filters.</EmptyState>
            : <div className="discovery-results" aria-live="polite">
              <div className="salon-grid customer-salon-list">
                {discovery.map((location) => {
                  const key = locationKey(location);
                  const isSaved = savedIds.has(location.salonId);
                  const imageUrl = safeImageUrl(location);
                  const area = [location.locality, location.city].filter(Boolean).join(", ") || location.address;
                  const featuredService = location.services.find((service) => {
                    const serviceName = String(service.name || "").toLowerCase();
                    const categoryName = String(service.categoryName || "").toLowerCase();
                    return (!filters.service
                      || serviceName.includes(filters.service.toLowerCase())
                      || categoryName.includes(filters.service.toLowerCase()))
                      && (!filters.category
                        || categoryName.includes(filters.category.toLowerCase())
                        || serviceName.includes(filters.category.toLowerCase()));
                  }) || (filters.service || filters.category
                    ? location.services[0]
                    : location.services.find((service) => /haircut/i.test(service.name)) || location.services[0]);
                  return (
                    <Card className={`salon-card discovery-card ${selectedLocationId === key ? "selected-location" : ""}`} key={key} id={`location-${key}`}>
                      <div className={`customer-salon-image ${imageUrl ? "" : "without-photo"}`}>
                        <button type="button" className="customer-salon-image-open" aria-label={`View ${location.name} details`} onClick={() => { setSelectedLocationId(key); setDetailLocationId(key); }}>
                          {imageUrl
                            ? <Cover thumbnail src={imageUrl} />
                            : null}
                        </button>
                        <button type="button" className={`customer-save-button ${isSaved ? "saved" : ""}`} aria-label={isSaved ? `Remove ${location.name} from Saved` : `Save ${location.name}`} aria-pressed={isSaved} disabled={busy} onClick={() => toggleSavedSalon(location.salonId)}>
                          <svg aria-hidden="true" viewBox="0 0 24 24" fill={isSaved ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20.8 8.6c0 5.3-9.8 11-9.8 11S1.2 13.9 1.2 8.6A4.6 4.6 0 0 1 10 6.4a4.6 4.6 0 0 1 10.8 2.2Z" /></svg>
                        </button>
                      </div>
                      <div className="salon-card-body">
                        <div className="salon-card-title">
                          <div>
                            <button type="button" className="customer-salon-name-button" onClick={() => { setSelectedLocationId(key); setDetailLocationId(key); }}>{location.name}</button>
                            {location.branchName && location.branchName !== location.name && <p className="customer-branch-name">{location.branchName}</p>}
                          </div>
                          <span className="customer-rating">
                            {location.rating !== null && location.rating !== undefined
                              ? <><span aria-hidden="true">★</span> {Number(location.rating).toFixed(1)} <small>({location.verifiedReviewCount} reviews)</small></>
                              : <small>Not yet rated</small>}
                          </span>
                        </div>
                        {area && <div className="explore-area">
                          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>
                          <span>{area}</span>
                        </div>}
                        <div className="customer-salon-facts">
                          {location.isOpen === true && <span className="customer-open-status">Open</span>}
                          {location.isOpen === false && <span className="customer-closed-status">Closed</span>}
                          {location.distanceKm !== null && location.distanceKm !== undefined && <span>
                            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></svg>
                            {Number(location.distanceKm).toFixed(1)} km
                          </span>}
                        </div>
                        <div className="explore-info">
                          <p>{featuredService ? <>{featuredService.name} from <strong>{formatCurrency(featuredService.price)}</strong></> : "Service menu not listed"}</p>
                          {location.waitMinutes !== null && location.waitMinutes !== undefined && <span className={hasStaleWaitEstimate(location) ? "customer-stale-wait" : ""}>
                            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                            {Number(location.waitMinutes) === 0 ? "No wait" : `~${location.waitMinutes} min wait`}
                            {hasStaleWaitEstimate(location) && <small aria-label="Wait estimate may be stale"> · estimate may be stale</small>}
                          </span>}
                        </div>
                        <div className="customer-salon-footer">
                          <button type="button" className="button explore-appointment" disabled={!location.services.length} onClick={() => {setMode("appointment");chooseSalon(location.salonId, location.branchId);}}>Book Now</button>
                          <button type="button" className="button customer-book-button" disabled={!location.services.length} onClick={() => {chooseSalon(location.salonId, location.branchId);setMode("walk_in");}}>Join queue</button>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
              {discoveryHasMore && <button type="button" className="button button-quiet load-more-button" disabled={discoveryLoading} onClick={loadMoreDiscovery}>{discoveryLoading ? "Loading…" : "Load more locations"}</button>}
            </div>)}
        {filterSheetOpen && <DiscoveryFilters
          value={draftFilters}
          services={discoveryServices}
          sort={sort}
          locationAvailable={Boolean(origin)}
          onChange={setDraftFilters}
          onApply={(nextFilters, nextSort) => { setFilters(nextFilters); setSort(nextSort); setFilterSheetOpen(false); }}
          onClose={() => setFilterSheetOpen(false)}
          onReset={() => {
            setDraftFilters(emptyDiscoveryFilters);
            setFilters(emptyDiscoveryFilters);
            setSort("name");
            setFilterSheetOpen(false);
          }}
        />}
        {detailLocation && <SalonDetailsSheet
          key={locationKey(detailLocation)}
          location={detailLocation}
          imageUrl={safeImageUrl(detailLocation)}
          barbers={detailBarbers}
          saved={savedIds.has(detailLocation.salonId)}
          busy={busy}
          directions={directionsFor(detailLocation)}
          origin={origin}
          onClose={() => setDetailLocationId(null)}
          onToggleSaved={() => toggleSavedSalon(detailLocation.salonId)}
          onContinue={(serviceIds, preferredBarberId) => {
            setDetailLocationId(null);
            chooseSalon(detailLocation.salonId, detailLocation.branchId, serviceIds, preferredBarberId);
          }}
        />}
        {promptOpen && <BottomSheet title="Find salons near you" className="map-permission-sheet" onClose={dismissPrompt}>
          <div className="map-permission-content">
            <p>Enable your location to discover nearby salons and view accurate distances.</p>
            <button type="button" className="button map-permission-primary" onClick={() => {
              useCustomerCurrentLocation();
              window.history.back();
            }}>
              <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" fill="var(--orange)" stroke="none" />
                <path d="M12 1v3M23 12h-3M12 23v-3M1 12h3" />
              </svg>
              Use Current Location
            </button>
            <button type="button" className="map-permission-skip" onClick={() => window.history.back()}>Skip for Now</button>
          </div>
        </BottomSheet>}
        {locationPickerOpen && <BottomSheet title="Choose your location" onClose={() => setLocationPickerOpen(false)}>
          <div className="customer-location-picker">
            <Field
              label="Search by locality, city or PIN code"
              type="search"
              value={locationQuery}
              onChange={(event) => {
                clearOrigin();
                setLocationQuery(event.target.value);
              }}
              placeholder="Enter an area or six-digit PIN"
            />
            <button type="button" className="button customer-location-search-button" disabled={!locationQuery.trim() || searchingLocation} onClick={async () => {
              if (await searchLocation(locationQuery)) setLocationPickerOpen(false);
            }}>
              {searchingLocation ? "Finding area…" : "Search this location"}
            </button>
            <p className="field-hint">If address lookup is unavailable, the text still filters salons; choose a map point to get coordinate-based distances.</p>
            <button type="button" className="button button-secondary customer-location-current-button" onClick={() => {
              useCustomerCurrentLocation();
              window.history.back();
            }}>
              Use current location
            </button>
            <button type="button" className={`button customer-location-map-button ${selectingOrigin ? "button-active" : "button-quiet"}`} onClick={() => {
              setViewMode("map");
              toggleMapPick();
              window.history.back();
            }}>{selectingOrigin ? "Cancel map pick" : "Choose a point on the map"}</button>
          </div>
        </BottomSheet>}
      </section>
    );
  }

  if (page === "saved") {
    const visibleSavedSalons = savedSalons;
    const locationsBySalon = new Map();
    for (const location of savedDiscovery) {
      if (!locationsBySalon.has(location.salonId || location.id)) {
        locationsBySalon.set(location.salonId || location.id, location);
      }
    }
    const hasSavedCriteria = Boolean(savedQuery.trim()) || Object.keys(emptyDiscoveryFilters)
      .some((key) => savedFilters[key] !== emptyDiscoveryFilters[key]);
    const matchingSavedSalons = visibleSavedSalons
      .filter((salon) => !hasSavedCriteria || locationsBySalon.has(salon.id));
    const discoveryOrder = savedDiscovery
      .map((location) => location.salonId || location.id)
      .filter((salonId, index, ids) => ids.indexOf(salonId) === index);
    const orderedSavedSalons = discoveryOrder.length
      ? [
          ...discoveryOrder.map((salonId) => matchingSavedSalons.find((salon) => salon.id === salonId)).filter(Boolean),
          ...matchingSavedSalons.filter((salon) => !discoveryOrder.includes(salon.id))
        ]
      : matchingSavedSalons;
    const savedCards = orderedSavedSalons
      .map((salon) => ({ salon, location: locationsBySalon.get(salon.id) || null }));
    return (
      <section className="workspace saved-workspace">
        <div className="page-intro compact-intro">
          <div><h1>Saved salons</h1><p>Your favorite places</p></div>
        </div>
        <Feedback
          error={error}
          success={success}
          onDismiss={() => {
            setError("");
            setSuccess("");
            setRemovedSavedSalon(null);
          }}
          action={removedSavedSalon && success === "Salon removed from Saved."
            ? { label: "Undo", onClick: () => { void toggleSavedSalon(removedSavedSalon.id); } }
            : null}
        />
        <div className="saved-toolbar">
          <label className="saved-search">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" />
            </svg>
            <input
              type="search"
              aria-label="Search favorites"
              placeholder="Search favorites"
              value={savedQuery}
              onChange={(event) => setSavedQuery(event.target.value)}
            />
          </label>
          <button type="button" className="saved-filter-button" onClick={() => {
            setSavedDraftFilters(savedFilters);
            setSavedFilterSheetOpen(true);
          }}>Filters</button>
        </div>
        {savedDiscoveryError
          ? <Feedback error={savedDiscoveryError} />
          : savedDiscoveryLoading && <p className="loading-inline" role="status">Updating saved salon details…</p>}
        {dataLoading ? <div className="loading-inline" role="status">Loading saved salons…</div>
          : savedDiscoveryLoading && savedDiscovery.length === 0 && !savedDiscoveryError
            ? <div className="loading-inline" role="status">Finding current salon details…</div>
          : savedCards.length ? (
            <div className="saved-salon-list">
              {savedCards.map(({ salon, location }) => {
                const imageUrl = photoUrl(location?.photoIds?.[0]) || safeImageSource(location?.imageUrl || salon.imageUrl || salon.coverImageUrl);
                const address = [location?.locality, location?.city, location?.pinCode].filter(Boolean).join(" · ")
                  || location?.address || salon.address || "Location details unavailable";
                const prices = (location?.services || data.services.filter((service) =>
                  service.salonId === salon.id && service.active !== false))
                  .map((service) => Number(service.price ?? service.priceInr))
                  .filter((price) => Number.isFinite(price) && price >= 0);
                const minimumPrice = location?.minimumPrice ?? (prices.length ? Math.min(...prices) : null);
                const serviceCount = location?.services?.length
                  ?? data.services.filter((service) => service.salonId === salon.id && service.active !== false).length;
                const waitLabel = location?.isOpen === false
                  ? "Closed"
                  : location?.waitMinutes === 0 ? "No wait"
                    : location?.waitMinutes != null ? `~${location.waitMinutes} min wait` : "";
                const unavailable = !salonIsBookable(salon);
                return (
                  <Card
                    className="saved-salon-card"
                    key={salon.id}
                    role="link"
                    tabIndex={unavailable ? -1 : 0}
                    aria-label={unavailable ? `${salon.name} is unavailable` : `View ${salon.name}`}
                    onClick={() => {
                      if (!unavailable) chooseSalon(salon.id, location?.branchId || null);
                    }}
                    onKeyDown={(event) => {
                      if (!unavailable && (event.key === "Enter" || event.key === " ")) {
                        event.preventDefault();
                        chooseSalon(salon.id, location?.branchId || null);
                      }
                    }}
                  >
                    <div className={`saved-salon-photo${imageUrl ? "" : " without-photo"}`}>
                      {imageUrl ? <Cover thumbnail src={imageUrl} />
                        : <span aria-hidden="true">{(salon.name || "B").trim().slice(0, 1).toUpperCase()}</span>}
                    </div>
                    <div className="saved-salon-details">
                      <div className="saved-salon-heading">
                        <div>
                          <h2>{location?.name || salon.name}</h2>
                          <p>{address}</p>
                        </div>
                        <button
                          type="button"
                          className="saved-heart-button"
                          aria-label={`Remove ${salon.name} from Saved`}
                          aria-pressed="true"
                          disabled={busy}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleSavedSalon(salon.id);
                          }}
                        >
                          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M20.8 8.6c0 5.3-9.8 11-9.8 11S1.2 13.9 1.2 8.6A4.6 4.6 0 0 1 10 6.4a4.6 4.6 0 0 1 10.8 2.2Z" />
                          </svg>
                        </button>
                      </div>
                      <div className="saved-salon-facts">
                        {location?.distanceKm != null && <span>{Number(location.distanceKm).toFixed(1)} km</span>}
                        {unavailable
                          ? <strong>Unavailable</strong>
                          : waitLabel && <strong>{waitLabel}</strong>}
                        {minimumPrice != null && <span>{formatCurrency(minimumPrice)}+</span>}
                        {!location?.rating && serviceCount > 0 && <span>{serviceCount} services</span>}
                        {location?.rating != null && <span>★ {Number(location.rating).toFixed(1)}</span>}
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : savedSalons.length ? (
            <EmptyState title="No saved salons match">Try another search or adjust your filters.</EmptyState>
          ) : (
            <EmptyState title="No saved salons yet">
              Save a salon from Explore to keep it here.
              <button type="button" className="saved-explore-button" onClick={() => setPage("explore")}>Explore more salons <span aria-hidden="true">→</span></button>
            </EmptyState>
          )}
        {savedFilterSheetOpen && <DiscoveryFilters
          value={savedDraftFilters}
          services={data.services.filter((service) => savedSalonIds.has(service.salonId) && service.active !== false)}
          sort={savedSort}
          locationAvailable={Boolean(origin)}
          onChange={setSavedDraftFilters}
          onApply={(nextFilters, nextSort) => {
            setSavedFilters(nextFilters);
            setSavedSort(nextSort);
            setSavedFilterSheetOpen(false);
          }}
          onClose={() => setSavedFilterSheetOpen(false)}
          onReset={() => {
            setSavedDraftFilters(emptyDiscoveryFilters);
            setSavedFilters(emptyDiscoveryFilters);
            setSavedSort("name");
            setSavedFilterSheetOpen(false);
          }}
        />}
      </section>
    );
  }

  if (page === "qr") {
    return (
      <QrWalkInScreen
        visits={data.visits}
        appointments={data.appointments}
        setPage={setPage}
        initialCode={qrLaunchCode}
        onCodeConsumed={() => setQrLaunchCode("")}
        onStartVisit={(location) => {
          setMode("walk_in");
          chooseSalon(location.salonId, location.branchId || null);
          setBookingChannel("qr");
        }}
        onOpenTracker={(visitId) => {
          setPage("bookings");
          openTracker(visitId);
        }}
      />
    );
  }

  if(page==="book" && pendingPaymentOrder) return <Checkout order={pendingPaymentOrder}
    salon={pendingPaymentOrder.details.salon} busy={busy} error={error} status={checkoutState}
    pay={method=>launchPaymentCheckout(pendingPaymentOrder,method)} check={()=>checkOrder(pendingPaymentOrder)}
    cancel={()=>{if(!busy && window.confirm("Close this online reservation? Any captured payment will be checked first.")) checkOrder(pendingPaymentOrder,true);}}/>;

  if (page === "book") {
    const timeZone = selectedSalon?.timezone || "Asia/Kolkata";
    const today = dateAtTimezone(timeZone);
    const dateChoices = [0, 1, 2].map((offset) => {
      const date = dateOffset(today, offset);
      const dateValue = new Date(`${date}T12:00:00Z`);
      const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone }).format(dateValue);
      return {
        date,
        label: `${dayLabel} ${new Intl.DateTimeFormat(undefined, { day: "numeric", timeZone }).format(dateValue)}`
      };
    });
    const customDateSelected = Boolean(availabilityDate)
      && !dateChoices.some((choice) => choice.date === availabilityDate);
    const customDateLabel = customDateSelected
      ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone })
        .format(new Date(`${availabilityDate}T12:00:00Z`))
      : "More";
    const selectedServices = salonServices.filter((service) => selectedServiceIds.includes(service.id));
    const selectedOffer = (data.offers || []).find((offer) => offer.id === selectedOfferId
      && offer.salonId === salonId
      && (!offer.branchId || !branchId || offer.branchId === branchId)
      && offer.serviceIds?.length === selectedServiceIds.length
      && offer.serviceIds.every((id) => selectedServiceIds.includes(id)));
    const totalMinutes = selectedServices.reduce((total, service) =>
      total + Math.max(0, Number(service.duration ?? service.durationMinutes) || 0), 0);
    const hasCompleteDuration = selectedServices.length > 0
      && selectedServices.every((service) => Number(service.duration ?? service.durationMinutes) > 0);
    const totalPrice = selectedServices.reduce((total, service) =>
      total + Math.max(0, Number(service.price ?? service.priceInr) || 0), 0);
    const hasCompletePrice = selectedServices.length > 0
      && selectedServices.every((service) => service.price != null || service.priceInr != null);
    const selectedBarber = salonBarbers.find((barber) => barber.id === barberId)
      || availabilitySlots.find((slot) => slot.barberId === barberId);
    const appointmentSlots = barberId
      ? availabilitySlots
      : [...new Map(availabilitySlots.map((slot) => [slot.startAt, slot])).values()];
    const slotsToShow = showAllSlots ? appointmentSlots : appointmentSlots.slice(0, 6);
    const showBookingDetails = bookingStep === "details";
    const checkout = showBookingDetails && mode === "appointment";
    const regularPrice = paymentConfig?.quote?.regular ?? totalPrice;
    const finalPrice = paymentConfig?.quote?.total ?? (selectedOffer ? Number(selectedOffer.offerPriceInr) : hasCompletePrice ? totalPrice : null);
    const advance = paymentConfig?.quote?.advance;
    const deposit = paymentOption === "advance" ? advance : null;
    const choiceProps = { selected: paymentOption, onChange: setPaymentOption, disabled: busy || Boolean(pendingPaymentOrder) };
    const showServiceChoices = bookingStep === "services"
      || servicePickerOpen || selectedServiceIds.length === 0;
    const moveToBookingStep = (step) => {
      setBookingStep(step);
      setServicePickerOpen(step === "services");
      window.scrollTo({ top: 0, behavior: "smooth" });
    };

    if (!user.phone && user.email) return <SignIn onMobileVerified={onMobileVerified} />;
    return (
      <section className={`workspace customer-booking${checkout ? " appointment-checkout" : ""}`}>
        {(mode!=="walk_in"||!salonId||bookingStep==="details")&&<div className="page-intro compact-intro">
          <button
            type="button"
            className="booking-back-button"
            aria-label={selectedOfferId ? "Back to combo offers" : bookingStep === "details" ? "Back to services" : "Back to explore"}
            onClick={() => selectedOfferId ? setPage("explore") : bookingStep === "details" ? moveToBookingStep("services") : setPage("explore")}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </button>
          <div><h1>{mode === "appointment" ? bookingStep === "services" ? "Choose services" : "Choose date & time" : bookingStep === "services" ? "Choose services" : "Visit details"}</h1><p>{selectedSalon ? `${selectedSalon.name}${selectedSalonLocation ? ` · ${selectedSalonLocation}` : ""}` : "Choose a salon to see real availability."}</p></div>
        </div>}
        <Card className="booking-card">
          {(mode!=="walk_in"||!salonId)&&(!selectedOfferId || checkout)&&<div className="booking-mode-switch" role="tablist" aria-label="Visit type">
            <button type="button" role="tab" aria-selected={mode === "appointment"} className={mode === "appointment" ? "selected" : ""} onClick={() => { if (!checkout) { setMode("appointment"); moveToBookingStep("services"); } }}>Appointment</button>
            <button type="button" role="tab" aria-selected={mode === "walk_in"} className={mode === "walk_in" ? "selected" : ""} disabled={Boolean(pendingPaymentOrder || reschedulingAppointmentId || busy)} onClick={() => { setSelectedOfferId(""); setMode("walk_in"); moveToBookingStep("services"); }}>Join live queue</button>
          </div>}
          <form className="stack-form" onSubmit={event => {
            if (checkout && selectedOfferId && !selectedOffer && !reschedulingAppointmentId) event.preventDefault();
            else submitBooking(event);
          }}>
            {!salonId && <SalonSelect salons={salons} value={salonId} onChange={(event) => {
              const nextSalonId = event.target.value;
              const nextSalon = salons.find((item) => item.id === nextSalonId);
              setSalonId(nextSalonId);
              setBranchId(null);
              setServiceId("");
              setSelectedServiceIds([]);
              setSelectedOfferId("");
              setBarberId("");
              setStartAt("");
              setBookingStep("services");
              setAvailabilityDate(dateAtTimezone(nextSalon?.timezone || "Asia/Kolkata"));
              setReschedulingAppointmentId("");
            }} />}
            {salonId && salonServices.length === 0 && <p className="inline-note">This salon has not published services yet.</p>}
            {salonServices.length > 0 && showServiceChoices && (
              <section className="booking-section booking-services" aria-labelledby="booking-services-heading">
                <div className="booking-section-heading">
                  <h2 id="booking-services-heading">Choose services</h2>
                </div>
                <p className="booking-service-hint">{mode === "walk_in"
                  ? "Select all services you want before joining the live queue."
                  : "Select one or more services. Add everything you want before choosing an appointment time."}</p>
                <div className="booking-service-options">
                  {salonServices.map((service) => {
                    const selected = selectedServiceIds.includes(service.id);
                    return (
                      <button
                        type="button"
                        className={`booking-service-choice${selected ? " selected" : ""}`}
                        key={service.id}
                        aria-pressed={selected}
                        onClick={() => {
                          const next = selected
                            ? selectedServiceIds.filter((id) => id !== service.id)
                            : [...selectedServiceIds, service.id];
                          setSelectedServiceIds(next);
                          setSelectedOfferId("");
                          setServicePickerOpen(true);
                          setServiceId(next[0] || "");
                          setStartAt("");
                        }}
                      >
                        <span><strong>{service.name}</strong><small>{Number(service.duration ?? service.durationMinutes) || "—"} min · {formatCurrency(service.price ?? service.priceInr)}</small></span>
                        <span aria-hidden="true">{selected ? "✓" : "+"}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
            {salonBarbers.length > 0 && showServiceChoices && (
              <div className="booking-barber-row">
                <span>Preferred barber</span>
                <SelectField label="Preferred barber" value={barberId} onChange={(event) => { setBarberId(event.target.value); setStartAt(""); }}>
                  <option value="">Any available</option>
                  {salonBarbers.map((barber) => <option key={barber.id} value={barber.id}>{barber.name}</option>)}
                </SelectField>
              </div>
            )}
            {checkout && <AppointmentSummary customer={customerName} editName={() => setNameEditorOpen(!nameEditorOpen)}
              services={selectedServices.map(service => service.name).join(" + ")} total={finalPrice}
              barber={selectedBarber?.name || selectedBarber?.barberName || "Any available"}
              minutes={hasCompleteDuration ? totalMinutes : null}
              editServices={!selectedOfferId && !pendingPaymentOrder ? () => moveToBookingStep("services") : null} />}
            {(nameEditorOpen || mode === "walk_in") && showBookingDetails && <Field label="Name for this visit" autoComplete="name" value={customerName} onChange={(event) => setCustomerName(event.target.value)} required />}
            {mode === "appointment" && bookingStep === "details" && (
              <>
                <section id="booking-date-section" className="booking-section" aria-labelledby="booking-date-heading">
                  <h2 id="booking-date-heading">Choose date</h2>
                  <div className="booking-date-options" role="group" aria-label="Appointment date">
                    {dateChoices.map((choice) => (
                      <button
                        type="button"
                        key={choice.date}
                        className={availabilityDate === choice.date ? "selected" : ""}
                        aria-pressed={availabilityDate === choice.date}
                        onClick={() => { setAvailabilityDate(choice.date); setStartAt(""); }}
                      >{choice.label}</button>
                    ))}
                    <div className={`booking-date-more${customDateSelected ? " selected" : ""}`}>
                      <button
                        type="button"
                        aria-label={customDateSelected ? `Change date, selected ${customDateLabel}` : "Choose another date"}
                        onClick={() => {
                          const input = customDateInputRef.current;
                          if (!input) return;
                          if (typeof input.showPicker === "function") input.showPicker();
                          else input.click();
                        }}
                      >
                        {customDateLabel}
                      </button>
                      <input
                        ref={customDateInputRef}
                        aria-label="Choose another date"
                        type="date"
                        min={today}
                        value={availabilityDate}
                        onChange={(event) => { setAvailabilityDate(event.target.value); setStartAt(""); }}
                      />
                    </div>
                  </div>
                </section>
                <section className="booking-section" aria-labelledby="booking-times-heading">
                  <div className="booking-section-heading booking-times-heading">
                    <h2 id="booking-times-heading">Available time</h2>
                    {appointmentSlots.length > 6 && (
                      showAllSlots
                        ? <span className="booking-times-count">{appointmentSlots.length} available</span>
                        : <button type="button" className="booking-text-action booking-times-toggle" aria-expanded="false" onClick={() => setShowAllSlots(true)}>
                          All {appointmentSlots.length}
                        </button>
                    )}
                  </div>
                  {availabilityLoading ? <p className="loading-inline" role="status">Checking live barber schedules…</p>
                    : availabilityError ? <Feedback error={availabilityError} />
                      : availabilitySlots.length ? (
                        <div className="booking-time-options" role="group" aria-label="Available appointment times">
                          {slotsToShow.map((slot) => {
                            const selected = startAt === slot.startAt;
                            const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(slot.startAt));
                            return (
                              <button
                                type="button"
                                className={selected ? "selected" : ""}
                                key={slot.startAt}
                                aria-pressed={selected}
                                onClick={() => setStartAt(slot.startAt)}
                              >
                                {time}
                              </button>
                            );
                          })}
                        </div>
                      ) : selectedServiceIds.length
                        ? <p className="inline-note">No appointment slots are available for this date and service selection.</p>
                        : <p className="inline-note">Choose one or more services to check live availability.</p>}
                  {showAllSlots && appointmentSlots.length > 6 && (
                    <button type="button" className="booking-text-action booking-show-fewer" aria-expanded="true" onClick={() => setShowAllSlots(false)}>
                      Show fewer
                    </button>
                  )}
                </section>
              </>
            )}
            {mode === "walk_in" && (
              <p className="booking-queue-note">Join the salon’s live queue. Your position and wait estimate will come from the server after enrollment.</p>
            )}
            {mode === "appointment" && bookingStep === "details" && !reschedulingAppointmentId && (
              <section className="booking-payment-choice" aria-labelledby="booking-payment-heading">
                <h2 id="booking-payment-heading">Payment option</h2>
                <PaymentChoice {...choiceProps} value="pay_at_salon" icon="wallet" title="Pay at salon">
                  Pay {finalPrice != null && checkoutPrice(finalPrice)} after your service
                </PaymentChoice>
                {onlinePaymentsAvailable && <PaymentChoice {...choiceProps} value="online" icon="phone" title="Pay online now">
                  UPI, card or net banking
                </PaymentChoice>}
                {onlinePaymentsAvailable && advance != null && <PaymentChoice {...choiceProps} value="advance" icon="card" title="Pay advance">
                  {checkoutPrice(advance)} now · {checkoutPrice(finalPrice - advance)} at salon
                </PaymentChoice>}
                {paymentConfigError && <p className="inline-note">{paymentConfigError}</p>}
                {paymentOption !== "pay_at_salon" && paymentConfig?.testMode &&
                  <p className="inline-note">Razorpay Test Mode — no real money charged</p>}
              </section>
            )}
            {showBookingDetails && !checkout && <section className="booking-summary" aria-label="Visit summary">
              <div>
                <span>Services</span>
                <strong>{selectedServices.length ? selectedServices.map((service) => service.name).join(" + ") : "Choose services"}
                {salonServices.length > 0 && !selectedOfferId && <button type="button" className="booking-summary-edit" aria-label="Edit services" title="Edit services" onClick={() => moveToBookingStep("services")}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m15 5 4 4M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z" /></svg>
                  </button>}
                </strong>
              </div>
              <div>
                <span>Barber</span>
                <strong>{selectedBarber?.name || selectedBarber?.barberName || "Any available"}
                {salonBarbers.length > 0 && !selectedOfferId && <button type="button" className="booking-summary-edit" aria-label="Change barber" title="Change barber" onClick={() => moveToBookingStep("services")}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m15 5 4 4M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z" /></svg>
                  </button>}
                </strong>
              </div>
              <div><span>Duration</span><strong>{hasCompleteDuration ? `${totalMinutes} minutes` : "Duration unavailable"}</strong></div>
              <div><span>{selectedOffer ? selectedOffer.name : "Service total"}</span><strong>
                {selectedOffer
                  ? <>{formatCurrency(selectedOffer.offerPriceInr)} <del>{formatCurrency(totalPrice)}</del></>
                  : hasCompletePrice ? formatCurrency(totalPrice) : "Price unavailable"}
              </strong></div>
            </section>}
            {checkout && selectedOfferId && !selectedOffer && !reschedulingAppointmentId && <p role="alert">Combo unavailable. Go back and choose another offer.</p>}
            {showBookingDetails && <div className={checkout ? "checkout-total" : "booking-confirm-bar"}>
              {checkout && finalPrice != null && <>
                <div>Service total<span>{checkoutPrice(regularPrice)}</span></div>
                {selectedOffer && <div className="checkout-saving">Combo savings<span>−{checkoutPrice(regularPrice - finalPrice)}</span></div>}
                <div className="checkout-final">Total<strong>{checkoutPrice(finalPrice)}</strong></div>
                {deposit != null && <>
                  <div>Advance now<span>{checkoutPrice(deposit)}</span></div>
                  <div>Balance at salon<span>{checkoutPrice(finalPrice - deposit)}</span></div>
                </>}
              </>}
              <button type="submit" className="booking-confirm-button" disabled={busy || Boolean(pendingPaymentOrder) || !salonId || !selectedServiceIds.length || !customerName.trim() || (checkout && (!validSlot() || (selectedOfferId && !selectedOffer && !reschedulingAppointmentId)))}>
                {busy ? "Submitting…" : mode === "appointment" ? (reschedulingAppointmentId ? "Confirm reschedule" : paymentOption === "advance" ? "Pay advance & book" : paymentOption === "online" ? "Pay online & book" : "Confirm appointment") : "Join live queue"}
                <span aria-hidden="true">→</span>
              </button>
            </div>}
            {checkout && <p className="booking-policy-note">The salon sets arrival and change policies. Availability is rechecked when you book.</p>}
          </form>
          {mode === "appointment" && bookingStep === "services" && salonServices.length > 0 && (
            <button
              type="button"
              className="booking-step-action"
              disabled={!salonId || selectedServiceIds.length === 0}
              onClick={() => moveToBookingStep("details")}
            >
              Continue <span aria-hidden="true">→</span>
            </button>
          )}
          {mode === "walk_in" && bookingStep === "services" && salonServices.length > 0 && (
            <button
              type="button"
              className="booking-step-action"
              disabled={!salonId || selectedServiceIds.length === 0}
              onClick={() => moveToBookingStep("details")}
            >
              Continue <span aria-hidden="true">→</span>
            </button>
          )}
          <Feedback error={error} success={success} />
          {success && <button type="button" className="booking-success-link" onClick={() => setPage("bookings")}>View your bookings <span aria-hidden="true">→</span></button>}
        </Card>
      </section>
    );
  }

  if (page === "bookings") {
    if(bookingResult) return <BookingResult result={bookingResult}
      visit={data.visits.find(v=>v.appointmentId===bookingResult.id)}
      appointment={data.appointments.find(a=>a.id===bookingResult.id)}
      track={()=>{setAppointmentDetailsId(bookingResult.id);setBookingResult(null);setSuccess("");}}/>;
    const activeVisits = data.visits.filter((visit) =>
      activeVisitStatuses.has(visit.status) && !visit.metadata?.lifecycle?.reviewedAt &&
      !(visit.status === "requested" && visit.appointmentId && !visit.physicalCheckedIn && !visit.metadata?.lifecycle?.grace && !visit.metadata?.lifecycle?.deferredAt));
    const activeAppointmentIds = new Set(activeVisits.map((visit) => visit.appointmentId).filter(Boolean));
    const trackedVisit = data.visits.find((visit) => visit.id === trackedVisitId);
    const appointmentDetails = data.appointments.find((appointment) => appointment.id === appointmentDetailsId);
    const detailVisit = appointmentDetails && data.visits.find(v=>v.appointmentId===appointmentDetails.id);
    const appointmentDetailsSalon = appointmentDetails
      ? salons.find((item) => item.id === appointmentDetails.salonId)
      : null;
    const appointmentDetailsBranch = appointmentDetails
      ? (data.branches || []).find((item) => item.id === appointmentDetails.branchId)
      : null;
    const appointmentDetailsTimeZone = appointmentDetailsBranch?.timezone
      || appointmentDetailsSalon?.timezone || "Asia/Kolkata";
    const activeAppointments = data.appointments.filter((appointment) =>
      !["cancelled", "completed", "no_show"].includes(appointment.status) &&
      !activeAppointmentIds.has(appointment.id) && !data.visits.some(v=>v.appointmentId===appointment.id && v.metadata?.lifecycle?.reviewedAt));
    const trackedPayment = trackedVisit && paidSummary(data.payments,trackedVisit.id);
    const trackedAppointment = trackedVisit?.appointmentId
      ? data.appointments.find((appointment) => appointment.id === trackedVisit.appointmentId)
      : null;
    const canRescheduleTrackedAppointment = trackedAppointment && !trackedVisit.physicalCheckedIn
      && !["cancelled", "completed", "no_show"].includes(trackedAppointment.status);
    return (
      <section className="workspace customer-bookings">
        <div className="customer-bookings-header">
          <div><h1>My bookings</h1><p>Manage appointments and live visits</p></div>
        </div>
        <Feedback error={appointmentDetailsId || trackedVisitId ? "" : error} success={success} />
        <div className="booking-view-tabs" role="tablist" aria-label="Bookings">
          <button type="button" role="tab" aria-selected={bookingView === "active"} className={bookingView === "active" ? "selected" : ""} onClick={() => setBookingView("active")}>Active</button>
          <button type="button" role="tab" aria-selected={bookingView === "upcoming"} className={bookingView === "upcoming" ? "selected" : ""} onClick={() => setBookingView("upcoming")}>Upcoming</button>
        </div>
        {bookingView === "active" && (
          <div className="booking-live-visits" role="region" aria-label="Active visits">
          {activeVisits.length === 0 ? dataLoading ? <div className="loading-inline" role="status">Loading visits…</div> : <EmptyState title="No active visits">Your next queue or walk-in visit will appear here.</EmptyState> :
            <div className="visit-list">{activeVisits.map((visit) => {
              const salon = salons.find((item) => item.id === visit.salonId);
              const waitMinutes = Number(visit.estimatedWaitMinutes);
              const hasWaitEstimate = visit.estimatedWaitMinutes != null
                && visit.estimatedWaitMinutes !== "" && Number.isFinite(waitMinutes);
              const queuePosition = Number(visit.position);
              const hasPosition = visit.position != null && Number.isFinite(queuePosition) && queuePosition > 0;
              const positionLabel = visit.metadata?.lifecycle?.needsReview?"Awaiting salon review":hasPosition
                ? queuePosition === 1 ? "Next up" : `${queuePosition - 1} ahead`
                : "Position unavailable";
              return (
                <Card className="visit-card" key={visit.id}>
                  <div className="booking-live-card-copy">
                    <p className="booking-live-card-label">
                      {visit.tokenNumber ? `${visit.tokenNumber} · ` : ""}
                      {arrivalLabel(visit,"Live queue")}
                    </p>
                    <strong className="booking-live-estimate">
                      {hasWaitEstimate ? `${waitMinutes} min estimated` : "Wait estimate unavailable"}
                    </strong>
                    <p className="booking-live-position">{salon?.name || "Salon visit"} · {positionLabel}</p>
                  </div>
                  <button type="button" className="booking-track-button" onClick={() => openTracker(visit.id)}>Track visit</button>
                </Card>
              );
            })}</div>}
          </div>
        )}
        <div className="booking-section">
          <h2>Upcoming</h2>
          {activeAppointments.length === 0 ? dataLoading ? <div className="loading-inline" role="status">Loading appointments…</div> : <EmptyState title="No upcoming appointments">Request an appointment time and the salon will confirm it.</EmptyState> :
            <div className="booking-upcoming-list">{activeAppointments.map((appointment) => {
              const salon = salons.find((item) => item.id === appointment.salonId);
              const branch = (data.branches || []).find((item) => item.id === appointment.branchId);
              const appointmentTimeZone = branch?.timezone || salon?.timezone || "Asia/Kolkata";
              const appointmentStartAt = readField(appointment, "startAt", "startsAt");
              return (
                <Card className="appointment-card" key={appointment.id}>
                  <button type="button" className="booking-appointment-row" aria-label={`View appointment at ${salon?.name || "salon"}`} onClick={() => {
                    setError("");
                    setAppointmentCancelConfirmOpen(false);
                    setAppointmentDetailsId(appointment.id);
                  }}>
                    <span className="booking-appointment-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="5" y="4" width="14" height="16" rx="3" /><path d="M9 9h6M9 13h6" />
                      </svg>
                    </span>
                    <span className="booking-appointment-copy">
                      <strong>{salon?.name || "Salon appointment"}</strong>
                      <small>{formatAppointmentSummary(appointmentStartAt, appointmentTimeZone)} · <ServiceName serviceIds={appointment.serviceIds} serviceId={appointment.serviceId} services={data.services} /></small>
                    </span>
                    <StatusPill status={arrivalLabel(data.visits.find(v=>v.appointmentId===appointment.id),appointment.status)} />
                  </button>
                </Card>
              );
            })}</div>}
        </div>
        {data.visits.some((visit) => visit.estimatedWaitMinutes === undefined && activeVisitStatuses.has(visit.status)) &&
          <p className="privacy-note">A wait estimate is shown only when the API supplies one; this view does not calculate queue timing in the browser.</p>}
        {appointmentDetails && (
          <BottomSheet
            title={appointmentCancelConfirmOpen ? "Cancel appointment?" : "Appointment details"}
            onClose={() => {
              setAppointmentDetailsId("");
              setAppointmentCancelConfirmOpen(false);
            }}
          >
            {appointmentCancelConfirmOpen ? (
              <div className="booking-details-sheet">
                <p>The salon's cancellation policy will be checked by the server. If cancellation isn't allowed, your appointment will remain unchanged.</p>
                <Feedback error={error} />
                <div className="booking-sheet-actions">
                  <button type="button" className="button button-danger" disabled={busy} onClick={() => cancelAppointment(appointmentDetails)}>
                    {busy ? "Cancelling…" : "Confirm cancellation"}
                  </button>
                  <button type="button" className="button button-quiet" disabled={busy} onClick={() => setAppointmentCancelConfirmOpen(false)}>Keep appointment</button>
                </div>
              </div>
            ) : (
              <div className="booking-details-sheet">
                <div className="booking-details-heading">
                  <strong>{salons.find((item) => item.id === appointmentDetails.salonId)?.name || "Salon appointment"}</strong>
                  <StatusPill status={arrivalLabel(detailVisit,appointmentDetails.status)} />
                </div>
                <p>{formatDate(readField(appointmentDetails, "startAt", "startsAt"), { timeZone: appointmentDetailsTimeZone })}</p>
                <p><ServiceName serviceIds={appointmentDetails.serviceIds} serviceId={appointmentDetails.serviceId} services={data.services} /></p>
                {appointmentDetails.bookingPaymentId && <button className="button button-secondary" disabled={busy}
                  onClick={()=>viewBookingPayment(appointmentDetails,appointmentDetailsSalon,appointmentDetailsTimeZone)}>
                  {appointmentDetails.bookingPaymentStatus==="captured"?"View payment":"Check payment"}</button>}
                {detailVisit && <PaymentReceipt visit={detailVisit} payments={data.payments} salon={appointmentDetailsSalon?.name}/>}
                {detailVisit && <button className="button button-primary" onClick={()=>{setAppointmentDetailsId("");openTracker(detailVisit.id)}}>Track visit & check in</button>}
                {appointmentDetails.offerSnapshot && <p className="booking-offer-detail">
                  {appointmentDetails.offerSnapshot.name} · Combo price {formatCurrency(appointmentDetails.offerPriceInr ?? appointmentDetails.offerSnapshot.offerPriceInr)}
                </p>}
                <div className="booking-sheet-actions">
                  <button type="button" className="button button-secondary" disabled={busy || appointmentDetails.status==="payment_pending"} onClick={() => {
                    window.history.back();
                    setAppointmentDetailsId("");
                    reschedule(appointmentDetails);
                  }}>Reschedule</button>
                  <button type="button" className="button button-quiet" disabled={busy} onClick={() => {
                    setError("");
                    setAppointmentCancelConfirmOpen(true);
                  }}>Cancel appointment</button>
                </div>
              </div>
            )}
          </BottomSheet>
        )}
        {trackedVisit && (
          <CustomerVisitTracker
            visit={trackedVisit}
            salon={salons.find((item) => item.id === trackedVisit.salonId)}
            barbers={data.barbers}
            services={data.services}
            payment={trackedPayment}
            reviewed={reviewedVisitIds.has(trackedVisit.id)}
            reviewVisitId={reviewVisitId}
            reviewRating={reviewRating}
            reviewComment={reviewComment}
            setReviewRating={setReviewRating}
            setReviewComment={setReviewComment}
            onSubmitReview={submitReview}
            onCancelReview={() => setReviewVisitId("")}
            onStartReview={() => { setReviewVisitId(trackedVisit.id); setError(""); setSuccess(""); }}
            onClose={() => window.history.back()}
            onTheWay={() => markOnTheWay(trackedVisit)} onLate={() => markOnTheWay(trackedVisit,true)}
            onCheckIn={() => checkInVisit(trackedVisit)}
            onCancel={() => cancelVisit(trackedVisit)}
            onReschedule={canRescheduleTrackedAppointment ? () => {
              setTrackedVisitId("");
              window.history.back();
              reschedule(trackedAppointment);
            } : null}
            onScanQr={() => {
              setTrackedVisitId("");
              window.history.back();
              setPage("qr");
            }}
            onViewHistory={() => {
              setTrackedVisitId("");
              window.history.back();
              setHistoryFilter(trackedVisit.status === "no_show" ? "no_show"
                : trackedVisit.status === "cancelled" ? "cancelled" : "completed");
              setPage("history");
            }}
            busy={busy}
            error={error}
            syncError={syncError}
            lastRefreshAt={lastRefreshAt}
          />
        )}
      </section>
    );
  }

  if (page === "history") {
    const historicalVisits = data.visits.filter((visit) => !activeVisitStatuses.has(visit.status) || visit.metadata?.lifecycle?.reviewedAt);
    const historicalAppointments = data.appointments.filter((appointment) =>
      ["cancelled", "completed", "no_show"].includes(appointment.status));
    const normalizeHistoryStatus = (status) => {
      if (status === "no-show") return "no_show";
      if (status === "canceled") return "cancelled";
      return status;
    };
    const inDateRange = (value) => {
      if (!value) return true;
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return true;
      const key = dateAtTimezone("Asia/Kolkata", date);
      return (!historyStartDate || key >= historyStartDate) && (!historyEndDate || key <= historyEndDate);
    };
    const visibleVisits = historicalVisits
      .filter((visit) => (visit.metadata?.lifecycle?.reviewedAt?"unserved":normalizeHistoryStatus(visit.status)) === historyFilter)
      .filter((visit) => inDateRange(visit.appointmentAt || visit.completedAt || visit.updatedAt || visit.createdAt))
      .sort((a, b) => new Date(b.completedAt || b.updatedAt || b.createdAt) - new Date(a.completedAt || a.updatedAt || a.createdAt));
    const visibleAppointments = historicalAppointments
      .filter((appointment) => normalizeHistoryStatus(appointment.status) === historyFilter)
      .filter((appointment) => !historicalVisits.some((visit) =>
        visit.appointmentId === appointment.id
        || (visit.appointment_id && visit.appointment_id === appointment.id)))
      .filter((appointment) => inDateRange(readField(appointment, "startAt", "startsAt") || appointment.updatedAt || appointment.createdAt))
      .sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt));
    const hasHistory = visibleVisits.length || visibleAppointments.length;
    const detailVisit = data.visits.find((visit) => visit.id === historyDetailId);
    const detailAppointment = data.appointments.find((appointment) => appointment.id === historyDetailId);
    const detailRecord = detailVisit || detailAppointment;
    const detailSalon = detailRecord ? salons.find((salon) => salon.id === detailRecord.salonId) : null;
    const detailPayment = detailVisit && paidSummary(data.payments,detailVisit.id);
    const detailReviewed = detailVisit ? reviewedVisitIds.has(detailVisit.id) : false;
    return (
      <section className="workspace history-workspace">
        <div className="page-intro compact-intro"><div><h1>Visit history</h1><p>Receipts and verified reviews</p></div></div>
        <Feedback error={error} success={success} />
        <div className="history-status-tabs" role="tablist" aria-label="Visit history status">
          {[
            ["completed", "Completed"],
            ["cancelled", "Cancelled"],
            ["no_show", "No-show"],
            ...(historicalVisits.some(v=>v.metadata?.lifecycle?.reviewedAt)?[["unserved","Unserved"]]:[])
          ].map(([status, label]) => (
            <button
              type="button"
              role="tab"
              aria-selected={historyFilter === status}
              className={historyFilter === status ? "selected" : ""}
              key={status}
              onClick={() => { setHistoryFilter(status); setHistoryDetailId(""); }}
            >{label}</button>
          ))}
        </div>
        <div className="history-date-range" aria-label="Filter visit history by date">
          <label>From<input type="date" value={historyStartDate} max={historyEndDate || undefined} onChange={(event) => setHistoryStartDate(event.target.value)} /></label>
          <label>To<input type="date" value={historyEndDate} min={historyStartDate || undefined} onChange={(event) => setHistoryEndDate(event.target.value)} /></label>
          {(historyStartDate || historyEndDate) && <button type="button" onClick={() => { setHistoryStartDate(""); setHistoryEndDate(""); }}>Clear</button>}
        </div>
        {dataLoading ? <div className="loading-inline" role="status">Loading visit history…</div>
          : hasHistory ? (
            <div className="visit-list">
              {visibleVisits.map((visit) => {
                const salon = salons.find((item) => item.id === visit.salonId);
                const payment = paidSummary(data.payments,visit.id);
                const visitDate = visit.appointmentAt || visit.completedAt || visit.createdAt;
                return (
                  <Card className="visit-card history-visit-card" key={`visit-${visit.id}`} role="button" tabIndex={0}
                    aria-label={`View ${salon?.name || "salon"} visit details`}
                    onClick={() => setHistoryDetailId(visit.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setHistoryDetailId(visit.id);
                      }
                    }}>
                    <div className="history-card-main">
                      <div className="visit-title"><div><h2>{salon?.name || "Salon visit"}</h2><p><ServiceName serviceIds={visit.serviceIds} serviceId={visit.serviceId} services={data.services} /></p></div><StatusPill status={arrivalLabel(visit,visit.status)} /></div>
                      <p className="muted">{visitDate ? formatDate(visitDate) : "Date unavailable"}</p>
                      {visit.status === "completed" && (payment
                        ? <div className="history-payment-summary"><strong>{checkoutPrice(payment.amount ?? payment.amountInr)}</strong><span>Received · {(payment.method || payment.paymentMethod || "recorded").toUpperCase()}</span></div>
                        : <p className="history-no-payment">No payment receipt recorded</p>)}
                    </div>
                    {visit.status === "completed" && <div className="history-card-actions">
                      <button type="button" className="history-secondary-action" onClick={(event) => { event.stopPropagation(); setHistoryDetailId(visit.id); }}>Receipt</button>
                      <button type="button" className="history-secondary-action" disabled={reviewedVisitIds.has(visit.id)} onClick={(event) => {
                        event.stopPropagation();
                        setReviewVisitId(visit.id);
                        setHistoryDetailId(visit.id);
                        setError("");
                        setSuccess("");
                      }}>{reviewedVisitIds.has(visit.id) ? "Rated" : "Rate visit"}</button>
                      <button type="button" className="history-rebook-action" disabled={!salon} onClick={(event) => { event.stopPropagation(); rebook(visit); }}>Rebook</button>
                    </div>}
                  </Card>
                );
              })}
              {visibleAppointments.map((appointment) => {
                const salon = salons.find((item) => item.id === appointment.salonId);
                return (
                  <Card className="appointment-card history-visit-card" key={`appointment-${appointment.id}`} role="button" tabIndex={0}
                    onClick={() => setHistoryDetailId(appointment.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setHistoryDetailId(appointment.id);
                      }
                    }}>
                    <div className="visit-title"><div><h2>{salon?.name || "Salon appointment"}</h2><p><ServiceName serviceIds={appointment.serviceIds} serviceId={appointment.serviceId} services={data.services} /></p></div><StatusPill status={appointment.status} /></div>
                    <p className="muted">{formatDate(readField(appointment, "startAt", "startsAt"))}</p>
                    {normalizeHistoryStatus(appointment.status) === "completed" && <button type="button" className="history-rebook-action" disabled={!salon} onClick={(event) => { event.stopPropagation(); rebook(appointment); }}>Rebook</button>}
                  </Card>
                );
              })}
            </div>
          ) : <EmptyState title={`No ${historyFilter === "no_show" ? "no-show" : historyFilter} visits`}>
            Visits with this status will appear here when recorded.
          </EmptyState>}
        {detailRecord && <BottomSheet className="history-receipt-sheet" title={detailVisit ? "Visit receipt" : "Visit details"} onClose={() => { setHistoryDetailId(""); if (reviewVisitId === detailVisit?.id) setReviewVisitId(""); }}>
          <div className="history-detail-content">
            <div className="history-detail-heading"><div><p className="eyebrow">{detailSalon?.name || "Salon visit"}</p><h2><ServiceName serviceIds={detailRecord.serviceIds} serviceId={detailRecord.serviceId} services={data.services} /></h2></div><StatusPill status={detailRecord.status} /></div>
            {detailPayment ? (
              <div className="history-detail-receipt">
                <div className="history-receipt-heading"><span>Payment receipt</span><StatusPill status={detailPayment.status} /></div>
                <PaymentReceipt visit={detailVisit} payments={data.payments} salon={detailSalon?.name}/>
                <strong>{detailPayment.status === "paid" ? checkoutPrice(detailPayment.amount ?? detailPayment.amountInr) : "Payment status unavailable"}</strong>
                {detailPayment.status === "paid" && <p>Received · {(detailPayment.method || detailPayment.paymentMethod || "recorded").toUpperCase()}</p>}
                <div className="history-receipt-meta">
                  {detailPayment.createdAt && <small>Recorded {formatDate(detailPayment.createdAt)}</small>}
                  {detailPayment.id && <small>Reference <span>{detailPayment.id}</span></small>}
                </div>
              </div>
            ) : detailVisit?.status === "completed"
              ? <p className="inline-note">No payment receipt has been recorded for this completed visit.</p>
              : <p className="inline-note">No payment receipt is available for this record.</p>}
            {detailVisit?.status === "completed" && (
              detailReviewed
                ? <p className="inline-note">You have already submitted a review for this visit.</p>
                : reviewVisitId === detailVisit.id
                  ? <section className="history-review-panel">
                    <div className="history-review-heading"><h3>Rate your visit</h3><p>Your feedback helps the salon improve.</p></div>
                    <form className="review-form history-review-form" onSubmit={submitReview}>
                      <SelectField label="Rating" value={reviewRating} onChange={(event) => setReviewRating(event.target.value)} required>
                        {[5, 4, 3, 2, 1].map((rating) => <option value={rating} key={rating}>{rating} / 5</option>)}
                      </SelectField>
                      <Field label="Comment (optional)">
                        <textarea value={reviewComment} maxLength={2000} onChange={(event) => setReviewComment(event.target.value)} rows={3} />
                      </Field>
                      <div className="button-row">
                        <button className="button" disabled={busy} type="submit">{busy ? "Submitting…" : "Submit review"}</button>
                        <button className="button button-quiet" disabled={busy} type="button" onClick={() => setReviewVisitId("")}>Cancel</button>
                      </div>
                    </form>
                  </section>
                  : <button type="button" className="button button-secondary history-rate-action" onClick={() => setReviewVisitId(detailVisit.id)}>Rate this visit</button>
            )}
            <div className="history-detail-actions">
              {detailRecord.status !== "cancelled" && detailRecord.status !== "no_show" && <button type="button" className="button history-rebook-action" disabled={!detailSalon} onClick={() => rebook(detailRecord)}>Rebook</button>}
              <button type="button" className="button button-secondary" onClick={() => setPage("profile")}>Issue / support</button>
            </div>
          </div>
        </BottomSheet>}
      </section>
    );
  }

  if (page === "notifications") {
    return (
      <section className="workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Updates</p><h1>Notifications</h1><p>Messages recorded by BYS for your account.</p></div><button className="button button-quiet" onClick={() => setPage("profile")}>Back to profile</button></div>
        {data.notifications.length === 0 ? dataLoading ? <div className="loading-inline" role="status">Loading notifications…</div> : <EmptyState title="You're all caught up">New account notifications will show here when available.</EmptyState> :
          <div className="visit-list">{data.notifications.map((notification) => (
            <Card className="notification-card" key={notification.id}>
              <span className="notification-dot" aria-hidden="true" />
              <div><h2>{notification.title || notification.type || "BYS update"}</h2><p>{notification.message || notification.body || "Notification details were not provided."}</p><small className="muted">{formatDate(notification.createdAt)}</small></div>
            </Card>
          ))}</div>}
      </section>
    );
  }

  if (page === "reviews") {
    return (
      <section className="workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Your feedback</p><h1>Reviews</h1><p>Read your submitted reviews.</p></div><button className="button button-quiet" onClick={() => setPage("profile")}>Back to profile</button></div>
        {data.reviews.length === 0 ? dataLoading ? <div className="loading-inline" role="status">Loading reviews…</div> : <EmptyState title="No reviews yet">Review submission is unavailable until the API verifies the completed visit.</EmptyState> :
          <div className="visit-list">{data.reviews.map((review) => (
            <Card className="review-card" key={review.id}>
              <strong>{review.rating ? `${review.rating} / 5` : "Review"}</strong>
              <p>{review.comment || review.text || "No written feedback."}</p>
              <small className="muted">{formatDate(review.createdAt)}</small>
            </Card>
          ))}</div>}
      </section>
    );
  }

  if (page === "onboarding") {
    if (!user.phone && user.email) return <SignIn onMobileVerified={onMobileVerified} />;
    return <OwnerOnboardingScreen key={user.id} user={user} setPage={setPage}
      onSalonCreated={onSalonCreated} />;
  }

  return <AccountWorkspace user={user} data={data} refresh={refresh} setPage={setPage} onSignOut={signOut}
    hasOwnerAccess={hasOwnerAccess} onSwitchWorkspace={onSwitchWorkspace} />;
}

function OwnerOnboardingScreen({ user, setPage, onSalonCreated }) {
  const [created, setCreated] = useState(null);
  const [application, setApplication] = useState(null);
  const [applicationLoading, setApplicationLoading] = useState(true);
  const [applicationError, setApplicationError] = useState("");
  const [applicationBusy, setApplicationBusy] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    Promise.all([request("/api/me/onboarding/application"), request("/api/me/profile")])
      .then(([result, profile]) => {
        if (!active) return;
        setApplication({ ...result, profileName: profile.displayName });
      })
      .catch((requestError) => {
        if (active) setApplicationError(requestError.message);
      })
      .finally(() => {
        if (active) setApplicationLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function submitApplication(details) {
    if (submitting.current) return;
    submitting.current = true;
    setApplicationBusy(true);
    setApplicationError("");
    try {
      const result = await request("/api/me/salons", {
        method: "POST", body: JSON.stringify(details), signal: AbortSignal.timeout(30000)
      });
      const salonId = result?.salon?.id;
      const branchId = result?.branch?.id;
      if (!salonId || !branchId || typeof result.created !== "boolean") {
        throw new Error("Could not confirm salon creation. Please retry.");
      }
      const session = await refreshSession();
      if (session.user.id !== user.id) throw new Error("Your account changed. Please sign in again.");
      const salons = await request("/api/me/salons", { signal: AbortSignal.timeout(15000) });
      const salon = salons.find(item => item.id === salonId && item.membershipRole === "owner");
      if (!salon) throw new Error("Owner access could not be confirmed. Please retry.");
      const branches = await request("/api/me/salons/" + encodeURIComponent(salonId) + "/branches", {
        headers: { "X-TrimTime-Workspace": "owner" }, signal: AbortSignal.timeout(15000)
      });
      if (!branches.some(branch => branch.id === branchId && branch.salonId === salonId)) {
        throw new Error("Shop location could not be confirmed. Please retry.");
      }
      try { localStorage.removeItem("trimtime.owner-draft." + user.id); } catch {}
      setCreated({ salon, salons, isNew: result.created });
      window.scrollTo(0, 0);
    } catch (requestError) {
      setApplicationError(requestError.message);
    } finally {
      submitting.current = false;
      setApplicationBusy(false);
    }
  }

  if (created) return (
    <section className="owner-onboarding-workspace">
      <div className="salon-basic salon-created">
        <h1>{created.isNew ? "Salon created" : "Salon already created"}</h1>
        <div className="created-check" aria-hidden="true">
          <svg width="58" height="58" viewBox="0 0 48 48" fill="none">
            <path d="m7 25 11 11 23-25" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
        <h2>Your salon is ready!</h2>
        <b>{created.salon.name}</b>
        <span>Owner access active</span>
        <p>Set up the essentials when you are ready.<br/>You can manage your salon now.</p>
        <button type="button" className="created-summary" onClick={() => onSalonCreated("owner-setup", created.salons)}>
          <svg width="48" height="48" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/>
          </svg>
          <div><b>Finish your salon</b><p>Services, team and business hours</p></div>
        </button>
        <button className="basic-next created-services" onClick={() => onSalonCreated("owner-team", created.salons)}>Set up services</button>
        <button className="basic-next" onClick={() => onSalonCreated("owner-home", created.salons)}>Go to dashboard</button>
      </div>
    </section>
  );

  return (
    <section className="workspace owner-onboarding-workspace">
      <div className="page-intro compact-intro">
        <h1>Set Up My Salon</h1>
        <button type="button" className="button button-quiet" onClick={() => setPage("profile")}>Back to profile</button>
      </div>
      <Feedback error={applicationError} />
      {applicationLoading
        ? <div className="loading-inline" role="status">Loading saved details…</div>
        : <SalonWizard onBack={() => setPage("profile")} application={application} user={user} submit={submitApplication} busy={applicationBusy}/>}
    </section>
  );
}

function AccountWorkspace({
  user, data = {}, refresh, setPage, onSignOut, hasOwnerAccess = false, onSwitchWorkspace,
}) {
  const isCustomer = user.role === "customer";
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(isCustomer);
  const [profileError, setProfileError] = useState("");
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(user.displayName || user.name || "");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState("");
  const [locale, setLocale] = useState("en");
  const [notificationPreferences, setNotificationPreferences] = useState({
    bookingUpdates: true,
    queueUpdates: true,
    promotions: false,
  });
  const [languageOpen, setLanguageOpen] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [deleteDetails, setDeleteDetails] = useState("");
  const [supportOpen, setSupportOpen] = useState(false);
  const [supportType, setSupportType] = useState("support");
  const [supportDetails, setSupportDetails] = useState("");
  const [supportBusy, setSupportBusy] = useState(false);
  const [supportError, setSupportError] = useState("");
  const [supportFeedback, setSupportFeedback] = useState("");
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);

  useEffect(() => {
    if (!isCustomer) return undefined;
    let active = true;
    setProfileLoading(true);
    setProfileError("");
    request("/api/me/profile")
      .then((result) => {
        if (!active) return;
        setProfile(result);
        setDisplayName(result.displayName || user.displayName || user.name || "");
        setLocale(result.locale || "en");
        try { localStorage.setItem("trimtime.locale", result.locale || "en"); } catch {}
        window.dispatchEvent(new CustomEvent("trimtime:locale-changed", { detail: result.locale || "en" }));
        try { localStorage.setItem("trimtime.locale", result.locale || "en"); } catch {}
        window.dispatchEvent(new CustomEvent("trimtime:locale-changed", { detail: result.locale || "en" }));
        setNotificationPreferences(result.notificationPreferences || {
          bookingUpdates: true,
          queueUpdates: true,
          promotions: false,
        });
      })
      .catch((requestError) => {
        if (active) setProfileError(requestError.message);
      })
      .finally(() => {
        if (active) setProfileLoading(false);
      });
    return () => { active = false; };
  }, [isCustomer, user.id]);

  async function saveProfile(event) {
    event.preventDefault();
    setProfileBusy(true);
    setProfileError("");
    setProfileFeedback("");
    try {
      const result = await request("/api/me/profile", {
        method: "PATCH",
        body: JSON.stringify({ displayName: displayName.trim() }),
      });
      setProfile(result);
      setDisplayName(result.displayName);
      setEditing(false);
      setProfileFeedback("Profile updated.");
      await refresh?.();
    } catch (requestError) {
      setProfileError(requestError.message);
    } finally {
      setProfileBusy(false);
    }
  }

  async function savePreferences(event) {
    event.preventDefault();
    setProfileBusy(true);
    setProfileError("");
    setProfileFeedback("");
    try {
      const result = await request("/api/me/profile", {
        method: "PATCH",
        body: JSON.stringify({
          ...(languageOpen ? { locale } : { notificationPreferences }),
        }),
      });
      setProfile(result);
      setLocale(result.locale || "en");
      setNotificationPreferences(result.notificationPreferences || notificationPreferences);
      setLanguageOpen(false);
      setNotificationOpen(false);
      setProfileFeedback("Preferences updated.");
      await refresh?.();
    } catch (requestError) {
      setProfileError(requestError.message);
    } finally {
      setProfileBusy(false);
    }
  }

  function openSupport(type) {
    setPrivacyOpen(false);
    setSupportType(type);
    setSupportError("");
    setSupportFeedback("");
    setSupportOpen(true);
  }

  async function submitSupport(event) {
    event.preventDefault();
    setSupportBusy(true);
    setSupportError("");
    setSupportFeedback("");
    try {
      await request("/api/complaints", {
        method: "POST",
        body: JSON.stringify({
          type: supportType,
          details: supportDetails.trim(),
        }),
      });
      setSupportDetails("");
      setSupportOpen(false);
      setSupportFeedback("Your request was sent to BYS support.");
      await refresh?.();
    } catch (requestError) {
      setSupportError(requestError.message);
    } finally {
      setSupportBusy(false);
    }
  }

  async function submitDeletion(event) {
    event.preventDefault();
    setSupportBusy(true);
    setSupportError("");
    setSupportFeedback("");
    try {
      await request("/api/me/account-deletion-request", {
        method: "POST",
        body: JSON.stringify({
          confirmed: deleteConfirmed,
          details: deleteDetails.trim(),
        }),
      });
      setDeleteDetails("");
      setDeleteConfirmed(false);
      setDeleteOpen(false);
      setPrivacyOpen(false);
      setSupportFeedback("Account deletion request submitted for support review.");
      await refresh?.();
    } catch (requestError) {
      setSupportError(requestError.message);
    } finally {
      setSupportBusy(false);
    }
  }

  const accountName = profile?.displayName || user.displayName || user.name || "BYS account";
  const initials = accountName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "B";
  const maskedPhone = user.phone ? `•••• ${user.phone.slice(-4)}` : "Phone number unavailable";
  const complaints = Array.isArray(data.complaints) ? data.complaints : [];
  const settingIcon = (name) => {
    const icons = {
      edit: <><path d="m15 5 4 4" /><path d="M4 20l4.3-.9L19 8.4a2.1 2.1 0 0 0-3-3L5.3 16.1 4 20Z" /></>,
      language: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
      notifications: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></>,
      privacy: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" /><path d="m9 12 2 2 4-4" /></>,
      salon: <><path d="M3 10h18l-1.5-6h-15L3 10Z" /><path d="M5 10v10h14V10M9 20v-6h6v6" /></>,
      support: <><circle cx="12" cy="12" r="9" /><path d="M9.6 9a2.5 2.5 0 1 1 4.7 1.2c-.8 1.2-2.3 1.4-2.3 3.3M12 17h.01" /></>,
      workspace: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></>,
      data: <><path d="M5 3h10l4 4v14H5z" /><path d="M14 3v5h5M8 13h8M8 17h8" /></>,
    };
    return <span className="profile-setting-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg></span>;
  };

  if (!isCustomer) {
    return (
      <section className="workspace narrow-workspace owner-account-workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Your account</p><h1>Profile</h1><p>Manage your identity and account settings.</p></div></div>
        <Card className="profile-identity-card owner-account-identity-card">
          <div className="profile-identity-avatar">{initials}</div>
          <div className="profile-identity-copy">
            <h2>{accountName}</h2>
            <p>{maskedPhone}</p>
            <StatusPill status={user.role} />
          </div>
        </Card>
        <div className="owner-account-security"><AccountSecurity/></div>
        {onSwitchWorkspace && <button type="button" className="profile-setting-row" onClick={() => onSwitchWorkspace("customer")}>
          {settingIcon("workspace")}
          <span><strong>Customer Mode</strong><small>Book and manage your personal visits</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>}
        {onSignOut && <button type="button" className="profile-signout-button" onClick={() => setSignOutConfirmOpen(true)}>Sign out <span aria-hidden="true">→</span></button>}
        {signOutConfirmOpen && <BottomSheet title="Sign out of BYS?" onClose={() => setSignOutConfirmOpen(false)}>
          <div className="profile-preference-form">
            <p className="inline-note">This ends your BYS session on this device.</p>
            <div className="button-row">
              <button type="button" className="button" onClick={() => { setSignOutConfirmOpen(false); onSignOut?.(); }}>Sign out</button>
              <button type="button" className="button button-quiet" onClick={() => setSignOutConfirmOpen(false)}>Cancel</button>
            </div>
          </div>
        </BottomSheet>}
      </section>
    );
  }

  return (
    <section className="workspace narrow-workspace profile-workspace">
      <div className="page-intro compact-intro"><div><h1>Profile</h1><p>Personal account</p></div></div>
      <ProfilePhoto/>
      <Feedback error={profileError} success={profileFeedback} />
      <Feedback success={supportFeedback} />
      <Card className="profile-identity-card">
        <div className="profile-identity-avatar">{initials}</div>
        <div className="profile-identity-copy">
          <h2>{profileLoading ? "Loading profile…" : accountName}</h2>
          <p>{maskedPhone}</p>
          <small>Phone changes require verification by OTP.</small>
        </div>
      </Card>
      <div className="profile-settings-list">
        <button type="button" className="profile-setting-row" onClick={() => {
          setProfileFeedback("");
          setEditing(true);
        }}>
          {settingIcon("edit")}
          <span><strong>Edit profile</strong><small>Name and verified contact</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => { setLocale(profile?.locale || "en"); setLanguageOpen(true); }}>
          {settingIcon("language")}
          <span><strong>Language</strong><small>{profile?.locale === "ta" ? "Tamil" : "English"} · preferred language</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => { setNotificationPreferences(profile?.notificationPreferences || notificationPreferences); setNotificationOpen(true); }}>
          {settingIcon("notifications")}
          <span><strong>Notifications</strong><small>Booking, queue and promotion preferences</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => setPrivacyOpen(true)}>
          {settingIcon("privacy")}
          <span><strong>Privacy &amp; account</strong><small>Ask support about your data</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => hasOwnerAccess
          ? onSwitchWorkspace?.("owner")
          : setPage("onboarding")}>
          {settingIcon("salon")}
          <span><strong>{hasOwnerAccess ? "Manage My Salon" : "Set Up My Salon"}</strong>
            <small>{hasOwnerAccess ? "Switch to Salon Owner Mode" : "Create your salon in a few steps"}</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => openSupport("support")}>
          {settingIcon("support")}
          <span><strong>Help &amp; support</strong><small>Contact support and view requests</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
      </div>
      {complaints.length > 0 && (
        <section className="profile-support-history" aria-labelledby="support-history-title">
          <h2 id="support-history-title">Support requests</h2>
          {complaints.map((complaint) => (
            <details className="profile-support-item" key={complaint.id}>
              <summary>
                <span>{complaint.details || complaint.description || "Support request"}</span>
                <StatusPill status={complaint.status || "open"} />
              </summary>
              <p>{complaint.details || complaint.description || "Support request"}</p>
              {complaint.createdAt && <small>Submitted {formatDate(complaint.createdAt)}</small>}
            </details>
          ))}
        </section>
      )}
      <AccountSecurity/>
      {onSignOut && <button type="button" className="profile-signout-button" onClick={() => setSignOutConfirmOpen(true)}>Sign out <span aria-hidden="true">→</span></button>}
      {signOutConfirmOpen && <BottomSheet title="Sign out of BYS?" onClose={() => setSignOutConfirmOpen(false)}>
        <div className="profile-preference-form">
          <p className="inline-note">This ends your BYS session on this device.</p>
          <div className="button-row">
            <button type="button" className="button" onClick={() => { setSignOutConfirmOpen(false); onSignOut?.(); }}>Sign out</button>
            <button type="button" className="button button-quiet" onClick={() => setSignOutConfirmOpen(false)}>Cancel</button>
          </div>
        </div>
      </BottomSheet>}
      {editing && <BottomSheet title="Edit profile" onClose={() => setEditing(false)}>
        <form className="profile-edit-form" onSubmit={saveProfile}>
          <Field
            label="Display name"
            value={displayName}
            maxLength={80}
            autoComplete="name"
            onChange={(event) => setDisplayName(event.target.value)}
            required
          />
          <p className="inline-note">Your phone number stays verified and cannot be changed here.</p>
          <div className="button-row">
            <button type="submit" className="button" disabled={profileBusy || !displayName.trim()}>{profileBusy ? "Saving…" : "Save changes"}</button>
            <button type="button" className="button button-quiet" disabled={profileBusy} onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      </BottomSheet>}
      {languageOpen && <BottomSheet title="Language" onClose={() => setLanguageOpen(false)}>
        <form className="profile-preference-form" onSubmit={savePreferences}>
          <p className="inline-note">Select the language used for future interface text. Existing server records are not translated.</p>
          <div className="profile-language-options">
            {[
              ["en", "English", "English"],
              ["ta", "Tamil", "தமிழ்"],
            ].map(([value, label, native]) => (
              <button type="button" key={value} className={locale === value ? "selected" : ""} aria-pressed={locale === value} onClick={() => setLocale(value)}>
                <span><strong>{label}</strong><small>{native}</small></span><span aria-hidden="true">{locale === value ? "✓" : ""}</span>
              </button>
            ))}
          </div>
          <div className="button-row">
            <button type="submit" className="button" disabled={profileBusy}>{profileBusy ? "Saving…" : "Save language"}</button>
            <button type="button" className="button button-quiet" disabled={profileBusy} onClick={() => setLanguageOpen(false)}>Cancel</button>
          </div>
        </form>
      </BottomSheet>}
      {notificationOpen && <BottomSheet title="Notification preferences" onClose={() => setNotificationOpen(false)}>
        <form className="profile-preference-form" onSubmit={savePreferences}>
          <p className="inline-note">Preferences are stored with your account. Delivery remains subject to provider configuration.</p>
          {[
            ["bookingUpdates", "Booking updates", "Appointment confirmations and changes"],
            ["queueUpdates", "Queue updates", "Arrival, assignment and service status"],
            ["promotions", "Promotions", "Optional offers and salon announcements"],
          ].map(([key, title, description]) => (
            <button type="button" className="profile-toggle-row" key={key} aria-pressed={notificationPreferences[key]} onClick={() => setNotificationPreferences((current) => ({ ...current, [key]: !current[key] }))}>
              <span><strong>{title}</strong><small>{description}</small></span>
              <span className={`profile-toggle${notificationPreferences[key] ? " selected" : ""}`} aria-hidden="true"><i /></span>
            </button>
          ))}
          <div className="button-row">
            <button type="submit" className="button" disabled={profileBusy}>{profileBusy ? "Saving…" : "Save preferences"}</button>
            <button type="button" className="button button-quiet" disabled={profileBusy} onClick={() => setNotificationOpen(false)}>Cancel</button>
          </div>
        </form>
      </BottomSheet>}
      {privacyOpen && <BottomSheet title="Privacy & account" onClose={() => setPrivacyOpen(false)}>
        <div className="profile-privacy-content">
          <p>BYS retains account and visit records according to the applicable data-retention policy. Requests are reviewed by support and are not deleted automatically.</p>
          <button type="button" className="profile-setting-row" onClick={() => openSupport("privacy_request")}>
            {settingIcon("data")}<span><strong>Request data export or review</strong><small>Ask support about your account data</small></span><span className="profile-setting-chevron" aria-hidden="true">›</span>
          </button>
          <button type="button" className="profile-setting-row profile-delete-row" onClick={() => {
            setPrivacyOpen(false);
            setDeleteConfirmed(false);
            setDeleteOpen(true);
          }}>
            {settingIcon("privacy")}<span><strong>Request account deletion</strong><small>Creates a confirmed support request</small></span><span className="profile-setting-chevron" aria-hidden="true">›</span>
          </button>
        </div>
      </BottomSheet>}
      {deleteOpen && <BottomSheet title="Confirm deletion request" onClose={() => setDeleteOpen(false)}>
        <form className="profile-preference-form" onSubmit={submitDeletion}>
          <p className="inline-note">This creates a verified support request. It does not immediately delete your account or visit history.</p>
          <Field label="Reason for deletion">
            <textarea value={deleteDetails} maxLength={2000} rows={4} required onChange={(event) => setDeleteDetails(event.target.value)} />
          </Field>
          <label className="profile-confirm-row">
            <input type="checkbox" checked={deleteConfirmed} onChange={(event) => setDeleteConfirmed(event.target.checked)} />
            <span>I understand this request requires support review and is not immediate deletion.</span>
          </label>
          <Feedback error={supportError} />
          <div className="button-row">
            <button type="submit" className="button" disabled={supportBusy || !deleteConfirmed || deleteDetails.trim().length < 10}>{supportBusy ? "Submitting…" : "Submit deletion request"}</button>
            <button type="button" className="button button-quiet" disabled={supportBusy} onClick={() => setDeleteOpen(false)}>Cancel</button>
          </div>
        </form>
      </BottomSheet>}
      {supportOpen && <BottomSheet
        className="profile-support-sheet"
        title={supportType === "privacy_request" ? "Privacy & account support" : "Help & support"}
        onClose={() => setSupportOpen(false)}
      >
        <form className="profile-edit-form profile-support-form" onSubmit={submitSupport}>
          <p className="inline-note profile-support-intro">
            {supportType === "privacy_request"
              ? "Send a request to support about your account data. This does not immediately delete your account."
              : "Describe the issue and the support team will review your request."}
          </p>
          <Field label="How can we help?">
            <textarea value={supportDetails} maxLength={2000} rows={4} required onChange={(event) => setSupportDetails(event.target.value)} />
          </Field>
          <Feedback error={supportError} />
          <div className="button-row">
            <button type="submit" className="button" disabled={supportBusy || !supportDetails.trim()}>{supportBusy ? "Sending…" : "Send request"}</button>
            <button type="button" className="button button-quiet" disabled={supportBusy} onClick={() => setSupportOpen(false)}>Cancel</button>
          </div>
        </form>
      </BottomSheet>}
    </section>
  );
}

function OwnerHeading({title,subtitle,back,action}) {
  return <header className="op-heading">
    {back && <button type="button" aria-label="Back" onClick={back}><svg width="16" height="22" viewBox="0 0 16 22" aria-hidden="true"><path d="M12 4 5 11l7 7" fill="none" stroke="currentColor" strokeWidth="3.5"/></svg></button>}
    <div><h1>{title}</h1>{subtitle && <small>{subtitle}</small>}</div>{action}
  </header>;
}

function OwnerHelp({salon,back}){
  const [tickets,setTickets]=useState([]);
  const [error,report]=useState("");
  const [sending,send]=useState(false);
  const [confirmation,confirmCase]=useState("");
  const lock=useRef(false);
  const path=salon && "/api/me/salons/"+salon.id+"/support"+(salon.branchId?"?branchId="+encodeURIComponent(salon.branchId):"");
  useEffect(()=>{
    if(!path)return;
    const controller=new AbortController();
    request(path,{signal:controller.signal}).then(rows=>{if(!controller.signal.aborted)setTickets(current=>[...current.filter(c=>!rows.some(r=>r.id===c.id)),...rows]);})
      .catch(e=>{if(!controller.signal.aborted)report(e.message);});
    return ()=>controller.abort();
  },[path]);
  async function submit(e){
    e.preventDefault();
    if(!path||lock.current)return;
    const form=e.currentTarget;
    const fields=new FormData(form);
    const subject=fields.get("subject").trim(),details=fields.get("details").trim();
    if(subject.length<3||details.length<5)return report("Enter a subject and describe the issue.");
    lock.current=true;send(true);report("");confirmCase("");
    try{
      const result=await request(path,{method:"POST",body:JSON.stringify({subject,details})});
      setTickets(rows=>[{...result,details:subject+"\n"+details},...rows.filter(r=>r.id!==result.id)]);
      confirmCase("Request "+result.id.slice(0,8)+" · "+result.status);
      form.reset();
    }catch(e){report(e.message);}finally{lock.current=false;send(false);}
  }
  return <form className="owner-page tail-page" onSubmit={submit}>
    <OwnerHeading title="Help & support" subtitle="We can help with your salon" back={back}/>
    <details className="tail-history"><summary>Get help</summary><p>Include the screen name, what you tried and what happened. Never include OTPs, payment credentials or customer details.</p></details>
    <details className="tail-history"><summary>My support requests · {tickets.length}</summary>
      {!tickets.length&&!error&&<p>No requests yet.</p>}
      {tickets.map(t=><article key={t.id}><h3>{t.id.slice(0,8)} · {t.status}</h3><p style={{whiteSpace:"pre-line"}}>{t.details}</p>{t.replies?.map((r,i)=><p key={i}>Support · {r}</p>)}</article>)}
    </details>
    <h2>New request</h2>
    <Field label="Subject" name="subject" placeholder="Queue or appointment issue" required minLength={3} maxLength={100}/>
    <label className="field">Describe the problem<textarea name="details" rows={5} required minLength={5} maxLength={1800} placeholder="Tell us what happened…"/></label>
    <small>Leave out OTPs, payment details and personal information.</small>
    <Feedback error={error} success={confirmation}/>
    <button className="op-primary" disabled={sending||!path}>{sending?"Sending…":"Submit request"}</button>
  </form>;
}

function OwnerWorkspace({ ownerContext,quickAction,clearQuickAction,page, data, user, refresh, setPage, signOut, dataLoading, onSwitchWorkspace }) {
  const [salonId, setSalonId] = useState("");
  const [queue, setQueue] = useState([]);
  const [ownerSnapshot, setOwnerSnapshot] = useState(null);
  const [ownerSnapshotError, setOwnerSnapshotError] = useState("");
  const [queueError, setQueueError] = useState("");
  const [queueBusy, setQueueBusy] = useState(false);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const boardRef = useRef(null);
  const [ownerPublicToken, setOwnerPublicToken] = useState("");
  const [ownerPublicBranchCode, setOwnerPublicBranchCode] = useState("");
  const [ownerPublicQueue, setOwnerPublicQueue] = useState(null);
  const [ownerPublicError, setOwnerPublicError] = useState("");
  const [ownerPublicLoading, setOwnerPublicLoading] = useState(false);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerReviewTab, setCustomerReviewTab] = useState("customers");
  const [appointmentView, setAppointmentView] = useState("today");
  const [selectedAppointmentId, setSelectedAppointmentId] = useState("");
  const [ownerReschedulingAppointmentId, setOwnerReschedulingAppointmentId] = useState("");
  const [calendarDate, setCalendarDate] = useState(dateAtTimezone());
  const [receiptMethod,chooseReceipt] = useState("");
  const recording = useRef(false);
  const [paymentVisitId, setPaymentVisitId] = useState("");
  useEffect(() => {
    if (page !== "owner-reports") {setPaymentVisitId("");setOwnerReportTab("overview");setOwnerSubscriptionPlans([]);setOwnerSubscriptionData({subscription:null,transactions:[]});setOwnerPaymentRecords([]);}
  }, [page]);
  const [settingsEditor, editSettings] = useState("");

  useEffect(() => { editSettings(""); }, [page,salonId]);
  const [ownerReportTab, setOwnerReportTab] = useState("overview");
  const [financeRange,setFinanceRange] = useState("Today");
  const [ownerPaymentSettings, setOwnerPaymentSettings] = useState(null);
  const [ownerPaymentRecords, setOwnerPaymentRecords] = useState([]);
  const [ownerSubscriptionData, setOwnerSubscriptionData] = useState({ subscription: null, transactions: [] });
  const [ownerSubscriptionPlans, setOwnerSubscriptionPlans] = useState([]);
  const [ownerBillingLoading, setOwnerBillingLoading] = useState(false);
  const [subscriptionReceipt,setSubscriptionReceipt]=useState("");
  useEffect(()=>setSubscriptionReceipt(""),[salonId,page]);
  const [ownerPendingPaymentOrder, setOwnerPendingPaymentOrder] = useState(null);
  useEffect(()=>setOwnerPendingPaymentOrder(null),[salonId]);
  const [recurringConsent, setRecurringConsent] = useState({});
  const [pendingRecurringSubscription, setPendingRecurringSubscription] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [serviceToast, setServiceToast] = useState("");
  const [policy, setPolicy] = useState(null);
  const [policyError, setPolicyError] = useState("");
  const [salonPin, setSalonPin] = useState(null);
  const [salonPinAccuracy, setSalonPinAccuracy] = useState(null);
  const [salonMapAddress, setSalonMapAddress] = useState({ address: "", locality: "", city: "", pinCode: "" });
  const [salonAddressStatus, setSalonAddressStatus] = useState("");
  const [salonAddressSearch, setSalonAddressSearch] = useState("");
  const notificationTarget=useRef(null);
  const queueController=useRef(null);
  const [onlyUnread,setOnlyUnread]=useState(false);
  const [teamPage, setTeamPage] = useState("list");
  const [teamFilter, setTeamFilter] = useState("All");
  const [shiftTab, setShiftTab] = useState("Today");
  const [timeAway, setTimeAway] = useState("");
  const [periods, setPeriods] = useState([]);
  const [teamAvailability, setTeamAvailability] = useState({});
  const salonAddressRequest = useRef(null);
  const [branches, setBranches] = useState([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [branchHoursDraft, setBranchHoursDraft] = useState([]);
  const [hoursBranch,setHoursBranch]=useState("");
  const [branchHoursLoading, setBranchHoursLoading] = useState(false);
  const [scheduleBarberId, setScheduleBarberId] = useState("");
  const [scheduleRows, setScheduleRows] = useState([]);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleError, setScheduleError] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [inactiveTab, setInactiveTab] = useState(null);
  const [serviceDraft,setServiceDraft]=useState(null);
  const [offerDraft,setOfferDraft]=useState(null);
  const [ownerServiceSheetOpen, setOwnerServiceSheetOpen] = useState(false);
  const [editingServiceId, setEditingServiceId] = useState("");
  const [ownerCategorySheetOpen, setOwnerCategorySheetOpen] = useState(false);
  const [queueStatus,statusFilter]=useState("all");
  const [ownerQueueTab, setOwnerQueueTab] = useState("waiting");
  const [ownerQueueSearch, setOwnerQueueSearch] = useState("");
  const [ownerQueueFilterOpen, setOwnerQueueFilterOpen] = useState(false);
  const [queueBarber, setQueueBarber] = useState("all");
  const [queueUpdated, setQueueUpdated] = useState(null);
  const manualPending = useRef(false);

  const [ownerQueueSource, setOwnerQueueSource] = useState("all");
  const [visitMode, setVisitMode] = useState(null);
  const [ownerAppointmentCustomer, setOwnerAppointmentCustomer] = useState("");
  const [ownerAppointmentServiceId, setOwnerAppointmentServiceId] = useState("");
  const [ownerAppointmentBarberId, setOwnerAppointmentBarberId] = useState("");
  const [ownerAppointmentDate, setOwnerAppointmentDate] = useState(dateAtTimezone());
  const [ownerAppointmentSlots, setOwnerAppointmentSlots] = useState([]);
  const [ownerAppointmentSlot, setOwnerAppointmentSlot] = useState(null);
  const [ownerAvailabilityLoading, setOwnerAvailabilityLoading] = useState(false);
  const [ownerAvailabilityError, setOwnerAvailabilityError] = useState("");
  const [ownerIntakeCustomer, setOwnerIntakeCustomer] = useState("");
  const [walkInServices, setWalkInServices] = useState([]);
  const [ticket,setTicket]=useState(null);
  useEffect(()=>setTicket(null),[page,selectedBranchId]);
  const [walkInMobile, setWalkInMobile] = useState("");
  const walkInContacts = useRef(new Map());
  const visitReference = visit => visit.tokenNumber?"T-"+String(visit.tokenNumber).padStart(3,"0"):String(visit.publicReference || visit.reference || visit.id).slice(0, 8).toUpperCase();
  const [ownerIntakeBarberId, setOwnerIntakeBarberId] = useState("");
  const queueBusyRef = useRef(false);
  const queueScopeRef = useRef("");

  useEffect(() => {
    if (!serviceToast) return undefined;
    const timer = window.setTimeout(() => setServiceToast(""), 2400);
    return () => window.clearTimeout(timer);
  }, [serviceToast]);

  const salons = data.salons || [];
  const salon = salons.find((item) => item.id === salonId);
  const selectedBranch = branches.find((item) => item.id === selectedBranchId && item.salonId===salonId)
    || branches.find((item) => item.id === salon?.branchId)
    || null;
  const activeBranch=salon?.branchId||selectedBranch?.id;
  const [sharedPhotos,setSharedPhotos]=useState(false);
  useEffect(()=>setSharedPhotos(false),[page,salonId,activeBranch]);
  const branchResource=item=>salon?.branchId ? item.branchId===salon.branchId : !item.branchId||item.branchId===activeBranch;
  const services = data.services.filter((item) =>
    item.salonId === salonId && item.active !== false && branchResource(item));
  const barbers = data.barbers.filter((item) =>
    item.salonId === salonId && item.active !== false && branchResource(item));
  const categories = data.serviceCategories || [];
  const selectedScheduleBarberId = barbers.some((item) => item.id === scheduleBarberId)
    ? scheduleBarberId
    : barbers[0]?.id || "";

  function applyOwnerSubscriptionData(subscriptionData) {
    const dataValue = subscriptionData || { subscription: null, transactions: [] };
    setOwnerSubscriptionData(dataValue);
    const savedSubscription = dataValue.subscription;
    const status = savedSubscription?.status;
    if ((savedSubscription?.autoRenew || savedSubscription?.auto_renew)
      && ["authorization_pending", "authenticated", "pending", "halted"].includes(status)) {
      setPendingRecurringSubscription({
        ...savedSubscription,
        id: savedSubscription.id || savedSubscription.subscriptionId,
      });
    } else {
      setPendingRecurringSubscription(null);
    }
  }

  useEffect(() => {
    if (!salonId && salons.length) setSalonId(salons[0].id);
  }, [salonId, salons]);

  useEffect(() => {
    if (page !== "owner-reports" || !salonId) {
      setOwnerBillingLoading(false);
      return undefined;
    }
    let active = true;
    setOwnerPaymentSettings(null);
    setOwnerPaymentRecords([]);
    setOwnerSubscriptionData({subscription:null,transactions:[]});
    setOwnerBillingLoading(true);
    Promise.all([
      request(`/api/salons/${encodeURIComponent(salonId)}/payment-settings`),
      request(`/api/salons/${encodeURIComponent(salonId)}/payments`),
      request(`/api/salons/${encodeURIComponent(salonId)}/subscription`),
      request("/api/subscription-plans"),
    ]).then(([settings, payments, subscription, plans]) => {
      if (!active) return;
      setOwnerPaymentSettings(settings);
      setOwnerPaymentRecords(payments || []);
      applyOwnerSubscriptionData(subscription);
      setOwnerSubscriptionPlans(plans || []);
    }).catch((billingError) => {
      if (active) setError(billingError.message);
    }).finally(() => {
      if (active) setOwnerBillingLoading(false);
    });
    return () => { active = false; };
  }, [page, salonId]);

  async function refreshOwnerBilling() {
    const [settings, payments, subscription, plans] = await Promise.all([
      request(`/api/salons/${encodeURIComponent(salonId)}/payment-settings`),
      request(`/api/salons/${encodeURIComponent(salonId)}/payments`),
      request(`/api/salons/${encodeURIComponent(salonId)}/subscription`),
      request("/api/subscription-plans"),
    ]);
    setOwnerPaymentSettings(settings);
    setOwnerPaymentRecords(payments || []);
    applyOwnerSubscriptionData(subscription);
    setOwnerSubscriptionPlans(plans || []);
  }

  async function saveOwnerPaymentSettings(event) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const settings = await request(`/api/salons/${encodeURIComponent(salonId)}/payment-settings`, {
        method: "PATCH",
        body: JSON.stringify({
          onlinePaymentsEnabled: values.get("onlinePaymentsEnabled") === "on",
          advanceRequired: values.get("advanceRequired") === "on",
          advanceType: values.get("advanceType"),
          advanceValue: Number(values.get("advanceValue")),
        }),
      });
      setOwnerPaymentSettings({ ...ownerPaymentSettings, ...settings });
      setSuccess("Payment preferences saved. Customers can pay online only after account verification and settlement eligibility.");
    } catch (settingsError) {
      setError(settingsError.message);
    } finally {
      setBusy(false);
    }
  }

  async function startSubscriptionCheckout(plan) {
    setBusy(true);
    setError("");
    setSuccess("");
    let checkoutOpen = false;
    try {
      const order = await request("/api/subscriptions/orders", {
        method: "POST",
        headers: { "Idempotency-Key": window.crypto.randomUUID() },
        body: JSON.stringify({ salonId, planId: plan.id }),
      });
      if (order.betaAccess) {
        setSuccess("Beta access is active. No payment was taken.");
        await refreshOwnerBilling();
        return;
      }
      if (order.status === "order_unknown" || order.reconciliationRequired) {
        setOwnerPendingPaymentOrder(order);
        setError("Razorpay order creation could not be confirmed. Do not start another checkout; check its status or contact support.");
        return;
      }
      if (!["created", "authorized"].includes(order.status)) {
        setError("A subscription payment order is not currently payable. Contact support before creating another attempt.");
        return;
      }
      await launchOwnerSubscriptionOrderCheckout(order);
      checkoutOpen = true;
    } catch (subscriptionError) {
      setError(subscriptionError.message);
    } finally {
      if (!checkoutOpen) setBusy(false);
    }
  }

  async function startRecurringSubscriptionCheckout(plan) {
    if (!recurringConsent[plan.id]) {
      setError("Please explicitly consent to automatic recurring billing before continuing.");
      return;
    }
    setBusy(true);
    setError("");
    setSuccess("");
    let checkoutOpen = false;
    try {
      const subscription = await request("/api/subscriptions/recurring", {
        method: "POST",
        headers: { "Idempotency-Key": window.crypto.randomUUID() },
        body: JSON.stringify({
          salonId,
          planId: plan.id,
          autoRenew: true,
          consentVersion: "recurring-v1",
        }),
      });
      setPendingRecurringSubscription(subscription);
      if (subscription.reconciliationRequired || !subscription.providerSubscriptionId) {
        await refreshOwnerBilling();
        setError("Razorpay subscription creation could not be confirmed. Reconcile this request before retrying.");
        return;
      }
      await launchOwnerRecurringCheckout(subscription);
      checkoutOpen = true;
    } catch (subscriptionError) {
      setError(subscriptionError.message);
    } finally {
      if (!checkoutOpen) setBusy(false);
    }
  }

  async function reconcileOwnerRecurringSubscription(subscription = pendingRecurringSubscription) {
    if (!subscription?.id || !salonId) return;
    setBusy(true);
    setError("");
    try {
      const result = await request(`/api/subscriptions/${encodeURIComponent(subscription.id)}/reconcile`, {
        method: "POST",
        body: JSON.stringify({ salonId }),
      });
      setPendingRecurringSubscription(result.reconciliationRequired ? result : null);
      await refreshOwnerBilling();
      if (result.reconciliationRequired) {
        setError("Razorpay has not returned a matching subscription yet. Do not retry; contact support if this persists.");
      } else {
        setSuccess("Recurring subscription state was reconciled with Razorpay Test Mode.");
      }
    } catch (reconcileError) {
      setError(reconcileError.message);
    } finally {
      setBusy(false);
    }
  }

  async function launchOwnerRecurringCheckout(subscription) {
    const Razorpay = await loadRazorpayCheckout();
    const checkout = new Razorpay({
      key: subscription.keyId,
      subscription_id: subscription.providerSubscriptionId,
      name: "BYS",
      description: `${subscription.planName} recurring subscription (Test Mode)`,
      theme: { color: "#1B274A" },
      modal: {
        ondismiss: async () => {
          await reconcileOwnerRecurringSubscription(subscription);
        },
      },
      handler: async (response) => {
        try {
          const result = await request(`/api/subscriptions/${encodeURIComponent(subscription.id)}/verify`, {
            method: "POST",
            body: JSON.stringify({
              salonId,
              providerSubscriptionId: response.razorpay_subscription_id,
              paymentId: response.razorpay_payment_id,
              signature: response.razorpay_signature,
            }),
          });
          setPendingRecurringSubscription(null);
          setSuccess(result.status === "active"
            ? "Recurring subscription is active in Test Mode."
            : "Recurring authorization was verified; waiting for Razorpay to activate the subscription.");
          await refreshOwnerBilling();
        } catch (verificationError) {
          setError(verificationError.message);
          await reconcileOwnerRecurringSubscription(subscription);
        } finally {
          setBusy(false);
        }
      },
    });
    checkout.on("payment.failed", () => {
      setError("Recurring authorization was not completed. Reconcile the subscription before trying again.");
      setBusy(false);
    });
    checkout.open();
  }

  async function cancelOwnerRecurringSubscription(cancelAtCycleEnd) {
    const subscription = ownerSubscriptionData.subscription;
    if (!subscription?.id) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await request(`/api/subscriptions/${encodeURIComponent(subscription.id)}/cancel`, {
        method: "POST",
        body: JSON.stringify({ salonId, cancelAtCycleEnd }),
      });
      await refreshOwnerBilling();
      setSuccess(cancelAtCycleEnd
        ? "Recurring renewal was scheduled to stop at the current billing-period end."
        : "Recurring subscription cancellation was requested in Test Mode.");
      if (result.reconciliationRequired) {
        setSuccess("Cancellation is awaiting provider confirmation. Reconcile the subscription before retrying.");
        setPendingRecurringSubscription({ ...result, id: result.subscriptionId });
      }
    } catch (cancelError) {
      setError(cancelError.message);
    } finally {
      setBusy(false);
    }
  }

  async function launchOwnerSubscriptionOrderCheckout(order) {
    setOwnerPendingPaymentOrder(order);
    const Razorpay = await loadRazorpayCheckout();
    const checkout = new Razorpay({
      key: order.keyId,
      amount: order.amount,
      currency: order.currency,
      name: "BYS",
      description: "Salon subscription (Test Mode)",
      order_id: order.orderId,
      notes: { paymentAttemptId: order.id },
      theme: { color: "#1B274A" },
      modal: {
        ondismiss: async () => {
          try {
            const status = await request(`/api/payments/${order.id}`);
            if (status.status === "captured") {
              setOwnerPendingPaymentOrder(null); setSubscriptionReceipt(order.id); setOwnerReportTab("subscription");
              setSuccess("Subscription payment confirmed in Test Mode.");
              await refreshOwnerBilling();
            } else {
              setError("Checkout closed without confirmation. Verify status before starting another subscription.");
            }
          } catch (statusError) {
            setError(statusError.message);
          } finally {
            setBusy(false);
          }
        },
      },
      handler: async (response) => {
        try {
          const result = await request(`/api/payments/${order.id}/verify`, {
            method: "POST",
            body: JSON.stringify({
              orderId: response.razorpay_order_id,
              paymentId: response.razorpay_payment_id,
              signature: response.razorpay_signature,
            }),
          });
          if (result.status === "captured") {
            setOwnerPendingPaymentOrder(null); setSubscriptionReceipt(order.id); setOwnerReportTab("subscription");
            setSuccess("Subscription payment confirmed in Test Mode. Auto-renewal is not enabled.");
            await refreshOwnerBilling();
          } else {
            setError("Subscription payment has not been confirmed yet. Check its status before retrying.");
          }
        } catch (verificationError) {
          try {
            const status = await request(`/api/payments/${order.id}`);
            if (status.status === "captured") {
              setOwnerPendingPaymentOrder(null); setSubscriptionReceipt(order.id); setOwnerReportTab("subscription");
              setSuccess("Subscription payment confirmation was recovered in Test Mode.");
              await refreshOwnerBilling();
            } else {
              setError(verificationError.message);
            }
          } catch (statusError) {
            setError(statusError.message);
          }
        } finally {
          setBusy(false);
        }
      },
    });
    checkout.on("payment.failed", () => {
      setError("Razorpay did not capture this subscription payment.");
      setBusy(false);
    });
    checkout.open();
  }

  async function retryOwnerSubscriptionOrder() {
    if (!ownerPendingPaymentOrder) return;
    setBusy(true);
    setError("");
    let checkoutOpen = false;
    try {
      const status = await request(`/api/payments/${ownerPendingPaymentOrder.id}`);
      if(status.status==="captured"){
        setSubscriptionReceipt(ownerPendingPaymentOrder.id);
        setOwnerPendingPaymentOrder(null);
        setOwnerReportTab("subscription");
        await refreshOwnerBilling();
        return;
      }
      if (status.status === "order_unknown") {
        setError("Razorpay order creation remains unconfirmed. Do not retry checkout; contact support.");
        return;
      }
      if (!["created", "authorized"].includes(status.status)) {
        setOwnerPendingPaymentOrder(null);
        setError("This subscription order is no longer payable. Refresh the billing page before continuing.");
        return;
      }
      await launchOwnerSubscriptionOrderCheckout(ownerPendingPaymentOrder);
      checkoutOpen = true;
    } catch (retryError) {
      setError(retryError.message);
    } finally {
      if (!checkoutOpen) setBusy(false);
    }
  }

  useEffect(() => {
    if (!salonId) {
      setBranches([]);
      setSelectedBranchId("");
      return undefined;
    }
    let active = true;
    setBranches([]);
    setBranchesLoading(true);
    request(`/api/me/salons/${salonId}/branches`)
      .then((result) => {
        if (!active) return;
        const nextBranches = Array.isArray(result) ? result : [];
        setBranches(nextBranches);
        let saved;
        try {saved=sessionStorage.getItem("owner-branch:"+user.id+":"+salonId);}catch{}
        setSelectedBranchId(nextBranches.find(b=>b.id===(salon?.branchId||saved))?.id||nextBranches[0]?.id||"");
      })
      .catch((requestError) => {
        if (active) {
          setBranches([]);
          setError(requestError.message);
        }
      })
      .finally(() => { if (active) setBranchesLoading(false); });
    return () => { active = false; };
  }, [salonId, salon?.branchId,user.id]);

  useEffect(()=>{
    if(selectedBranch?.salonId===salonId && salonId){
      try { sessionStorage.setItem("owner-branch:"+user.id+":"+salonId,selectedBranch.id); }catch{}
    }
  },[salonId,user.id,selectedBranch?.id]);

  useEffect(() => {
    if (!["owner-salons", "owner-setup"].includes(page) || !salonId || !selectedBranch) {
      setBranchHoursDraft([]);
      setHoursBranch("");
      return undefined;
    }
    let active = true;
    setBranchHoursDraft([]);
    setHoursBranch("");
    setBranchHoursLoading(true);
    request(`/api/me/salons/${salonId}/branches/${selectedBranch.id}/working-hours`)
      .then((result) => { if (active && Array.isArray(result)) { setBranchHoursDraft(result);setHoursBranch(selectedBranch.id); } })
      .catch((requestError) => { if (active) setError(requestError.message); })
      .finally(() => { if (active) setBranchHoursLoading(false); });
    return () => { active = false; };
  }, [page, salonId, selectedBranch?.id]);

  useEffect(() => {
    if (ownerAppointmentServiceId&&!services.some((item)=>item.id===ownerAppointmentServiceId))
      setOwnerAppointmentServiceId("");
    if (ownerAppointmentBarberId&&!barbers.some((item)=>item.id===ownerAppointmentBarberId))
      setOwnerAppointmentBarberId("");
  },[salonId,services,barbers,ownerAppointmentServiceId,ownerAppointmentBarberId]);

  useEffect(() => {
    if (page !== "owner-appointments") return;
    setSelectedAppointmentId(notificationTarget.current?.appointmentId||"");
    notificationTarget.current=null;
    setOwnerReschedulingAppointmentId("");
    setOwnerAppointmentDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setCalendarDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setOwnerAppointmentSlot(null);
  }, [page, salonId, salon?.timezone]);

  const movingBooking = ownerReschedulingAppointmentId && data.appointments.find(a=>a.id===ownerReschedulingAppointmentId && a.salonId===salonId);
  const bookingBranch = movingBooking ? movingBooking.branchId||null : activeBranch||null;
  const bookingServices = movingBooking?.serviceIds?.length ? movingBooking.serviceIds : [ownerAppointmentServiceId];
  const bookingServiceQuery = bookingServices.join(",");
  useEffect(() => {
    if ((page !== "owner-appointments" && visitMode !== "appointment") || !salonId || !ownerAppointmentDate || !ownerAppointmentServiceId) {
      setOwnerAppointmentSlots([]);
      setOwnerAppointmentSlot(null);
      setOwnerAvailabilityError("");
      setOwnerAvailabilityLoading(false);
      return undefined;
    }
    let active=true;
    const params=new URLSearchParams({
      salonId,
      serviceIds:bookingServiceQuery,
      date:ownerAppointmentDate,
    });
    if (bookingBranch) params.set("branchId",bookingBranch);
    if (ownerAppointmentBarberId) params.set("barberId",ownerAppointmentBarberId);
    setOwnerAppointmentSlot(null);
    setOwnerAvailabilityLoading(true);
    setOwnerAvailabilityError("");
    request(`/api/availability?${params}`)
      .then((result)=>{if(active)setOwnerAppointmentSlots(result.slots||[]);})
      .catch((requestError)=>{
        if(active) {
          setOwnerAppointmentSlots([]);
          setOwnerAvailabilityError(requestError.message);
        }
      })
      .finally(()=>{if(active)setOwnerAvailabilityLoading(false);});
    return ()=>{active=false;};
  },[page,visitMode,salonId,bookingBranch,bookingServiceQuery,ownerAppointmentDate,ownerAppointmentServiceId,ownerAppointmentBarberId]);

  useEffect(() => {
    if (page !== "owner-schedules" || !selectedScheduleBarberId) return undefined;
    let active = true;
    setScheduleLoading(true);
    setScheduleError("");
    request(`/api/engine/barbers/${selectedScheduleBarberId}/schedule`)
      .then((result) => {
        if (active) setScheduleRows((result || []).map((period) => ({
          weekday: Number(period.weekday),
          startsAt: period.startsAt,
          endsAt: period.endsAt,
        })));
      })
      .catch((requestError) => {
        if (active) {
          setScheduleRows([]);
          setScheduleError(requestError.message);
        }
      })
      .finally(() => { if (active) setScheduleLoading(false); });
    return () => { active = false; };
  }, [page, selectedScheduleBarberId]);

  useEffect(() => {
    if (page !== "owner-salons" || !salon) return;
    const latitude = selectedBranch?.latitude ?? (salon.branchId ? salon.branchLatitude : salon.latitude);
    const longitude = selectedBranch?.longitude ?? (salon.branchId ? salon.branchLongitude : salon.longitude);
    setSalonPin(latitude !== null && latitude !== undefined
      && longitude !== null && longitude !== undefined
      ? { latitude: Number(latitude), longitude: Number(longitude) }
      : null);
    setSalonPinAccuracy(null);
    setSalonMapAddress({
      address: selectedBranch?.address || salon.branchAddress || salon.address || "",
      locality: selectedBranch?.locality || salon.locality || "",
      city: selectedBranch?.city || salon.city || "",
      pinCode: selectedBranch?.pinCode || salon.pinCode || ""
    });
    setSalonAddressStatus("");
    salonAddressRequest.current?.abort();
  }, [page, salonId, selectedBranch?.id, selectedBranch?.latitude, selectedBranch?.longitude,
    selectedBranch?.address, selectedBranch?.locality, selectedBranch?.city, selectedBranch?.pinCode,
    salon?.latitude, salon?.longitude, salon?.branchLatitude, salon?.branchLongitude,
    salon?.branchAddress, salon?.address, salon?.locality, salon?.city, salon?.pinCode]);

  useEffect(() => {
    setError("");
    setSuccess("");
    setQueueError("");
  }, [page]);

  useEffect(() => {
    if (page !== "owner-qr" || !salonId) {

      setOwnerPublicToken("");
      setOwnerPublicBranchCode("");
      setOwnerPublicQueue(null);
      setOwnerPublicError("");
      return undefined;
    }
    setOwnerPublicToken("");
    setOwnerPublicBranchCode("");
    setOwnerPublicQueue(null);
    if(selectedBranch?.salonId!==salonId) return;
    let active = true;
    setOwnerPublicLoading(true);
    setOwnerPublicError("");
    request(`/api/me/salons/${salonId}/public-token`, {
      method: "POST",
      body: JSON.stringify({ branchId: selectedBranch.id }),
    })
      .then((result) => {
        if (active) {
          setOwnerPublicToken(result.token || "");
          setOwnerPublicBranchCode(result.branchCode || "");
        }
      })
      .catch((requestError) => { if (active) setOwnerPublicError(requestError.message); })
      .finally(() => { if (active) setOwnerPublicLoading(false); });
    return () => { active = false; };
  }, [page, salonId, selectedBranch?.id]);

  useEffect(() => {
    if (!ownerPublicToken) {
      setOwnerPublicQueue(null);
      return undefined;
    }
    let active = true;
    setOwnerPublicLoading(true);
    setOwnerPublicError("");
    let timer;
    async function refreshBoard(){
      try {
        const result=await request(`/api/public/queue/${encodeURIComponent(ownerPublicToken)}`);
        if(active){setOwnerPublicQueue(result);setOwnerPublicError("");}
      } catch(e){
        if(active){setOwnerPublicError(e.message);setOwnerPublicQueue(null);}
      } finally {
        if(active){setOwnerPublicLoading(false);timer=setTimeout(refreshBoard,15000);}
      }
    }
    refreshBoard();
    return () => { active=false;clearTimeout(timer); };
  }, [ownerPublicToken]);

  useEffect(() => {
    if (page !== "owner-team") setOwnerServiceSheetOpen(false);
    if (page !== "owner-appointments" && ownerReschedulingAppointmentId) { setVisitMode(null); setOwnerReschedulingAppointmentId(""); }
    if (page !== "owner-queue") {
      setSelectedVisitId("");
      if (visitMode === "walk_in") setVisitMode(null);
    }
  }, [page]);

  const dashboardBranch = selectedBranch?.salonId === salonId ? selectedBranch : null;
  const dashboardBranchId = dashboardBranch?.id || salon?.branchId;
  const queueBranchId = salon?.branchId || (branches.length > 1 || page==="owner-queue" ? dashboardBranchId : null);
  async function loadQueue() {
    if (!salonId || queueBusyRef.current === queueScopeRef.current) return;
    const requestScope = `${salonId}:${queueBranchId || ""}`;
    const controller=new AbortController();
    queueController.current=controller;
    queueBusyRef.current = requestScope;
    setQueueBusy(true);
    try {
      const branch = queueBranchId ? `?branchId=${encodeURIComponent(queueBranchId)}` : "";
      const result = await request(`/api/engine/salons/${salonId}/queue${branch}${page==="owner-queue"?(branch?"&":"?")+"today=1":""}`,{signal:controller.signal});
      if (!controller.signal.aborted && queueScopeRef.current === requestScope) {
        setQueueError("");setQueue(result);
        setQueueUpdated(new Date());
      }
    } catch (requestError) {
      if (!controller.signal.aborted && queueScopeRef.current === requestScope) setQueueError(requestError.message);
    } finally {
      if (!controller.signal.aborted && queueBusyRef.current === requestScope) { queueBusyRef.current = false; setQueueBusy(false); }
    }
  }

  useEffect(() => {
    if (!["owner-home", "owner-queue","owner-reports"].includes(page) || !salonId || !dashboardBranchId) {
      queueScopeRef.current = "";
      setQueue([]);
      return undefined;
    }
    setQueueUpdated(null);
    setQueueBarber("all");
    setSelectedVisitId(page==="owner-queue"?notificationTarget.current?.visitId||"":"");
    if(page==="owner-queue") notificationTarget.current=null;
    queueScopeRef.current = `${salonId}:${queueBranchId || ""}`;
    setQueue([]);
    let timer,stopped=false,delay=5000;
    async function tick(){
      clearTimeout(timer);
      if(stopped||document.hidden)return;
      if(!navigator.onLine)setQueueError("Offline · showing last update");
      else await loadQueue();
      if(!stopped){clearTimeout(timer);timer=setTimeout(tick,delay);delay=navigator.onLine?5000:Math.min(60000,delay*2)}
    }
    tick();
    document.addEventListener("visibilitychange",tick);
    window.addEventListener("online",tick);window.addEventListener("offline",tick);
    return ()=>{stopped=true;clearTimeout(timer);document.removeEventListener("visibilitychange",tick);window.removeEventListener("online",tick);window.removeEventListener("offline",tick);queueController.current?.abort();queueBusyRef.current=false;};
  }, [page, salonId, queueBranchId,dashboardBranchId]);

  useEffect(() => {
    if (page !== "owner-home" || !salon || !dashboardBranchId) {
      setOwnerSnapshot(null);
      setOwnerSnapshotError("");
      return undefined;
    }
    let active = true;
    setOwnerSnapshot(null);
    setOwnerSnapshotError("");
    const params = new URLSearchParams({ q: salon.name, limit: "100" });
    request(`/api/discovery?${params}`)
      .then((result) => {
        if (!active) return;
        const locations = (result.items || []).filter((item) => item.salonId === salonId);
        if (dashboardBranchId) {
          setOwnerSnapshot(locations.find((item) => item.branchId === dashboardBranchId) || null);
          return;
        }
        const openBranchCount = locations.filter((item) => item.isOpen === true).length;
        setOwnerSnapshot(locations.length ? {
          isOpen: openBranchCount > 0,
          availableBarberCount: locations.reduce((total, item) => total + Number(item.availableBarberCount || 0), 0),
          branchCount: locations.length,
          openBranchCount,
        } : null);
      })
      .catch((requestError) => {
        if (active) setOwnerSnapshotError(requestError.message);
      });
    return () => { active = false; };
  }, [page, salonId, salon?.name, dashboardBranchId]);

  useEffect(() => {
    if (page !== "owner-schedules") { setTeamPage("list"); setTimeAway(""); }
    if (!["owner-home","owner-schedules"].includes(page) || !salonId) {
      setTeamAvailability({});
      return undefined;
    }
    let active = true;
    setTeamAvailability({});
    const refreshTeam = () => {
      if(document.hidden || !navigator.onLine)return;
      Promise.all(barbers.map(async (barber) => {
        try {
          const details = page==="owner-schedules" && teamPage==="schedule" && barber.id===selectedScheduleBarberId;
          const result = await request(`/api/engine/barbers/${encodeURIComponent(barber.id)}/availability-now`+(details?"?periods=1":""));
          if (active && details) setPeriods(result.periods || []);
          return [barber.id, result.status];
        } catch {
          return [barber.id, "unknown"];
        }
      })).then((entries) => {
        if (active) setTeamAvailability(Object.fromEntries(entries));
      });
    };
    refreshTeam();
    const timer = window.setInterval(refreshTeam, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [page, salonId, salon?.branchId, teamPage,selectedScheduleBarberId,success,barbers.map((barber) => barber.id).join(",")]);

  useEffect(() => {
    setPolicy(null);
    if (!["owner-policy","owner-queue","owner-appointments"].includes(page) || !salonId || salon?.branchId || user.role !== "owner") return undefined;
    let active = true;
    setPolicyError("");
    request(`/api/engine/salons/${salonId}/policy`)
      .then((result) => { if (active) setPolicy(result); })
      .catch((requestError) => { if (active) setPolicyError(requestError.message); });
    return () => { active = false; };
  }, [page, salonId, salon?.branchId]);

  async function runAction(action, successMessage) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await action();
      setSuccess(successMessage || (typeof result === "string" ? result : ""));
      await refresh();
      if (["owner-home", "owner-queue","owner-reports"].includes(page)) await loadQueue();
      return true;
    } catch (actionError) {
      setError(actionError.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveSalonPin() {
    if (!salon || !salonPin) return;
    await runAction(async () => {
      await request(`/api/me/salons/${salon.id}/location`, {
        method: "PATCH",
        body: JSON.stringify({
          branchId: selectedBranch?.id || salon.branchId || null,
          latitude: salonPin.latitude,
          longitude: salonPin.longitude,
          ...salonMapAddress
        })
      });
      if (selectedBranch) {
        setBranches((current) => current.map((branch) => branch.id === selectedBranch.id
          ? { ...branch, latitude: salonPin.latitude, longitude: salonPin.longitude, ...salonMapAddress }
          : branch));
      }
    }, "Salon map pin saved.");
  }

  async function lookUpSalonAddress(point) {
    salonAddressRequest.current?.abort();
    if (!geoapifyKey) {
      setSalonAddressStatus("Address lookup is not configured. Enter or correct the address manually.");
      return;
    }
    const controller = new AbortController();
    salonAddressRequest.current = controller;
    setSalonAddressStatus("Detecting address…");
    try {
      const place = await reverseGeocode(point, geoapifyKey, controller.signal);
      if (controller.signal.aborted) return;
      setSalonMapAddress((current) => ({
        address: place.address || current.address,
        locality: place.locality || current.locality,
        city: place.city || current.city,
        pinCode: place.pinCode || current.pinCode
      }));
      setSalonAddressStatus("Address detected. Review and correct it before saving.");
    } catch {
      if (!controller.signal.aborted) {
        setSalonAddressStatus("Address lookup is unavailable. Enter or correct the address manually.");
      }
    }

  }

  async function searchSalonAddress() {
    const query = salonAddressSearch.trim();
    if (!query) return;
    if (!geoapifyKey) {
      setSalonAddressStatus("Address search is not configured. Enter the address or adjust the map pin.");
      return;
    }
    setBusy(true);
    setSalonAddressStatus("Searching address…");
    try {
      const place = await forwardGeocode(query, geoapifyKey);
      if (!place) throw new Error("Address search unavailable.");
      setSalonPin({ latitude: place.latitude, longitude: place.longitude });
      setSalonPinAccuracy(null);
      setSalonMapAddress({
        address: place.address || place.formatted || query,
        locality: place.locality || "",
        city: place.city || "",
        pinCode: place.pinCode || "",
      });
      setSalonAddressStatus("Address found. Adjust the pin and confirm the location.");
    } catch (searchError) {
      setSalonAddressStatus(searchError instanceof Error
        ? `${searchError.message} Enter the address manually or adjust the pin.`
        : "Address search unavailable. Enter the address manually or adjust the pin.");
    } finally {
      setBusy(false);
    }
  }

  async function useCurrentSalonLocation() {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const location = await readDeviceLocation(navigator.geolocation);
      const point = { latitude: location.latitude, longitude: location.longitude };
      setSalonPin(point);
      setSalonPinAccuracy(location.accuracy);
      setSuccess(`Current point selected${location.accuracy !== null ? ` (accuracy about ${Math.round(location.accuracy)} m)` : ""}. Review the map pin before saving.`);
      await lookUpSalonAddress(point);
    } catch (locationError) {
      setError(locationError?.code === 1
        ? "Location permission was denied. Allow location access or select the salon pin on the map."
        : locationError?.code === 3
          ? "Location timed out. Try again or select the salon pin on the map."
          : locationError?.code === 2
            ? "Device location is unavailable. Select the salon pin on the map."
            : "Could not read the device location. Select the salon pin on the map.");
    } finally {
      setBusy(false);
    }
  }

  function startBranch(){
    salonAddressRequest.current?.abort();setSalonPin(null);setSalonMapAddress({address:"",city:"",locality:"",pinCode:""});
    setSalonAddressSearch("");setSalonAddressStatus("");setError("");editSettings("new");
  }
  async function createBranch(body){
    if(!salonPin)return setError("Confirm the branch location on the map.");
    if(await runAction(async()=>{
      const created=await request("/api/me/salons/"+salonId+"/branches",{method:"POST",body:JSON.stringify({...body,...salonMapAddress,latitude:salonPin.latitude,longitude:salonPin.longitude,timezone:salon.timezone||"Asia/Kolkata"})});
      setBranches(rows=>[...rows.filter(b=>b.id!==created.id),created]);setSelectedBranchId(created.id);
    },"Branch created.")){editSettings("");setPage("owner-branches")}
  }

  async function updateBranch(event) {
    event.preventDefault();
    if (!salon || !selectedBranch) return;
    const form = new FormData(event.currentTarget);
    await runAction(async () => {
      const updated = await request(`/api/me/salons/${salon.id}/branches/${selectedBranch.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: form.get("branchName"),
          address: form.get("branchAddress"),
          locality: form.get("branchLocality"),
          city: form.get("branchCity"),
          pinCode: form.get("branchPinCode"),
        })
      });
      setBranches((current) => current.map((branch) => branch.id === updated.id ? updated : branch));
    }, "Branch details saved.");
  }

  async function saveBranchHours(hours) {
    if (busy || !salon || !selectedBranch || hoursBranch!==selectedBranch.id) return;
    if (!window.confirm("Save these weekly hours? Existing appointments will remain booked.")) return;
    await runAction(async () => {
      const saved = await request(`/api/me/salons/${salon.id}/branches/${selectedBranch.id}/working-hours`, {
        method: "PUT", body: JSON.stringify({ hours })
      });
      setBranchHoursDraft(saved);
    }, "Business hours saved.");
  }

  async function createCategory(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    await runAction(async () => {
      await request("/api/service-categories", {
        method: "POST",
        body: JSON.stringify({ name: form.get("name") }),
      });
      formElement.reset();
    }, "Service category added.");
  }

  async function updateCategory(category, event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await runAction(async () => {
      await request(`/api/service-categories/${category.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: form.get("name") }),
      });
    }, "Service category updated.");
  }

  async function createBarber(body) {
    if(busy)return;
    const saved=await runAction(async()=>{
      await request("/api/barbers",{method:"POST",body:JSON.stringify({...body,salonId})});
      setSelectedBranchId(body.branchId);
    }, "Barber added to the team. Login access requires authorized account linking.");
    if (saved) {setTeamPage("list");setTeamFilter("All");}
  }

  function clearWalkIn() {
    setOwnerIntakeCustomer("");
    setOwnerIntakeBarberId("");
    setWalkInServices([]);
    setWalkInMobile("");
  }

  useEffect(() => {
    clearWalkIn();
  }, [salonId, visitMode, user.id]);

  useEffect(() => {
    walkInContacts.current.clear();
  }, [user.id, salonId]);

  async function createManualVisit(event, selected, preference) {
    event.preventDefault();
    if (busy || manualPending.current || !selected.length || selected.length !== walkInServices.length) return;
    const phone = walkInMobile.replace(/[\s()-]/g, "").replace(/^(?:\+?91)?([6-9]\d{9})$/, "$1");
    if (walkInMobile.trim() && !/^[6-9]\d{9}$/.test(phone)) {
      setError("Enter a valid Indian mobile number or leave it blank.");
      return;
    }
    manualPending.current = true;
    try {
      await runAction(async () => {
        const visit = await request("/api/engine/visits", {
          method: "POST",
          body: JSON.stringify({
            salonId, branchId: dashboardBranchId || null,
            customer: ownerIntakeCustomer.trim() || "Guest",
            channel: "walk_in", status: "checked_in", physicalCheckedIn: true,
            serviceIds: selected.map(item => item.id), preferredBarberId: preference || null
          })
        });
        if (!visit?.id) throw new Error("Check the queue before trying again. No token was returned.");
        setTicket({visit,services:selected});clearWalkIn();
        if (phone) walkInContacts.current.set(visit.id, phone);
        setOwnerQueueTab("waiting");
        setOwnerQueueSearch("");
        setOwnerQueueSource("all");
        setQueueBarber("all");
        setOwnerQueueFilterOpen(false);
        setVisitMode(null);
        return true;
      }, "");
    } finally {
      manualPending.current = false;
    }
  }

  async function markUnavailable(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const start = form.get("start");
    const end = form.get("end");
    await runAction(async () => {
      await request(`/api/engine/barbers/${form.get("barberId")}/unavailability`, {
        method: "POST",
        body: JSON.stringify({
          start: localDateTimeToIso(start, salon?.timezone || "Asia/Kolkata"),
          end: localDateTimeToIso(end, salon?.timezone || "Asia/Kolkata"),
          reason: form.get("reason")
        })
      });
      formElement.reset();
    }, "Barber unavailability recorded.");
  }

  async function saveBarberSchedule(event) {
    event.preventDefault();
    await runAction(async()=>{
      const saved=await request(`/api/engine/barbers/${selectedScheduleBarberId}/schedule`,{
        method:"PUT",
        body:JSON.stringify({schedules:scheduleRows.map((period)=>({
          weekday:Number(period.weekday),startsAt:period.startsAt,endsAt:period.endsAt,
        }))}),
      });
      setScheduleRows((saved||[]).map((period)=>({
        weekday:Number(period.weekday),startsAt:period.startsAt,endsAt:period.endsAt,
      })));
    },"Barber schedule saved. Future appointments were checked for conflicts.");
  }

  async function savePolicy(event) {
    event.preventDefault();
    if (!policy) return;
    const form = new FormData(event.currentTarget);
    const nextPolicy = {
      type: form.get("type"),
      appointmentProtectedMinutes: Number(form.get("appointmentProtectedMinutes")),
      graceMinutes: Number(form.get("graceMinutes")),
      lateMinutes: Number(form.get("lateMinutes")),
      appointmentPriorityMinutes: Number(form.get("appointmentPriorityMinutes"))
    };
    await runAction(async () => {
      await request(`/api/engine/salons/${salonId}/policy`, {
        method: "PUT",
        body: JSON.stringify(nextPolicy)
      });
      setPolicy(nextPolicy);
    }, "Scheduling policy saved.");
  }

  async function updateVisit(visit, status) {
    let completed = false;
    await runAction(async () => {
      const saved = await request(`/api/engine/visits/${visit.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
      if (status === "completed") {
        if (saved?.id !== visit.id || saved.status !== "completed") throw new Error("Completion could not be confirmed. Check the queue.");
        completed = true;
      }
    }, `Visit marked ${status.replaceAll("_", " ")}.`);
    if (completed && user.role === "owner") {
      chooseReceipt("");setPaymentVisitId(visit.id);
      setOwnerReportTab("transactions");
      setPage("owner-reports");
    }
  }

  async function recordVisitPayment(event, visit) {
    event.preventDefault();
    if(recording.current || busy || !receiptMethod) return;
    const amount = Number(new FormData(event.currentTarget).get("amount"));
    if(!window.confirm("Record "+checkoutPrice(amount)+" received by "+receiptMethod.toUpperCase()+"?")) return;
    recording.current=true;
    try {
      const saved=await runAction(async()=>{
        await request(`/api/engine/visits/${visit.id}/payment`,{
          method:"POST",body:JSON.stringify({amount,method:receiptMethod})
        });
      },"Payment recorded.");
      if(saved){setPaymentVisitId("");chooseReceipt("");await refreshOwnerBilling();}
    } finally {recording.current=false;}
  }

  async function checkInVisit(visit) {
    await runAction(async () => {
      await request(`/api/engine/visits/${visit.id}/check-in`, { method: "POST" });
    }, "Customer checked in.");
  }

  async function assignBarber(visit, barberId) {
    if (!barberId || busy) return;
    await runAction(async () => {
      await request(`/api/engine/visits/${visit.id}/assign`, {
        method: "POST",
        body: JSON.stringify({ barberId })
      });
    }, "Barber assignment updated.");
  }

  async function extendVisit(visit, minutes) {
    await runAction(async () => {
      await request(`/api/engine/visits/${visit.id}/extend`, {
        method: "POST",
        body: JSON.stringify({ minutes: Number(minutes) })
      });
    }, "Service duration extension recorded.");
  }

  async function addService(visit, extraServiceId) {
    if (!extraServiceId) return;
    await runAction(async () => {
      await request(`/api/engine/visits/${visit.id}/services`, {
        method: "POST",
        body: JSON.stringify({ serviceIds: [extraServiceId] })
      });
    }, "Additional service added to the visit.");
  }

  async function updateAppointment(appointment, status) {
    await runAction(async () => {
      await request(`/api/appointments/${appointment.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
    }, `Appointment marked ${status.replaceAll("_", " ")}.`);
  }

  async function checkInAppointment(appointment) {
    const checkedIn = await runAction(async () => {
      let visit = (await request("/api/visits")).find((item) =>
        readField(item, "appointmentId", "appointment_id") === appointment.id);
      if (!visit) {
        visit = await request("/api/engine/visits", {
          method: "POST",
          body: JSON.stringify({
            salonId: appointment.salonId || appointment.salon_id,
            branchId: appointment.branchId || appointment.branch_id || null,
            customer: appointment.customer || appointment.customerName || "Guest",
            channel: "appointment",
            status: "checked_in",
            physicalCheckedIn: true,
            appointmentId: appointment.id,
            barberId: appointment.barberId || appointment.barber_id || null,
            preferredBarberId: appointment.barberId || appointment.barber_id || null,
            appointmentAt: readField(appointment, "startAt", "startsAt", "appointmentAt"),
            serviceIds: appointment.serviceIds || (appointment.serviceId ? [appointment.serviceId] : []),
          }),
        });
      }
      if (!visit.physicalCheckedIn) {
        await request(`/api/engine/visits/${visit.id}/check-in`, { method: "POST" });
      }
      setSelectedAppointmentId("");
    }, "Customer checked in.");
    if (checkedIn) setPage("owner-queue");
  }

  async function createOwnerAppointment(event) {
    event.preventDefault();
    if (!ownerAppointmentSlot || busy) return;
    if (ownerReschedulingAppointmentId && !window.confirm("Move this booking to the selected time?")) return;
    await runAction(async()=>{
      const body = {
        salonId, branchId: bookingBranch,
        customer: ownerAppointmentCustomer.trim(),
        serviceIds:bookingServices,
        barberId:ownerAppointmentBarberId||ownerAppointmentSlot.barberId,
        startAt:ownerAppointmentSlot.startAt,
      };
      await request(ownerReschedulingAppointmentId
        ? `/api/appointments/${encodeURIComponent(ownerReschedulingAppointmentId)}/reschedule`
        : "/api/engine/appointments", {
          method: ownerReschedulingAppointmentId ? "PATCH" : "POST",
          body: JSON.stringify(body),
        });
      setVisitMode(null);
      setOwnerReschedulingAppointmentId("");
      setSelectedAppointmentId("");
      setCalendarDate(ownerAppointmentDate);
      setAppointmentView("today");
      setOwnerAppointmentCustomer("");
      setOwnerAppointmentSlot(null);
    },ownerReschedulingAppointmentId
      ? "Appointment rescheduled."
      : "Guest appointment created in the unified visit lifecycle.");
  }

  const scopedRecord=item=>item.salonId===salonId && (item.branchId===activeBranch || (!item.branchId&&!salon?.branchId&&branches.length===1));
  const scopedAppointments = data.appointments.filter(scopedRecord);
  const scopedVisits = data.visits.filter(scopedRecord);
  const exceptions=scopedVisits.filter(v=>activeVisitStatuses.has(v.status) && (v.metadata?.lifecycle?.needsReview ||
    (v.metadata?.lifecycle?.deferredAt && !v.physicalCheckedIn)));
  const exceptionLinks=exceptions.map(v=><button className="button button-secondary" key={v.id}
    onClick={()=>{notificationTarget.current={appointmentId:v.appointmentId};setPage("owner-appointments")}}>
    {v.customerName||v.customer} · {arrivalLabel(v,v.status)}</button>);
  const liveQueueIds = new Set(queue.map((visit) => visit.id));
  const inServiceVisits = scopedVisits
    .filter(item => !queueBranchId || item.branchId === queueBranchId)
    .filter((visit) => ["serving", "paused"].includes(visit.status) && !liveQueueIds.has(visit.id))
    .sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt));
  const operationalVisits = page==="owner-queue"?queue:[...inServiceVisits, ...queue];
  const ownerBranchQrUrl = ownerPublicBranchCode
    ? `${window.location.origin}/#/qr?code=${encodeURIComponent(ownerPublicBranchCode)}`
    : "";
  const scopedReviews = (data.reviews || []).filter((review) => review.salonId === salonId);
  const customerRows = [...scopedVisits, ...scopedAppointments]
    .reduce((rows, record) => {
      const customer = record.customer || record.customerName || "Guest customer";
      const customerId = record.customerId || record.customer_id || customer;
      const current = rows.get(customerId) || {
        customerId,
        customer,
        visits: [],
        appointments: [],
        lastAt: null,
      };
      if (record.appointmentAt || record.startAt || record.startsAt) current.appointments.push(record);
      else current.visits.push(record);
      const timestamp = readField(record, "appointmentAt", "startAt", "startsAt", "completedAt", "createdAt", "created_at");
      if (timestamp && (!current.lastAt || new Date(timestamp) > new Date(current.lastAt))) current.lastAt = timestamp;
      rows.set(customerId, current);
      return rows;
    }, new Map());
  const customerRecords = [...customerRows.values()]
    .filter((record) => record.customer.toLowerCase().includes(customerQuery.trim().toLowerCase()))
    .sort((left, right) => new Date(right.lastAt || 0) - new Date(left.lastAt || 0));
  const selectedVisit = operationalVisits.find((visit) => visit.id === selectedVisitId) || null;
  const dashboardTimezone = "Asia/Kolkata";
  const dashboardBarbers = barbers.filter(item => !dashboardBranchId || !item.branchId || item.branchId === dashboardBranchId);
  const inDashboardBranch = item => !dashboardBranchId || readField(item,"branchId","branch_id") === dashboardBranchId
    || (branches.length === 1 && !salon?.branchId && !readField(item,"branchId","branch_id"));
  const dashboardToday = dateAtTimezone(dashboardTimezone);
  const dashboardYesterday = dateOffset(dashboardToday, -1);
  const dashboardPayments = (data.payments || []).filter((payment) =>
    readField(payment, "salonId", "salon_id") === salonId
    && payment.status === "paid"
    && inDashboardBranch(payment));
  const paymentDay = (payment) => {
    const createdAt = readField(payment, "createdAt", "created_at");
    return createdAt && !Number.isNaN(new Date(createdAt).getTime())
      ? dateAtTimezone(dashboardTimezone, new Date(createdAt))
      : "";
  };
  const paymentAmount = (payment) => {
    const amount = Number(payment.amount ?? payment.amountInr ?? payment.amount_inr ?? 0);
    return Number.isFinite(amount) ? amount : 0;
  };
  const revenueToday = dashboardPayments
    .filter((payment) => paymentDay(payment) === dashboardToday)
    .reduce((total, payment) => total + paymentAmount(payment), 0);
  const revenueYesterday = dashboardPayments
    .filter((payment) => paymentDay(payment) === dashboardYesterday)
    .reduce((total, payment) => total + paymentAmount(payment), 0);
  const visitsToday = scopedVisits.filter(inDashboardBranch).filter((visit) => {
    const createdAt = readField(visit, "createdAt", "created_at");
    return createdAt && !Number.isNaN(new Date(createdAt).getTime())
      && dateAtTimezone(dashboardTimezone, new Date(createdAt)) === dashboardToday;
  }).length;
  const dashboardQueue = queue.filter((visit) => readField(visit, "physicalCheckedIn", "physical_checked_in") !== false
    && ["checked_in", "waiting", "assigned", "serving", "paused"].includes(visit.status));
  const checkedInQueue = dashboardQueue.filter((visit) =>
    ["checked_in", "waiting", "assigned"].includes(visit.status));
  const availableBarberCount = dashboardBarbers.every(item => ["free","busy","break"].includes(teamAvailability[item.id]))
    ? dashboardBarbers.filter(item => teamAvailability[item.id] === "free").length : null;
  const revenueChange = revenueYesterday > 0
    ? Math.round(((revenueToday - revenueYesterday) / revenueYesterday) * 100)
    : null;
  const dashboardAlerts = (data.notifications || []).filter(item =>
    (!readField(item,"salonId","salon_id") || readField(item,"salonId","salon_id") === salonId)
    && (!(item.branchId||item.branch_id||item.payload?.branchId) || (item.branchId||item.branch_id||item.payload?.branchId)===dashboardBranchId));
  const unreadNotifications = dashboardAlerts.filter(item => !readField(item, "readAt", "read_at"));
  const greetingHour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: dashboardTimezone,
    hour: "2-digit",
    hourCycle: "h23"
  }).format(new Date()));
  const revenueTrend = Array.from({ length: 1 + Math.floor(greetingHour / 4) }, (_unused, index) => {
    const bucketEndHour = (index + 1) * 4;
    return dashboardPayments
      .filter((payment) => {
        const createdAt = readField(payment, "createdAt", "created_at");
        if (!createdAt || paymentDay(payment) !== dashboardToday) return false;
        const hour = Number(new Intl.DateTimeFormat("en-US", {
          timeZone: dashboardTimezone,
          hour: "2-digit",
          hourCycle: "h23",
        }).format(new Date(createdAt)));
        return hour < bucketEndHour;
      })
      .reduce((total, payment) => total + paymentAmount(payment), 0);
  });
  const revenueTrendMax = Math.max(revenueToday, ...revenueTrend, 1);
  const revenueTrendPoints = revenueTrend.map((amount, index) => {
    const x = 8 + index * 22;
    const y = 72 - (amount / revenueTrendMax) * 60;
    return `${x},${y}`;
  }).join(" ");
  const greeting = greetingHour < 12 ? "Good morning" : greetingHour < 17 ? "Good afternoon" : "Good evening";
  const greetingName = (user?.displayName || user?.name || "").trim().split(/\s+/)[0];

  useLayoutEffect(()=>{
    ownerContext.current=salon?{...salon,isOpen:ownerSnapshot?.isOpen}:null;
    return ()=>{ownerContext.current=null;};
  },[salon,ownerSnapshot,ownerContext]);
  useEffect(()=>{
    if(!quickAction||quickAction.page!==page||user.role!=="owner")return;
    clearQuickAction(null);
    setError("");setSuccess("");setSelectedVisitId("");setSelectedAppointmentId("");
    setVisitMode(null);setOwnerReschedulingAppointmentId("");
    switch(quickAction.id){
      case "service":
        setOwnerCategorySheetOpen(false);setEditingServiceId("");setServiceToast("");setOwnerServiceSheetOpen(true);break;
      case "hours": editSettings("hours");break;
      case "branch": startBranch();break;
      case "chair": editSettings("chairs");break;
      case "barber": setTeamPage("add");setTimeAway("");break;
      case "walk": setTicket(null);setVisitMode("walk_in");break;
      case "appointment":
        setOwnerAppointmentDate(dateAtTimezone(salon?.timezone||"Asia/Kolkata"));
        setOwnerAppointmentCustomer("");setOwnerAppointmentServiceId("");setOwnerAppointmentBarberId("");
        setOwnerAppointmentSlot(null);setVisitMode("appointment");break;
    }
    window.scrollTo(0,0);
  },[page,quickAction,clearQuickAction,user.role,salon?.timezone]);

  if (salonId && (branchesLoading || branches.some(b=>b.salonId!==salonId)) && page!=="owner-account") return <section className="owner-page" role="status">Loading branches…</section>;
  if(page==="owner-alerts"){
    const rows=onlyUnread?unreadNotifications:dashboardAlerts;
    async function mark(items){
      if(busy)return;
      setBusy(true);setError("");
      try{
        for(const item of items) if(!item.readAt&&!item.read_at) await request("/api/notifications/"+encodeURIComponent(item.id)+"/read",{method:"PATCH"});
        if(items.length)await refresh();
      }catch(e){setError(e.message);}finally{setBusy(false);}
    }
    return <section className="owner-page tail-page">
      <OwnerHeading title="Notifications" subtitle={salon?.name} back={()=>setPage("owner-home")} action={<button className="op-link" disabled={busy||!unreadNotifications.length} onClick={()=>mark(unreadNotifications)}>Mark all read</button>}/>
      <div className="op-tabs"><button aria-pressed={!onlyUnread} onClick={()=>setOnlyUnread(false)}>All</button><button aria-pressed={onlyUnread} onClick={()=>setOnlyUnread(true)}>Unread {unreadNotifications.length}</button></div>
      <Feedback error={error}/>
      {!rows.length&&<div className="op-row">You’re all caught up.</div>}
      {rows.map(n=>{
        const payload=n.payload||{};
        const appointmentId=payload.appointmentId||payload.appointment_id;
        const visitId=payload.visitId||payload.visit_id;
        return <button key={n.id} disabled={busy} className="op-row" onClick={async()=>{
          await mark([n]);
          if(scopedAppointments.some(a=>a.id===appointmentId)){notificationTarget.current={appointmentId};setPage("owner-appointments");}
          else if(scopedVisits.some(v=>v.id===visitId)){notificationTarget.current={visitId};setPage("owner-queue");}
          else if(n.type==="support_case_update")setPage("owner-help");
          else if(n.type==="salon_created")setPage("owner-setup");
        }}><span>{payload.title||n.type?.replaceAll("_"," ")}<small>{payload.message}</small><small>{formatDate(n.createdAt||n.created_at)}</small></span>{!n.readAt&&!n.read_at&&<b>New</b>}</button>;
      })}
    </section>;
  }
  if(page==="owner-branches"&&settingsEditor!=="new")return <BranchList branches={branches} data={data} back={()=>setPage("owner-home")}
    add={salon?.membershipRole==="owner"&&!salon.branchId?startBranch:null} choose={(b,manage)=>{
      setSelectedBranchId(b.id);setQueue([]);setOwnerSnapshot(null);setSelectedVisitId("");setSelectedAppointmentId("");
      setScheduleBarberId("");setOwnerAppointmentSlot(null);setVisitMode(null);setPage(manage?"owner-salons":"owner-home");void refresh();
    }}/>;
  if(page==="owner-help")return <OwnerHelp key={salonId} salon={salon} back={()=>setPage("owner-more")}/>;
  if (page === "owner-account") {
    return <AccountWorkspace user={user} data={data} refresh={refresh} setPage={setPage} onSignOut={signOut}
      hasOwnerAccess onSwitchWorkspace={onSwitchWorkspace} />;
  }

  if (page === "owner-offers") {
    const offers = (data.offers || []).filter((offer) =>
      offer.salonId === salonId && branchResource(offer));
    const offerServiceChoices = (data.services || []).filter((service) =>
      service.salonId === salonId && branchResource(service)
      && (service.active !== false || offerDraft?.serviceIds?.includes(service.id)));
    const selectedOfferServices = offerServiceChoices.filter((service) =>
      offerDraft?.serviceIds?.includes(service.id));
    const regularPrice = selectedOfferServices.reduce((sum, service) =>
      sum + Number(service.priceInr ?? service.price ?? 0), 0);
    async function saveOffer(event) {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const payload = {
        salonId,
        branchId: activeBranch || null,
        name: String(form.get("name") || "").trim(),
        category: String(form.get("category") || "").trim(),
        serviceIds: offerDraft?.serviceIds || [],
        offerPriceInr: Number(form.get("offerPriceInr")),
        validFrom: String(form.get("validFrom") || "") || null,
        validUntil: String(form.get("validUntil") || "") || null,
        active: offerDraft?.active ?? true,
      };
      setBusy(true);
      setError("");
      setSuccess("");
      try {
        await request(offerDraft?.id ? `/api/offers/${offerDraft.id}` : "/api/offers", {
          method: offerDraft?.id ? "PATCH" : "POST",
          body: JSON.stringify(payload),
        });
        setOfferDraft(null);
        setSuccess(offerDraft?.id ? "Combo offer updated." : "Combo offer created.");
        await refresh();
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setBusy(false);
      }
    }
    async function updateOffer(offer, updates) {
      setBusy(true);
      setError("");
      setSuccess("");
      try {
        await request(`/api/offers/${offer.id}`, {
          method: "PATCH",
          body: JSON.stringify({ ...offer, ...updates }),
        });
        setSuccess(updates.active === false ? "Offer paused." : "Offer activated.");
        await refresh();
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setBusy(false);
      }
    }
    return <section className="owner-page tail-page owner-offers-page">
      <OwnerHeading title="Combo offers" subtitle={salon?.name} back={() => setPage("owner-more")} />
      <Feedback error={error} success={success} />
      <p className="owner-offers-intro">Bundle two or more services at a lower price. Customers can find active offers in Explore and book the full combo.</p>
      <div className="owner-offers-list">
        {offers.map((offer) => {
          const names = offer.serviceIds.map((id) => data.services.find((item) => item.id === id)?.name).filter(Boolean);
          const total = offer.serviceIds.reduce((sum, id) => {
            const service = data.services.find((item) => item.id === id);
            return sum + Number(service?.priceInr ?? service?.price ?? 0);
          }, 0);
          return <article className="owner-offer-card" key={offer.id}>
            <div className="owner-offer-card-heading">
              <span><strong>{offer.name}</strong><small>{offer.category} · {names.join(" + ")}</small></span>
              <span className={offer.active ? "owner-offer-status is-active" : "owner-offer-status"}>
                {offer.active ? "Active" : "Paused"}
              </span>
            </div>
            <p><strong>{formatCurrency(offer.offerPriceInr)}</strong>
              {total > 0 && <><del>{formatCurrency(total)}</del><small>Save {formatCurrency(Math.max(0, total - Number(offer.offerPriceInr)))}</small></>}
            </p>
            {(offer.validFrom || offer.validUntil) && <small className="owner-offer-validity">
              Valid {offer.validFrom ? `from ${offer.validFrom}` : "now"}{offer.validUntil ? ` through ${offer.validUntil}` : ""}
            </small>}
            <div className="owner-offer-actions">
              <button type="button" className="op-link" disabled={busy} onClick={() => setOfferDraft({
                id: offer.id, name: offer.name, category: offer.category, serviceIds: [...offer.serviceIds],
                offerPriceInr: offer.offerPriceInr, validFrom: offer.validFrom || "",
                validUntil: offer.validUntil || "", active: offer.active,
              })}>Edit</button>
              <button type="button" className="op-link" disabled={busy}
                onClick={() => void updateOffer(offer, { active: !offer.active })}>
                {offer.active ? "Pause offer" : "Activate"}
              </button>
            </div>
          </article>;
        })}
        {!offers.length && <p className="inline-note">No combo offers yet. Create one to feature a discounted service bundle.</p>}
      </div>
      <form className="owner-offer-form" onSubmit={(event) => void saveOffer(event)}>
        <h2>{offerDraft?.id ? "Edit offer" : "Create an offer"}</h2>
        <Field label="Offer name" name="name" maxLength={100} required value={offerDraft?.name || ""}
          onChange={(event) => setOfferDraft((current) => ({ ...(current || {}), name: event.target.value, serviceIds: current?.serviceIds || [], active: current?.active ?? true }))} />
        <Field label="Category" name="category" maxLength={60} required list="offer-category-suggestions"
          value={offerDraft?.category || ""}
          onChange={(event) => setOfferDraft((current) => ({ ...(current || {}), category: event.target.value, serviceIds: current?.serviceIds || [], active: current?.active ?? true }))} />
        <datalist id="offer-category-suggestions">
          {[...new Set(services.map((service) => categories.find((category) => category.id === service.categoryId)?.name).filter(Boolean))]
            .map((category) => <option key={category} value={category} />)}
          <option value="Combo deals" />
        </datalist>
        <fieldset className="owner-offer-service-picker">
          <legend>Services (choose at least 2)</legend>
          {offerServiceChoices.map((service) => {
            const selected = offerDraft?.serviceIds?.includes(service.id) || false;
            return <button type="button" key={service.id} className={selected ? "selected" : ""}
              aria-pressed={selected} onClick={() => setOfferDraft((current) => {
                const serviceIds = current?.serviceIds || [];
                return {
                  ...(current || {}),
                  serviceIds: selected ? serviceIds.filter((id) => id !== service.id) : [...serviceIds, service.id],
                  active: current?.active ?? true,
                };
              })}>
              <span>{service.name}{service.active === false ? " (inactive)" : ""}</span><small>{formatCurrency(service.priceInr ?? service.price)}</small>
            </button>;
          })}
          {services.length < 2 && <small>Add at least two active services to create a combo.</small>}
        </fieldset>
        <p className="owner-offer-regular-total">Regular total: {selectedOfferServices.length >= 2 ? formatCurrency(regularPrice) : "Choose services"}</p>
        <Field label="Combo price (₹)" name="offerPriceInr" type="number" min="0.01"
          max={regularPrice > 0 ? (regularPrice - 0.01).toFixed(2) : undefined}
          step="0.01" required value={offerDraft?.offerPriceInr ?? ""}
          onChange={(event) => setOfferDraft((current) => ({ ...(current || {}), offerPriceInr: event.target.value, serviceIds: current?.serviceIds || [], active: current?.active ?? true }))} />
        <div className="owner-offer-date-fields">
          <Field label="Starts (optional)" name="validFrom" type="date" value={offerDraft?.validFrom || ""}
            onChange={(event) => setOfferDraft((current) => ({ ...(current || {}), validFrom: event.target.value, serviceIds: current?.serviceIds || [], active: current?.active ?? true }))} />
          <Field label="Ends (optional)" name="validUntil" type="date" min={offerDraft?.validFrom || undefined} value={offerDraft?.validUntil || ""}
            onChange={(event) => setOfferDraft((current) => ({ ...(current || {}), validUntil: event.target.value, serviceIds: current?.serviceIds || [], active: current?.active ?? true }))} />
        </div>
        <div className="owner-offer-actions">
          <button type="submit" className="op-primary" disabled={busy || (offerDraft?.serviceIds?.length || 0) < 2}>
            {busy ? "Saving…" : offerDraft?.id ? "Save changes" : "Create offer"}
          </button>
          {offerDraft && <button type="button" className="op-link" disabled={busy} onClick={() => setOfferDraft(null)}>Cancel edit</button>}
        </div>
      </form>
    </section>;
  }

  if (page === "owner-more") {
    const items=[
      ["owner-team","Services","Price and duration","✂"],["owner-schedules","Team","Staff and schedules","♙"],
      ...(salon?.membershipRole==="owner"?[["owner-offers","Combo offers","Service bundles and discounts","%"]]:[]),
      ["owner-salons","Business settings","Hours, capacity, branches","⌂"],
      ...(salon?.membershipRole==="owner"?[["owner-photos","Salon photos","Cover and gallery","+"]]:[]),
      ["owner-qr","QR & queue display","Share branch QR","⊞"],["owner-reports","Finance","Collections and reports","▤"],
      ["subscription","Subscription","Plan and billing","✓"],["owner-customers","Customers & feedback","Visits and reviews","☆"]];
    return <section className="owner-page tail-page tail-menu">
      <OwnerHeading title="More" subtitle={salon?.name}/>
      <button className="op-row" aria-pressed="true" onClick={()=>setPage("owner-account")}><i>{greetingName?.[0]||"◎"}</i><span>{greetingName||"Profile"}<small>Salon owner · Account</small></span>›</button>
      {items.map(([route,title,desc,icon])=><button key={route} className="op-row more-navigation-card" onClick={()=>{
        if(route==="subscription"){setOwnerReportTab("subscription");setPage("owner-reports");}else setPage(route);
      }}><i aria-hidden="true">{icon}</i><span>{title}<small>{desc}</small></span>›</button>)}
      <div className="op-title"><button className="op-link" onClick={()=>setPage("owner-help")}>Help & support</button>
      {onSwitchWorkspace&&<button className="op-link" onClick={()=>onSwitchWorkspace("customer")}>Customer mode</button>}</div>
      <button className="op-link tail-signout" onClick={()=>{if(window.confirm("Sign out of BYS?"))signOut();}}>Sign out</button>
    </section>;
  }

  function appointmentForm() {
    return (
      <form className="stack-form owner-intake-form" onSubmit={createOwnerAppointment}>
        <Field label="Customer name" value={ownerAppointmentCustomer} onChange={(event)=>setOwnerAppointmentCustomer(event.target.value)} required />
        {movingBooking?.serviceIds?.length ? <div className="field">Booked services<ServiceName serviceIds={bookingServices} services={services}/></div> : <SelectField label="Service" value={ownerAppointmentServiceId} onChange={(event)=>setOwnerAppointmentServiceId(event.target.value)} required>
          <option value="">Choose service</option>
          {services.map((item)=><option key={item.id} value={item.id}>{item.name} · {item.durationMinutes||item.duration||30} min</option>)}
        </SelectField>}
        <SelectField label="Preferred barber" value={ownerAppointmentBarberId} onChange={(event)=>setOwnerAppointmentBarberId(event.target.value)}>
          <option value="">Any available barber</option>
          {barbers.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}
        </SelectField>
        <Field label={`Appointment date (${salon?.timezone||"Asia/Kolkata"})`} type="date" min={dateAtTimezone(salon?.timezone||"Asia/Kolkata")} value={ownerAppointmentDate} onChange={(event)=>{setOwnerAppointmentDate(event.target.value);setOwnerAppointmentSlot(null);}} required />
        <div className="availability-picker">
          <h3>Available appointment times</h3>
          {ownerAvailabilityLoading?<p className="loading-inline" role="status">Checking live barber schedules…</p>
            :ownerAvailabilityError?<Feedback error={ownerAvailabilityError} />
              :ownerAppointmentSlots.length>0?<div className="availability-slot-list">
                {ownerAppointmentSlots.map((slot)=>{
                  const selected=ownerAppointmentSlot?.startAt===slot.startAt&&ownerAppointmentSlot?.barberId===slot.barberId;
                  const time=new Intl.DateTimeFormat("en-US",{timeZone:salon?.timezone||"Asia/Kolkata",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(slot.startAt));
                  return <button type="button" className={`availability-slot ${selected?"selected":""}`} key={`${slot.barberId}:${slot.startAt}`} aria-pressed={selected} onClick={()=>setOwnerAppointmentSlot(slot)}>
                    <span>{time}</span><small>{barbers.find((barber)=>barber.id===slot.barberId)?.name||slot.barberName||"Available barber"}</small>
                  </button>;
                })}
              </div>:ownerAppointmentServiceId?<p className="inline-note">No appointment slots are available for the selected date and service.</p>
                :<p className="inline-note">Choose a service to check live availability.</p>}
        </div>
        <button type="submit" className="button owner-intake-submit" disabled={busy||!ownerAppointmentCustomer.trim()||!ownerAppointmentServiceId||!ownerAppointmentSlot}>
          {busy?"Saving…":ownerReschedulingAppointmentId?"Confirm reschedule":"Create appointment"}
        </button>
        <p className="privacy-note">The selected slot is revalidated by the server before creating the appointment and linked visit.</p>
      </form>
    );
  }

  if (page === "owner-setup") {
    if (error) return <Feedback error={error} />;
    if (dataLoading || branchesLoading || branchHoursLoading || !salon) {
      return <div className="loading-inline" role="status">Loading salon setup…</div>;
    }
    const branch = selectedBranch;
    const applies = item => branch && item.salonId === salon.id && item.active !== false
      && (!item.branchId || item.branchId === branch.id);
    const items = [
      ["Business details", "Completed", "Salon name", !!salon.name?.trim(), "owner-salons"],
      ["Shop location", "Confirmed", "Set your address", !!branch?.address?.trim()
        && [branch.latitude, branch.longitude].every(value => value != null && Number.isFinite(Number(value))), "owner-salons"],
      ["Add services", "Completed", "Prices and time", data.services.some(applies), "owner-team"],
      ["Add staff & chairs", "Completed", "Set who can serve", data.barbers.some(applies), "owner-schedules"],
      ["Set business hours", "Completed", "Open, close and holidays", !!branch && branchHoursDraft.length > 0, "owner-salons"]
    ];
    const count = items.filter(item => item[3]).length;
    const next = items.find(item => !item[3]);
    return (
      <section className="owner-checklist">
        <div><h1>Finish your salon</h1><p>{salon.name}</p></div>
        <div className="checklist-progress">
          <b>Your salon is created</b>
          <p>{count} of {items.length} setup items complete</p>
          <progress aria-label="Salon setup" value={count} max={items.length}/>
        </div>
        {items.map(([title, doneText, help, done, destination]) => (
          <button type="button" className="checklist-item" key={title} onClick={() => setPage(destination)}>
            <span className={done ? "done" : ""} aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d={done ? "M4 12l6 6L20 5" : "M4 12h16M12 4v16"}/>
              </svg>
            </span>
            <span>{title}<small>{done ? doneText : help}</small></span>
            <svg width="16" height="18" viewBox="0 0 16 18" aria-hidden="true"><path d="m5 4 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/></svg>
          </button>
        ))}
        <button type="button" className="checklist-photos" onClick={() => setPage("owner-photos")}>Photos can be added later.</button>
        <button type="button" className="checklist-next" onClick={() => setPage(next ? next[4] : "owner-home")}>
          {next ? "Continue setup" : "Go to dashboard"}
        </button>
      </section>
    );
  }

  if (page === "owner-home") {
    return (
      <section className="workspace owner-dashboard o06">
        <div className="owner-dashboard-top">
          <div className="owner-dashboard-brand" aria-label="Book Your Saloon">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="7" r="2.5"/><circle cx="6" cy="17" r="2.5"/><path d="m8.2 8.7 12 12M8.2 15.3l12-12"/></svg>
            <strong>BYS</strong>
          </div>
          <div className="o06-select">
            {salons.length > 1 && <select aria-label="Salon" value={salonId} onChange={event => setSalonId(event.target.value)}>
              {salons.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>}
            {salon && <button
              type="button"
              className="tail-switch"
              aria-label={`Switch salon or branch. Current: ${selectedBranch?.name || salon.name}`}
              onClick={() => setPage("owner-branches")}
            >
              <span>{selectedBranch?.name || salon.name}</span>
              <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="m4 6 4 4 4-4" />
              </svg>
            </button>}
          </div>
          <button type="button" className="owner-notification-button" onClick={() => setPage("owner-alerts")} aria-label={`Open salon alerts${unreadNotifications.length ? `, ${unreadNotifications.length} unread` : ""}`}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg>
            {unreadNotifications.length > 0 && <span className="owner-notification-dot" aria-hidden="true" />}
          </button>
        </div>
        {dataLoading ? <div className="loading-inline" role="status">Loading authorized salon operations…</div> : salons.length === 0
          ? <EmptyState title="No salon memberships found">Create a salon or ask its owner to grant your account access.</EmptyState>
          : <>
            <header className="owner-dashboard-heading">
              <h1><button className="o06-profile" onClick={() => setPage("owner-account")} aria-label="Open owner profile">{greetingName ? `${greeting}, ${greetingName}` : "Welcome back."}</button></h1>
              <p>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>
                <span>{selectedBranch?.locality || salon?.branchLocality || salon?.locality || selectedBranch?.city || salon?.branchCity || salon?.city || "Location not published"}</span>
                {ownerSnapshot?.isOpen === true && <span className="owner-open-badge">
                  Open{ownerSnapshot.branchCount > 1 ? ` · ${ownerSnapshot.openBranchCount}/${ownerSnapshot.branchCount} branches` : ""}
                </span>}
                {ownerSnapshot?.isOpen === false && <span className="owner-closed-badge">Closed</span>}
                {!ownerSnapshot && !ownerSnapshotError && <span className="owner-status-note">{salon?.status === "pending" ? "Setup incomplete" : "Hours unavailable"}</span>}
                {ownerSnapshotError && <span className="owner-status-note">Status unavailable</span>}
              </p>
            </header>
            <Feedback error={queueError || ownerSnapshotError || error} />
            <div className="o06-revenue">
              <div>Revenue collected today
                <strong>{formatCurrency(revenueToday)}</strong>
                <span>{visitsToday} {visitsToday === 1 ? "visit" : "visits"}</span>
                {revenueChange !== null && <small> {revenueChange > 0 ? "+" : ""}{revenueChange}% vs yesterday</small>}
              </div>
              <svg viewBox="0 0 128 78" role="img" aria-label="Recorded payments today in four-hour intervals, IST">
                <polyline points={revenueTrendPoints} fill="none" stroke="white" strokeWidth="2.5" strokeLinejoin="round"/>
                {revenueTrend.map((amount,index) => <circle key={index} cx={8+index*22} cy={72-amount/revenueTrendMax*60} r="2" fill="white"/>)}
              </svg>
              <small>Recorded payments · Not a settlement total</small>
            </div>
            <div className="o06-pair">
              <button onClick={() => setPage("owner-queue")}>Waiting<strong>{queueError || queueBusy && !queue.length ? "—" : checkedInQueue.length}</strong></button>
              <button onClick={() => setPage("owner-schedules")}>Barbers free<strong>{availableBarberCount ?? "—"} / {dashboardBarbers.length}</strong></button>
            </div>
            <div className="o06-pair actions">
              <button onClick={() => { setVisitMode("walk_in"); setPage("owner-queue"); }}>+ Add walk-in</button>
              <button onClick={() => setPage("owner-qr")}>Scan QR</button>
            </div>
            {exceptionLinks}
            <div className="o06-title"><h2>Live queue</h2><button onClick={() => setPage("owner-queue")}>View all</button></div>
            <div className="o06-list">
              {dashboardQueue.length === 0 && <p>{queueError ? "Queue unavailable" : queueBusy ? "Loading queue…" : "Queue is clear"}</p>}
              {dashboardQueue.slice(0,2).map(visit => (
                <button key={visit.id} onClick={() => setPage("owner-queue")}>
                  <span>{visit.publicReference || visit.reference || visit.tokenNumber || visit.position} {visit.customer || visit.customerName || "Customer"}
                    <small>{visit.appointmentAt ? "Appointment" : <ServiceName serviceIds={visit.serviceIds} services={services}/>}
                      {visit.appointmentAt ? " · " + formatAppointmentSummary(visit.appointmentAt, dashboardTimezone)
                        : visit.estimatedWaitMinutes != null ? " · " + visit.estimatedWaitMinutes + " min" : ""}
                    </small>
                  </span>
                  <StatusPill status={visit.status}/>
                </button>
              ))}
            </div>
            <div className="o06-title"><h2>Team today</h2><button onClick={() => setPage("owner-schedules")}>View team</button></div>
            <div className="o06-team">
              {!dashboardBarbers.length && "No active barbers yet."}
              {dashboardBarbers.slice(0,5).map(item => <button key={item.id} onClick={() => setPage("owner-schedules")}>
                {item.name}: {({free:"Free",busy:"Busy",break:"Break"})[teamAvailability[item.id]] || "Unavailable"}
              </button>)}
            </div>
            {salon?.membershipRole === "owner" && salon.status === "pending" &&
              <button className="o06-setup" onClick={() => setPage("owner-setup")}>Finish your salon</button>}
          </>}
      </section>
    );
  }

  if (page === "owner-photos") {
    const done = () => setPage("owner-salons");
    return <Setup title="Salon photos" back={done}>
      <p>Show customers what your salon looks like.</p>
      {activeBranch&&salon?.membershipRole==="owner"&&!salon.branchId&&<select aria-label="Photo collection" value={sharedPhotos?"shared":"branch"} onChange={e=>setSharedPhotos(e.target.value==="shared")}><option value="branch">{selectedBranch?.name}</option><option value="shared">Shared salon photos</option></select>}
      {salon?.membershipRole === "owner" ? <PhotoManager key={sharedPhotos?"shared":activeBranch} branchId={sharedPhotos&&!salon.branchId?null:activeBranch} salonId={salonId} done={done}/> : <p>Salon owner access required.</p>}
    </Setup>;
  }
  if (page === "owner-salons" || page==="owner-branches") {
    const locationRecord = salon ? [{
      id: selectedBranch?.id || salon.id,
      salonId: salon.id,
      branchId: selectedBranch?.id || salon.branchId || null,
      name: selectedBranch?.name || salon.name,
      branchName: selectedBranch?.name || salon.branchName || salon.name,
      latitude: selectedBranch?.latitude ?? (salon.branchId ? salon.branchLatitude : salon.latitude),
      longitude: selectedBranch?.longitude ?? (salon.branchId ? salon.branchLongitude : salon.longitude)
    }] : [];
    const canManageBranches = salon?.membershipRole === "owner";
    const canCreateBranch = canManageBranches && !salon.branchId;
    if(settingsEditor==="chairs"&&canManageBranches&&selectedBranch)return <BranchForm chairs={selectedBranch} busy={busy} error={error} back={()=>editSettings("")} save={async body=>{
      if(await runAction(async()=>{
        const updated=await request("/api/me/salons/"+salonId+"/branches/"+activeBranch+"/chairs",{method:"PUT",body:JSON.stringify(body)});
        setBranches(rows=>rows.map(b=>b.id===updated.id?updated:b));
      },"Chair capacity saved."))editSettings("");
    }}/>;
    if(settingsEditor==="new"&&canCreateBranch)return <BranchForm branches={branches} current={activeBranch} save={createBranch} busy={busy} error={error} back={()=>{editSettings("");setPage("owner-branches")}} location={<>
      <button className="locate" type="button" disabled={busy} onClick={useCurrentSalonLocation}>◎ Use current location</button>
      <label>Shop address<textarea required maxLength={200} value={salonMapAddress.address} placeholder="Address will be filled automatically" onChange={e=>setSalonMapAddress({...salonMapAddress,address:e.target.value})}/></label>
      <small>{salonAddressStatus}</small>
      <details><summary>Confirm your shop location · Change location</summary>
      <input placeholder="Search address" value={salonAddressSearch} onChange={e=>setSalonAddressSearch(e.target.value)}/>
      <button type="button" className="manage" disabled={busy} onClick={searchSalonAddress}>Search</button>
      <Suspense fallback={<MapViewFallback/>}><MapView locations={[]} center={salonPin||locationRecord[0]} userLocation={salonPin} selectable onPick={p=>{setSalonPin(p);lookUpSalonAddress(p)}}/></Suspense></details>
    </>}/>;
    if(settingsEditor==="hours" && canManageBranches){
      const back=()=>editSettings("");
      if(branchHoursLoading || !selectedBranch || hoursBranch!==selectedBranch.id)
        return <section className="owner-page"><OwnerHeading title="Business hours" back={back}/>
          <p role="status">{branchHoursLoading?"Loading hours…":error||"Select a branch to set hours."}</p></section>;
      return <>
        <BusinessHours key={hoursBranch} initial={branchHoursDraft} busy={busy} branch={branches.length>1?selectedBranch.name:null}
          onBack={back} onSave={saveBranchHours}/>
        <Feedback error={error} success={success}/>
      </>;
    }
    const groups=[];
    for(const day of [1,2,3,4,5,6,0]){
      const label=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][day];
      const hours=branchHoursDraft.filter(period=>Number(period.weekday)===day)
        .map(period=>`${formatScheduleTime(period.opensAt)} – ${formatScheduleTime(period.closesAt)}`).join(", ") || "Closed";
      if(groups.at(-1)?.hours===hours) groups.at(-1).end=label;
      else groups.push({start:label,hours});
    }
    if(!settingsEditor) return <section className="owner-page business-overview">
      <OwnerHeading title="Business settings" subtitle={selectedBranch?.name||salon?.name} back={()=>setPage("owner-more")}/>
      <Feedback error={error} success={success}/>
      {salons.length>1 && <SalonSelect salons={salons} value={salonId} onChange={e=>setSalonId(e.target.value)}/>}
      {branches.length>1 && <SelectField label="Branch" value={selectedBranchId} onChange={e=>setSelectedBranchId(e.target.value)}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</SelectField>}
      {canManageBranches&&selectedBranch&&<button className="op-row" onClick={()=>editSettings("chairs")}>Manage chairs</button>}
      <button className="op-row" onClick={()=>editSettings("profile")}><span>Shop profile<small>{salon?.name} · Branch details</small></span><b>Edit</b></button>
      <button className="op-row" onClick={()=>editSettings("location")}><span>Location<small>{selectedBranch?.address||salon?.address||"Set map pin"}</small></span><b>Edit</b></button>
      <div className="op-title"><h2>Opening hours</h2>{canManageBranches&&selectedBranch&&<button className="op-link" onClick={()=>editSettings("hours")}>Edit</button>}</div>
      {branchesLoading||branchHoursLoading ? <small>Loading hours…</small> : selectedBranch&&!error && groups.map(g=><div className="op-row" key={g.start}><span>{g.start}{g.end&&" – "+g.end}<small>{g.hours}</small></span></div>)}
      <h2>Service capacity</h2>
      <button className="op-row" onClick={()=>setPage("owner-schedules")}>Active barbers<b>{barbers.filter(b=>b.active!==false&&(!b.branchId||b.branchId===selectedBranchId)).length} ›</b></button>
      {canManageBranches && <button className="op-secondary" onClick={()=>setPage("owner-photos")}>Salon photos</button>}
      <button className="op-primary" onClick={()=>setPage("owner-more")}>Done</button>
    </section>;
    return (
      <section className="workspace">
        <OwnerHeading title={{profile:"Shop profile",hours:"Opening hours",location:"Location"}[settingsEditor]} subtitle={salon?.name} back={()=>editSettings("")}/>
        <Feedback error={error} success={success} />
        {salons.length > 0 && <div className="owner-location-selector"><SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} /></div>}

        {canManageBranches && <button className="op-secondary" onClick={()=>setPage("owner-photos")}>Salon photos</button>}
        {salon && settingsEditor!=="location" && <Card className="branch-management-card">
          <div className="section-kicker">Branch management</div>
          <h2>Locations & opening hours</h2>
          {branchesLoading ? <div className="loading-inline" role="status">Loading authorized branches…</div> : branches.length > 0 ? (
            <SelectField label="Selected branch" value={selectedBranch?.id || ""} onChange={(event) => setSelectedBranchId(event.target.value)}>
              {branches.map((branch) => <option value={branch.id} key={branch.id}>{branch.name}</option>)}
            </SelectField>
          ) : <EmptyState title="No branches found">Create the first branch for this salon.</EmptyState>}
          {settingsEditor==="profile" && canCreateBranch && <button className="op-secondary" onClick={startBranch}>Add new branch</button>}
          {selectedBranch && canManageBranches && <>
            {settingsEditor==="profile" && <form className="stack-form branch-form" key={`branch-${selectedBranch.id}`} onSubmit={updateBranch}>
              <h3>Edit branch details</h3>
              <Field label="Branch name" name="branchName" defaultValue={selectedBranch.name} required />
              <Field label="Street address" name="branchAddress" defaultValue={selectedBranch.address || ""} />
              <div className="field-grid">
                <Field label="Locality" name="branchLocality" defaultValue={selectedBranch.locality || ""} />
                <Field label="City" name="branchCity" defaultValue={selectedBranch.city || ""} />
                <Field label="PIN code" name="branchPinCode" defaultValue={selectedBranch.pinCode || ""} inputMode="numeric" />
              </div>
              <button type="submit" className="button button-secondary" disabled={busy}>{busy ? "Saving…" : "Save branch details"}</button>
            </form>}
          </>}
        </Card>}
        {settingsEditor==="location" && <div className="split-layout">
          <div className="visit-list">{dataLoading ? <div className="loading-inline" role="status">Loading salon memberships…</div> : salons.length === 0 ? <EmptyState title="No salons yet">Add a salon to start setting up your operation.</EmptyState> :
            salons.map((item) => <Card className="salon-row" key={item.id}><div><p className="eyebrow">{item.membershipRole || "Member"}</p><h2>{item.name}</h2><p className="muted">{item.branchAddress || item.address || "Address not provided"}</p></div><StatusPill status={item.status || "active"} /></Card>)}
            {salon && <Card className="owner-map-picker"><div className="section-kicker">Branch map pin</div><h2>{selectedBranch?.name || salon.branchName || salon.name}</h2><p className="muted">Use your current location or adjust the pin, then save to confirm the business address.</p>
              <button type="button" className="button button-quiet" disabled={busy} onClick={useCurrentSalonLocation}>Use current location</button>
              <div className="owner-location-search">
                <label htmlFor="owner-salon-address-search">Search for the salon address</label>
                <div className="button-row">
                  <input id="owner-salon-address-search" type="search" value={salonAddressSearch}
                    onChange={(event) => setSalonAddressSearch(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        if (!busy) void searchSalonAddress();
                      }
                    }}
                    placeholder="Street, area, city or PIN" />
                  <button type="button" className="button button-quiet" disabled={busy || !salonAddressSearch.trim()}
                    onClick={() => void searchSalonAddress()}>Search</button>
                </div>
              </div>
              <Suspense fallback={<MapViewFallback />}>
                <MapView locations={locationRecord} center={salonPin || locationRecord[0]} userLocation={salonPin} selectable onPick={(point) => {
                  setSalonPin(point);
                  setSalonPinAccuracy(null);
                  lookUpSalonAddress(point);
                }} />
              </Suspense>
              <p className="map-coordinate-readout">{salonPin ? `Selected pin${salonPinAccuracy !== null ? ` · accuracy about ${Math.round(salonPinAccuracy)} m` : ""}` : "No coordinates saved"}</p>
              <div className="stack-form salon-location-address">
                <p className="field-hint">Confirm or edit the detected address before saving the location.</p>
                <Field label="Street address" value={salonMapAddress.address} maxLength={200} onChange={(event) =>
                  setSalonMapAddress((current) => ({ ...current, address: event.target.value }))} />
                <div className="field-grid">
                  <Field label="Locality" value={salonMapAddress.locality} maxLength={120} onChange={(event) =>
                    setSalonMapAddress((current) => ({ ...current, locality: event.target.value }))} />
                  <Field label="City" value={salonMapAddress.city} maxLength={120} onChange={(event) =>
                    setSalonMapAddress((current) => ({ ...current, city: event.target.value }))} />
                  <Field label="PIN code" value={salonMapAddress.pinCode} maxLength={16} onChange={(event) =>
                    setSalonMapAddress((current) => ({ ...current, pinCode: event.target.value }))} />
                </div>
                {salonAddressStatus && <p className="field-hint" role="status">{salonAddressStatus}</p>}
              </div>
              <button type="button" className="button" disabled={busy || !salonPin} onClick={saveSalonPin}>{busy ? "Saving…" : "Confirm and save location"}</button>
            </Card>}
          </div>
          <Card>
            <div className="section-kicker">Ready for customers</div>
            <h2>{salon?.status === "active" ? "Your salon is listed" : "Finish your setup"}</h2>
            <p className="inline-note">Add at least one service, set branch opening hours, and add an active barber. Your salon becomes bookable automatically—no Super Admin approval is needed.</p>
            {salon?.status !== "active" && <button type="button" className="button button-quiet" onClick={() => setPage("owner-team")}>
              Add services and barbers
            </button>}
          </Card>
        </div>}
      </section>
    );
  }

  if (page === "owner-queue") {
    const queueStaff = barbers.filter(item => !dashboardBranchId || !item.branchId || item.branchId === dashboardBranchId);
    const queueServices = services.filter(item => !dashboardBranchId || !item.branchId || item.branchId === dashboardBranchId);
    const source = visit => visit.channel === "appointment" ? "Appointment" : visit.channel === "qr" ? "QR"
      : visit.channel === "manual" || (visit.channel === "walk_in" && !visit.customerId) ? "Manual" : "App";
    const token = visitReference;
    const nextBooking = [...scopedAppointments, ...operationalVisits.filter(item => item.channel === "appointment")]
      .filter(item => !queueBranchId || item.branchId === queueBranchId)
      .filter(item => !["completed","cancelled","no_show","rejected","serving","paused"].includes(item.status))
      .map(item => Date.parse(item.startsAt || item.startAt || item.appointmentAt))
      .filter(time => time >= Date.now()).sort((a,b) => a-b)[0];
    const bookingTime = nextBooking && formatAppointmentSummary(new Date(nextBooking).toISOString(), dashboardTimezone);
    const protection = policy?.appointmentProtectedMinutes;
    const tabs={waiting:"Waiting",service:"In service",completed:"Completed"};
    const group=v=>v.status==="completed"?"completed":["serving","paused"].includes(v.status)?"service":"waiting";
    const tabVisits=operationalVisits.filter(v=>group(v)===ownerQueueTab);
    const clock=t=>t?new Date(t).toLocaleTimeString("en-US",{timeZone:dashboardTimezone,hour:"numeric",minute:"2-digit",hour12:true}):"—";
    async function callNext(v){
      if(busy||queueError)return;
      setBusy(true);setError("");
      try{
        await request("/api/engine/salons/"+salonId+"/queue/call",{method:"POST",body:JSON.stringify({visitId:v.id,branchId:queueBranchId||null})});
        setSuccess("Called "+token(v)+(v.customerId?"":". Announce this token at the salon."));
      }catch(e){setError(e.message)}finally{await loadQueue();setBusy(false)}
    }
    async function prepareNextCustomer(v){
      if(busy||queueError)return;
      setBusy(true);setError("");setSuccess("");
      try{
        let assignedBarber=queueStaff.find(item=>item.id===v.assignedBarberId);
        if(!assignedBarber){
          const serviceIds=v.serviceIds|| (v.serviceId?[v.serviceId]:[]);
          const compatible=queueStaff.filter(item=>{
            const skills=item.serviceIds||item.skills||[];
            return item.active!==false&&(!item.branchId||!v.branchId||item.branchId===v.branchId)
              &&(!skills.length||serviceIds.every(id=>skills.includes(id)));
          });
          const availability=await Promise.all(compatible.map(async item=>({
            item,
            status:(await request("/api/engine/barbers/"+encodeURIComponent(item.id)+"/availability-now")).status,
          })));
          const available=availability.filter(item=>item.status==="free").map(item=>item.item);
          let assignmentError;
          for(const item of available){
            try{
              await request("/api/engine/visits/"+encodeURIComponent(v.id)+"/assign",{
                method:"POST",body:JSON.stringify({barberId:item.id}),
              });
              assignedBarber=item;
              break;
            }catch(error){
              if(error.status!==409)throw error;
              assignmentError=error;
            }
          }
          if(!assignedBarber)throw assignmentError||new Error("No available barber can provide this service right now.");
        }
        if(!v.calledAt)await request("/api/engine/salons/"+salonId+"/queue/call",{
          method:"POST",body:JSON.stringify({visitId:v.id,branchId:queueBranchId||null}),
        });
        setQueue(current=>current.map(item=>item.id===v.id
          ?{...item,status:"assigned",assignedBarberId:assignedBarber.id,calledAt:item.calledAt||new Date().toISOString()}
          :item));
        setSelectedVisitId(v.id);
      }catch(e){setError(e.message)}finally{await loadQueue();setBusy(false)}
    }
    const first=tabVisits.find(v=>(["checked_in","waiting"].includes(v.status)
      ||v.status==="assigned"&&(v.channel!=="appointment"||v.physicalCheckedIn))
      &&!v.delayedAt&&v.estimatedWaitMinutes!=null);
    async function scan(){
      if(!window.BarcodeDetector){setOwnerQueueFilterOpen(false);setError("Camera scanning unavailable. Enter the token in search.");document.querySelector(".lq-search input")?.focus();return}
      const file=document.createElement("input");file.type="file";file.accept="image/*";file.capture="environment";
      file.onchange=async()=>{try{
        const [code]=await new BarcodeDetector({formats:["qr_code"]}).detect(await createImageBitmap(file.files[0]));
        const found=operationalVisits.find(v=>[v.id,token(v)].includes(code?.rawValue));
        if(!found)throw Error();
        setSelectedVisitId(found.id);
      }catch{setError("No matching visit QR. Search by token instead.")}};
      file.click();
    }
    const query = ownerQueueSearch.trim().toLowerCase();
    const visibleQueueVisits = tabVisits.filter((visit) => {
      const reference = token(visit).toLowerCase();
      const customer = String(visit.customer || visit.customerName || "").toLowerCase();
      const channel = source(visit);
      return (!query || reference.includes(query) || customer.includes(query))
        && (queueStatus==="all"||queueStatus===visit.status)
        && (ownerQueueSource === "all" || channel === ownerQueueSource)
        && (queueBarber === "all" || (visit.assignedBarberId || "none") === queueBarber);
    });
    if(ticket)return <Ticket {...ticket} salon={salon} branch={dashboardBranch} back={()=>{setTicket(null);loadQueue()}}/>;
    if (selectedVisit) return (
      <OwnerVisitDetails canCall={first?.id===selectedVisit.id&&!selectedVisit.calledAt} call={()=>callNext(selectedVisit)}
        delay={()=>runAction(()=>request("/api/engine/visits/"+selectedVisit.id+"/delay",{method:"POST"}),"Marked delayed.")}
        record={()=>{setPage("owner-reports");setPaymentVisitId(selectedVisit.id)}} key={selectedVisit.id} visit={selectedVisit} reference={token(selectedVisit)}
        source={source(selectedVisit)} services={queueServices} barbers={queueStaff}
        contact={walkInContacts.current.get(selectedVisit.id)}
        payment={data.payments?.find(item => (item.visitId || item.visit_id) === selectedVisit.id)}
        busy={busy} error={error || queueError} success={success}
        onBack={() => setSelectedVisitId("")} onCheckIn={checkInVisit} onAssign={assignBarber}
        onUpdate={updateVisit} onExtend={extendVisit} onAddService={addService}/>
    );
    if (visitMode === "walk_in" && salon) {
      const selected = queueServices.filter(item => walkInServices.includes(item.id));
      const total = selected.reduce((sum,item) => sum + Number(item.priceInr ?? item.price), 0);
      const minutes = selected.reduce((sum,item) => sum + Number(item.durationMinutes ?? item.duration), 0);
      const eligible = queueStaff.filter(item => {
        const skills = item.serviceIds || item.skills || [];
        return !skills.length || selected.every(service => skills.includes(service.id));
      });
      const preference = eligible.some(item => item.id === ownerIntakeBarberId) ? ownerIntakeBarberId : "";
      return (
        <form className="walk-in-entry lf-entry" onSubmit={event => createManualVisit(event, selected, preference)}>
          <header>
            <button type="button" aria-label="Back to live queue" disabled={busy} onClick={() => { setVisitMode(null); setError(""); }}>
              <svg width="16" height="22" viewBox="0 0 16 22" aria-hidden="true"><path d="M12 4 5 11l7 7" fill="none" stroke="currentColor" strokeWidth="3.5"/></svg>
            </button>
            <div><h1>Add walk-in</h1><p>Add a customer to today’s queue.</p></div>
          </header>
          <Preview salon={salonId} branch={dashboardBranchId} ids={walkInServices} barber={preference}/>
          <label>Customer name *
            <input required pattern=".*[^ ].*" value={ownerIntakeCustomer} onChange={event => setOwnerIntakeCustomer(event.target.value)} autoComplete="off" placeholder="Enter name"/>
          </label>
          <label>Mobile (optional)
            <input type="tel" value={walkInMobile} onChange={event => setWalkInMobile(event.target.value)} autoComplete="off" placeholder="Enter mobile number"/>
            {walkInMobile && <small>Available only in this owner session.</small>}
          </label>
          <h2>Choose services</h2>
          {dataLoading || branchesLoading ? <p>Loading services…</p> : !queueServices.length ?
            <p>No active services at this location. {user.role === "owner" && <button type="button" onClick={() => setPage("owner-team")}>Set up services</button>}</p>
            : queueServices.map(item => {
              const checked = walkInServices.includes(item.id);
              const incompatible = selected.length > 0 && !!selected[0].branchId !== !!item.branchId;
              return <button key={item.id} type="button" className="walk-service" aria-pressed={checked} disabled={busy || incompatible}
                onClick={() => {
                  setWalkInServices(current => checked ? current.filter(id => id !== item.id) : [...current,item.id]);
                  setOwnerIntakeBarberId("");
                }}>
                <span>{item.name}<small>{item.durationMinutes ?? item.duration} min</small></span>
                <span>{formatCurrency(item.priceInr ?? item.price)} {checked ? "✓" : "+"}</span>
              </button>;
            })}
          <label>Preferred barber (optional)
            <select value={preference} onChange={event => setOwnerIntakeBarberId(event.target.value)}>
              <option value="">Any available barber</option>
              {eligible.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          {selected.length > 0 && !eligible.length && <p>No matching staff listed. The visit will wait for assignment.</p>}
          {bookingTime && <p>Next booking: {bookingTime}. Availability is checked at assignment.</p>}
          <Feedback error={error}/>
          <div className="walk-submit">
            <strong aria-live="polite">Total {formatCurrency(total)} · {minutes} min</strong>
            <button disabled={busy || dataLoading || branchesLoading || !selected.length || selected.length !== walkInServices.length}>
              {busy ? "Adding…" : "Generate token & add to queue"}
            </button><small>No customer account or smartphone required.</small>
          </div>
        </form>
      );
    }
    return (
      <section className="lq">
        <header><div><h1>Live queue</h1><select aria-label="Branch" value={activeBranch||""} onChange={e=>{setQueue([]);setSelectedBranchId(e.target.value);setOwnerQueueSearch("");statusFilter("all");setOwnerQueueSource("all")}}>
          {branches.map(b=><option key={b.id} value={b.id}>{b.name===salon.name?b.name:salon.name+" · "+b.name}</option>)}</select></div>
          <button aria-label="Salon alerts" onClick={()=>setPage("owner-alerts")}><svg viewBox="0 0 24 24"><path d="M3 18h18l-2-5V9a7 7 0 0 0-14 0v4zM9 20q3 5 6 0"/></svg></button></header>
        <div className="lq-sync"><span className={queueError?"bad":""}>◉ {queueError?"Updates interrupted":queueUpdated?"Live updates connected":"Connecting…"}</span><button onClick={loadQueue}>{queueUpdated?"Updated "+clock(queueUpdated):"Refresh"}</button></div>
        {exceptionLinks}
        <div className="lq-stats">{Object.entries(tabs).map(([id,title])=><button key={id} onClick={()=>{setOwnerQueueTab(id);statusFilter("all")}}><b>{queueUpdated?operationalVisits.filter(v=>group(v)===id).length:"—"}</b>{title}</button>)}</div>
        <div className="lq-actions"><button onClick={()=>{setError("");setVisitMode("walk_in")}}>＋ Add walk-in</button><button onClick={scan}>⛶ Scan QR</button></div>
        <div className="lq-search"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg><input type="search" aria-label="Search name or token" placeholder="Search name or token" value={ownerQueueSearch} onChange={e=>setOwnerQueueSearch(e.target.value)}/><button aria-label="Filters" aria-expanded={ownerQueueFilterOpen} onClick={()=>setOwnerQueueFilterOpen(!ownerQueueFilterOpen)}><svg viewBox="0 0 24 24"><path d="M2 5h20M2 12h20M2 19h20M7 2v6m10 1v6M9 16v6"/></svg></button></div>
        <nav>{Object.entries(tabs).map(([id,title])=><button key={id} aria-pressed={ownerQueueTab===id} onClick={()=>{setOwnerQueueTab(id);statusFilter("all")}}>{title}</button>)}</nav>
        {ownerQueueFilterOpen && <div className="queue-options">
          <SelectField label="Status" value={queueStatus} onChange={e=>statusFilter(e.target.value)}><option value="all">All statuses</option>{[...new Set(tabVisits.map(v=>v.status))].map(st=><option key={st} value={st}>{st.replaceAll("_"," ")}</option>)}</SelectField>
          <SelectField label="Source" value={ownerQueueSource} onChange={event => setOwnerQueueSource(event.target.value)}>
            <option value="all">All sources</option>
            {["App","Manual","QR","Appointment"].map(label => <option key={label}>{label}</option>)}
          </SelectField>
          <SelectField label="Barber" value={queueBarber} onChange={event => setQueueBarber(event.target.value)}>
            <option value="all">All barbers</option><option value="none">Unassigned</option>
            {queueStaff.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </SelectField>
        </div>}
        {bookingTime && <p className="owner-queue-note">Next booking: {bookingTime}. {protection > 0
          ? "Allow " + protection + " min for appointment protection when assigning walk-ins."
          : "Check service duration before assigning walk-ins."}</p>}
        <Feedback error={error || queueError} success={success} />
        {/*
          The queue below is server-derived. Tabs only filter server lifecycle statuses.
        */}
        {salonId && visitMode === "appointment" && (
          <BottomSheet title={ownerReschedulingAppointmentId?"Reschedule":"Add appointment"} className="owner-intake-sheet" onClose={() => {setVisitMode(null);setOwnerReschedulingAppointmentId("")}}>
            <Feedback error={error}/>{appointmentForm()}
          </BottomSheet>
        )}
        <div className="lq-title"><b>{tabs[ownerQueueTab]} customers</b><span>{ownerQueueTab==="waiting"?"Estimated start":"Started"}</span></div>
        {!visibleQueueVisits.length&&<p>{!queueUpdated?"Waiting for queue data…":tabVisits.length?"No matching visits":"No visits in this tab"}</p>}
        {visibleQueueVisits.map(v=>{
          const minutes=v.estimatedWaitMinutes;
          const active=group(v)!=="waiting";
          const openVisit=()=>{setError("");setSuccess("");setSelectedVisitId(v.id);window.scrollTo(0,0)};
          return <article key={v.id}><button className="lq-row" onClick={openVisit}>
            <span>Token<b>{token(v)}</b></span>
            <span><strong>{v.customer||v.customerName||"Guest"}</strong>
            <small>{v.serviceSnapshot?.filter(Boolean).map(s=>s.name).join(", ")||<ServiceName serviceIds={v.serviceIds} services={data.services}/>} · {source(v)==="App"?"Online":source(v)==="Manual"?"Walk-in":source(v)}</small>
            <small>Joined {clock(v.createdAt)} · {v.delayedAt&&!active?"Delayed":v.calledAt&&!active?"Called":arrivalLabel(v,v.status.replaceAll("_"," "))}</small></span>
            <span>{active?clock(v.startedAt):minutes!=null&&queueUpdated?clock(+queueUpdated+minutes*60000):"Pending"}
            <small>{active?"View details":minutes!=null?minutes+" min wait":"Check arrival"}</small></span></button>
            {first===v&&<button className="lq-next" disabled={busy||!!queueError} onClick={()=>prepareNextCustomer(v)}>
              {v.calledAt?"Review customer":"Call & review"}
            </button>}
          </article>
        })}
        {user.role==="owner"&&<button onClick={()=>setPage("owner-qr")}>Queue display</button>}
      </section>
    );
  }

  if (page === "owner-appointments") {
    const timezone = salon?.timezone || "Asia/Kolkata";
    const today = dateAtTimezone(timezone);
    const selectedAppointment = scopedAppointments.find((appointment) => appointment.id === selectedAppointmentId) || null;
    const terminalStatuses = ["completed", "cancelled", "no_show", "rejected"];
    const startOf = item => Date.parse(readField(item, "startAt", "startsAt", "appointmentAt"));
    const now = Date.now();
    const appointmentRecords = scopedAppointments.filter(item => {
      if (salon?.branchId && item.branchId !== salon.branchId) return false;
      const start = startOf(item);
      const terminal = terminalStatuses.includes(item.status);
      if (appointmentView === "today") return Number.isFinite(start) && dateAtTimezone(timezone,new Date(start)) === calendarDate;
      if (appointmentView === "history") return terminal || start < now;
      return start >= now && !terminal;
    }).sort((a,b) => {
      const statusOrder = appointmentView === "today"
        ? Number(terminalStatuses.includes(a.status)) - Number(terminalStatuses.includes(b.status))
        : 0;
      return statusOrder || (startOf(a)-startOf(b)) * (appointmentView === "history" ? -1 : 1);
    });
    const selectedDay = new Date(calendarDate + "T12:00:00Z");
    const dateLabel = selectedDay.toLocaleDateString("en-GB",{weekday:"long",day:"numeric",month:"long",timeZone:"UTC"});
    return (
      <section className="workspace owner-appointments-workspace o11">
        {!selectedAppointment && <>
          <div><h1>Bookings</h1><small>{salon?.branchName || salon?.name}</small></div>
          <Feedback error={error} success={success}/>
          <div className="o11-tabs" role="tablist" aria-label="Appointment status">
            {["today","upcoming","history"].map(tab => (
              <button type="button" role="tab" aria-selected={appointmentView===tab} className={appointmentView===tab?"selected":""}
                key={tab} onClick={()=>{setAppointmentView(tab);if(tab==="today") setCalendarDate(today);}}>
                {tab[0].toUpperCase()+tab.slice(1)}
              </button>
            ))}
          </div>
          {appointmentView === "today" && <div className="booking-days">
            {[-2,-1,0,1,2].map(offset=>{
              const day=dateOffset(calendarDate,offset);
              return <button key={day} aria-pressed={!offset} aria-label={day} onClick={()=>setCalendarDate(day)}>
                {new Date(day+"T12:00:00Z").toLocaleDateString("en-GB",{weekday:"short",timeZone:"UTC"})}
                <b>{Number(day.slice(-2))}</b>
              </button>;
            })}
          </div>}
          <div className="booking-day-label">
            {appointmentView==="today" ? <label>{dateLabel}
              <input aria-label="Choose booking date" type="date" value={calendarDate}
                onClick={event=>event.currentTarget.showPicker?.()} onChange={event=>{if(event.target.value)setCalendarDate(event.target.value)}}/>
            </label> : appointmentView==="history" ? "Booking history" : "Upcoming bookings"}
            <span>{appointmentRecords.length} {appointmentRecords.length===1?"booking":"bookings"}</span>
          </div>
          {dataLoading ? <p className="o11-state">Loading appointments…</p> :
            !appointmentRecords.length ? <p className="o11-state">{appointmentView==="today"?"No bookings for this date":"No bookings in this tab"}</p> :
            <div className="o11-list">{appointmentRecords.map(item=>{
              const start=startOf(item);
              const end=Date.parse(item.endsAt || item.endAt);
              const duration=end>start ? Math.round((end-start)/60000) : item.durationMinutes;
              const time=Number.isFinite(start)?new Date(start).toLocaleString("en-US",{
                timeZone:timezone,hour:"numeric",minute:"2-digit",hour12:true,...(appointmentView==="today"?{}:{month:"short",day:"numeric"})
              }):"Time unavailable";
              return <button type="button" className="o11-card" key={item.id}
                onClick={()=>{setSelectedAppointmentId(item.id);window.scrollTo(0,0)}}>
                <span><strong>{time} · {item.customer || item.customerName || "Customer"}</strong>
                <small><ServiceName serviceIds={item.serviceIds} serviceId={item.serviceId} services={services}/>{duration>0 && " · "+duration+" min"}</small></span>
                <StatusPill status={arrivalLabel(scopedVisits.find(v=>v.appointmentId===item.id),item.status)}/>
              </button>;
            })}</div>}
          {salonId && <button type="button" className="o11-add" onClick={()=>{
            setOwnerReschedulingAppointmentId("");
            setOwnerAppointmentDate(appointmentView==="today" && calendarDate>=today ? calendarDate : today);
            setOwnerAppointmentCustomer("");
            setOwnerAppointmentServiceId("");
            setOwnerAppointmentBarberId("");
            setOwnerAppointmentSlot(null);
            setVisitMode("appointment");
          }}>+ Add appointment</button>}
        </>}
        {selectedAppointment && (() => {
          const startAt = readField(selectedAppointment, "startAt", "startsAt", "appointmentAt");
          const barberId = readField(selectedAppointment, "barberId", "barber_id");
          const barber = barbers.find((item) => item.id === barberId);
          const serviceIds = selectedAppointment.serviceIds || (selectedAppointment.serviceId ? [selectedAppointment.serviceId] : []);
          const selectedServices = selectedAppointment.serviceSnapshot?.length?selectedAppointment.serviceSnapshot:services.filter((service) => serviceIds.includes(service.id));
          const linked = scopedVisits.find(v=>v.appointmentId===selectedAppointment.id);
          const life=linked?.metadata?.lifecycle;
          const updateArrival=kind=>runAction(()=>request(`/api/engine/visits/${linked.id}/arrival`,{
            method:"POST",body:JSON.stringify({kind}),
          }),kind==="extend"?"Grace period extended.":"Closing exception reviewed.");
          const arrived = linked?.physicalCheckedIn || ["checked_in","serving","assigned","paused","waiting"].includes(linked?.status);
          const closed = terminalStatuses.includes(selectedAppointment.status) || terminalStatuses.includes(linked?.status);
          const total = selectedAppointment.offerPriceInr ?? selectedAppointment.amountInr ?? (selectedServices.length === serviceIds.length && selectedServices.length ? selectedServices.reduce((sum,item)=>sum+Number(item.priceInr ?? item.price),0) : null);
          const duration = (Date.parse(selectedAppointment.endsAt)-Date.parse(startAt))/60000 || selectedServices.reduce((sum,item)=>sum+Number(item.durationMinutes ?? item.duration),0);
          const timeLabel = formatAppointmentSummary(startAt,timezone);
          return (
            <section className="o12-details">
              <div className="o12-heading">
                <button type="button" aria-label="Back to appointments" onClick={() => setSelectedAppointmentId("")}>
                  <svg width="16" height="22" viewBox="0 0 16 22" aria-hidden="true"><path d="M12 4 5 11l7 7" fill="none" stroke="currentColor" strokeWidth="3.5"/></svg>
                </button>
                <h1>Appointment</h1>
                <span aria-hidden="true" />
              </div>
              <div className="o12-status">{String(selectedAppointment.reference || selectedAppointment.id).slice(0,8).toUpperCase()} · {arrivalLabel(linked,selectedAppointment.status?.replaceAll("_"," "))}</div>
              <Feedback error={error} success={success}/>
              <Card className="o12-summary">
                <strong>{selectedAppointment.customer || selectedAppointment.customerName || "Customer"}</strong>
                <h2>{timeLabel}</h2>
                <p>{duration ? `${duration} min · ` : ""}<ServiceName serviceIds={serviceIds} services={services}/></p>
              </Card>
              <Card className="o12-barber">
                <span className="o12-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M3 21v-2a5 5 0 0 1 10 0v2M11 21v-2a5 5 0 0 1 10 0v2"/></svg></span>
                <span><strong>Barber</strong><small>{barber?.name || "Any eligible barber"}</small></span>
              </Card>
              <Card className="o12-total">
                <span><strong>Total</strong><small><ServiceName serviceIds={serviceIds} services={services}/></small></span>
                <b>{total == null ? "Unavailable" : formatCurrency(total)}</b>
              </Card>
              {!closed && !arrived && <>
              {policy?.appointmentProtectedMinutes > 0 && <p className="o12-protection">Appointment protection applies for {policy.appointmentProtectedMinutes} minutes around this booking.</p>}
              <button type="button" className="o12-reschedule" onClick={() => {
                setOwnerReschedulingAppointmentId(selectedAppointment.id);
                setOwnerAppointmentCustomer(selectedAppointment.customer || selectedAppointment.customerName || "");
                setOwnerAppointmentServiceId(serviceIds[0] || "");
                setOwnerAppointmentBarberId(barberId || "");
                const startAt = readField(selectedAppointment, "startAt", "startsAt", "appointmentAt");
                setOwnerAppointmentDate(startAt ? dateAtTimezone(timezone, new Date(startAt)) : dateAtTimezone(timezone));
                setOwnerAppointmentSlot(null);
                setVisitMode("appointment");
              }}>Reschedule</button>
              <button type="button" className="o12-cancel" disabled={busy || ["cancelled","completed","no_show"].includes(selectedAppointment.status)}
                onClick={() => { if (window.confirm("Cancel this appointment?")) updateAppointment(selectedAppointment, "cancelled"); }}>Cancel appointment</button>
              <button type="button" className="o12-checkin" disabled={busy || selectedAppointment.status==="payment_pending" || ["cancelled","completed","no_show"].includes(selectedAppointment.status)}
                onClick={() => checkInAppointment(selectedAppointment)}>Check in customer</button></>}
              {linked && !closed && !arrived && user.role==="owner" && selectedAppointment.status!=="payment_pending" && !life?.deferredAt && !life?.extended &&
                <button disabled={busy} className="button button-secondary" onClick={()=>updateArrival("extend")}>Extend grace by 10 min</button>}
              {life?.needsReview && user.role==="owner" && !closed &&
                <button disabled={busy} className="button button-secondary" onClick={()=>updateArrival("resolve")}>Mark closing exception reviewed</button>}
              {arrived && !closed && !life?.needsReview && !life?.reviewedAt && <button className="o12-checkin" onClick={()=>setPage("owner-queue")}>View queue</button>}
            </section>
          );
        })()}
        {visitMode === "appointment" && <BottomSheet title={ownerReschedulingAppointmentId?"Reschedule":"Add appointment"} className="owner-intake-sheet" onClose={() => {setVisitMode(null);setOwnerReschedulingAppointmentId("")}}>
          <Feedback error={error}/>{appointmentForm()}
        </BottomSheet>}
      </section>
    );
  }

  if (page === "owner-team") {
    const serviceCategoryName = (categoryId) => categories.find((category) => category.id === categoryId)?.name || "Other";
    const catalog = data.services.filter(item=>item.salonId===salonId && branchResource(item));
    const editing = catalog.find(item=>item.id===editingServiceId);
    const matches = catalog.filter(item=>item.name.toLowerCase().includes(catalogSearch.trim().toLowerCase()));
    const visible = matches.filter(item=>inactiveTab===null||(item.active===false)===inactiveTab);
    const scope=salonId+":"+activeBranch;
    async function saved(result,rows){
      if(rows)setServiceDraft({scope,rows});
      await refresh();
      setCatalogSearch("");setInactiveTab(null);setOwnerServiceSheetOpen(false);
      setServiceToast(result.active===false?"Saved to Inactive.":"Service saved.");
      window.scrollTo(0,0);
    }
    const open = id=>{ setError("");setServiceToast("");setEditingServiceId(id);setOwnerServiceSheetOpen(true);window.scrollTo(0,0); };
    if(ownerServiceSheetOpen&&!editingServiceId&&salon)return <SmartServices
      key={scope} draft={serviceDraft?.scope===scope?serviceDraft.rows:null} onCustomSaved={saved} salon={salon} branchId={activeBranch} catalog={catalog}
      categories={categories} refresh={refresh} back={()=>setOwnerServiceSheetOpen(false)}
      finish={count=>{
        setServiceDraft(null);setOwnerServiceSheetOpen(false);setInactiveTab(null);setCatalogSearch("");
        setServiceToast(count===1?"Service added.":count+" services added.");window.scrollTo(0,0);
      }}/>;
    if(ownerServiceSheetOpen&&editing)return <ServiceEditor key={editing.id} item={editing} categories={categories} catalog={catalog} back={()=>setOwnerServiceSheetOpen(false)} saved={saved}/>;
    return <section className="owner-page service-ui">
      <header><button aria-label="Back" onClick={()=>setPage("owner-more")}>‹</button><h1>Services</h1><small className="svc-on">{services.length} active</small></header>
      <input type="search" aria-label="Search services" placeholder="Search services" value={catalogSearch} onChange={e=>setCatalogSearch(e.target.value)}/>
      <div className="svc-tabs">{[null,false,true].map(flag=><button key={String(flag)} aria-pressed={inactiveTab===flag} onClick={()=>setInactiveTab(flag)}>{flag===null?"All":flag?"Inactive":"Active"}</button>)}
        <button onClick={()=>setOwnerCategorySheetOpen(true)}>Categories</button></div>
      <Feedback error={error}/>{serviceToast&&<p className="svc-saved" role="status">{serviceToast}</p>}
      {visible.map(item=><ServiceCard key={item.id} item={item} category={serviceCategoryName(item.categoryId)} edit={()=>open(item.id)}/>)}
      {!visible.length && <small>{dataLoading?"Loading services…":"No matching services"}</small>}
      <button className="svc-save" disabled={!salonId} onClick={()=>open("")}>＋ Add services</button>
            {ownerCategorySheetOpen && <BottomSheet title="Manage categories" className="owner-category-sheet" onClose={() => setOwnerCategorySheetOpen(false)}>
              <div className="owner-category-form">
                <form className="stack-form" onSubmit={createCategory}>
                  <Field label="Category name" name="name" required />
                  <button type="submit" className="button" disabled={busy}>Add category</button>
                </form>
                {categories.map((category) => (
                  <form className="stack-form" key={category.id} onSubmit={(event) => updateCategory(category, event)}>
                    <Field label="Category name" name="name" defaultValue={category.name} required />
                    <button type="submit" className="button button-secondary" disabled={busy}>Save category</button>
                  </form>
                ))}
              </div>
            </BottomSheet>}
      </section>;
  }

  if (page === "owner-time-away") {
    return (
      <section className="workspace narrow-workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Availability</p><h1>Time away</h1><p>Record barber leave or unexpected unavailability. The scheduler checks this before assignment.</p></div><SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} /></div>
        <Card><form className="stack-form" onSubmit={markUnavailable}>
          <SelectField label="Barber" name="barberId" required><option value="">Choose a barber</option>{barbers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField>
          <Field label={`Starts (${salon?.timezone || "Asia/Kolkata"})`} name="start" lang="en-US" type="datetime-local" required />
          <Field label={`Ends (${salon?.timezone || "Asia/Kolkata"})`} name="end" lang="en-US" type="datetime-local" required />
          <Field label="Reason" name="reason" placeholder="Leave, break, or unexpected absence" />
          <button className="button" type="submit" disabled={busy || barbers.length === 0}>{busy ? "Saving…" : "Record unavailability"}</button>
        </form></Card>
        <Feedback error={error} success={success} />
      </section>
    );
  }

  if (page === "owner-customers") {
    const customerRecordCount = (record) =>
      record.visits.length + record.appointments.length;
    return (
      <section className="workspace owner-customer-workspace">
        <div className="owner-customer-heading">
          <div><h1>Customers &amp; feedback</h1><p>{salon?.branchName || salon?.name || "Authorized branch"} · Authorized visits</p></div>
        </div>
        <div className="owner-customer-tabs" role="tablist" aria-label="Customer records">
          <button type="button" role="tab" aria-selected={customerReviewTab === "customers"} className={customerReviewTab === "customers" ? "selected" : ""} onClick={() => setCustomerReviewTab("customers")}>Customers</button>
          <button type="button" role="tab" aria-selected={customerReviewTab === "reviews"} className={customerReviewTab === "reviews" ? "selected" : ""} onClick={() => setCustomerReviewTab("reviews")}>Verified reviews</button>
        </div>
        {customerReviewTab === "customers" ? (
          <>
            <label className="owner-search-field">
              <span className="sr-only">Search customer</span>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></svg>
              <input value={customerQuery} onChange={(event) => setCustomerQuery(event.target.value)} placeholder="Search customer" />
              <button type="button" aria-label="Filter customers">Filters</button>
            </label>
            {customerRecords.length === 0
              ? <EmptyState title="No authorized customer records">Visits and appointments for this salon will appear here.</EmptyState>
              : <div className="owner-customer-list">{customerRecords.map((record) => (
                <Card className="owner-customer-card" key={record.customerId}>
                  <span className="owner-customer-avatar" aria-hidden="true">{record.customer.slice(0, 1).toUpperCase()}</span>
                  <div><h2>{record.customer}</h2><p>{customerRecordCount(record)} authorized record{customerRecordCount(record) === 1 ? "" : "s"} · {record.lastAt ? `Last ${formatDate(record.lastAt)}` : "Date unavailable"}</p></div>
                  <span className="owner-customer-chevron" aria-hidden="true">›</span>
                </Card>
              ))}</div>}
            <p className="owner-customer-note">Open a customer for visit history. Guest contact is optional.</p>
            {customerReviewTab === "customers" && <button type="button" className="owner-verified-reviews-link" onClick={() => setCustomerReviewTab("reviews")}>View verified reviews</button>}
          </>
        ) : scopedReviews.length === 0
          ? <EmptyState title="No verified reviews">Completed-visit reviews for this salon will appear here.</EmptyState>
          : <div className="owner-review-list">{scopedReviews.map((review) => (
            <Card className="owner-review-card" key={review.id}>
              <div><p className="eyebrow">{review.verified ? "Verified visit" : "Unverified review"}</p><h2>{review.rating ? `${review.rating}/5` : "Rating unavailable"}</h2></div>
              <p>{review.comment || review.details || "No comment was recorded."}</p>
              <small>{formatDate(review.createdAt)}</small>
            </Card>
          ))}</div>}
      </section>
    );
  }

  if (page === "owner-qr") {
    const publicQueue = ownerPublicQueue?.queue || [];
    const done=()=>setPage("owner-more");
    function downloadQr(){
      const svg=document.querySelector(".walk-qr svg").cloneNode(true);
      svg.setAttribute("xmlns","http://www.w3.org/2000/svg");
      const url=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)],{type:"image/svg+xml"}));
      const link=document.createElement("a");
      link.href=url;
      link.download="BYS-"+selectedBranch.name+"-"+selectedBranch.id+".svg";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    return <section className="owner-page qr-page">
      <OwnerHeading title="QR & queue display" subtitle={selectedBranch?.name||salon?.name} back={done}/>
      {branches.length>1 && <SelectField label="Branch" value={selectedBranchId} onChange={e=>{setOwnerPublicBranchCode("");setOwnerPublicToken("");setSelectedBranchId(e.target.value);}}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</SelectField>}
      <Feedback error={ownerPublicError||error} success={success}/>
      <div className="walk-qr"><h2>Walk-in QR</h2>
        {ownerBranchQrUrl?<QRCodeSVG value={ownerBranchQrUrl} size={180} level="M" marginSize={4}/>:
          <p>{ownerPublicLoading||branchesLoading?"Loading…":"Branch QR unavailable"}</p>}
        <small>Customers scan to join your queue</small>
      </div>
      <button className="op-secondary" disabled={!ownerBranchQrUrl} onClick={downloadQr}>Download QR</button>
      <button className="op-secondary" disabled={!ownerPublicToken} onClick={()=>boardRef.current.showModal()}>Open queue display</button>
      <div className="op-title"><button className="op-link" disabled={!ownerBranchQrUrl} onClick={()=>window.print()}>Print poster</button>
      <button className="op-link" disabled={!ownerBranchQrUrl} onClick={async()=>{
        try{await navigator.clipboard.writeText(ownerBranchQrUrl);setSuccess("Branch link copied.");}
        catch{setError("Clipboard unavailable. Download the QR instead.");}
      }}>Copy branch link</button></div>
      <small>Share only this branch’s QR. The display shows tokens and status without customer details.</small>
      <dialog ref={boardRef} className="token-display" aria-label="Queue display">
        <div className="owner-page tail-page">
          <OwnerHeading title="Queue display" subtitle={selectedBranch?.name} back={()=>boardRef.current.close()}/>
          <div className="now-serving">NOW SERVING
            {ownerPublicError?<p role="alert">Connection lost. Retrying…</p>:ownerPublicLoading?<p>Loading…</p>:
             publicQueue.some(v=>v.status==="serving")?publicQueue.filter(v=>v.status==="serving").map(v=><strong key={v.id}>{v.reference}</strong>):<p>No active service</p>}
          </div>
          <h2>Up next</h2>
          {publicQueue.filter(v=>v.status!=="serving").map(v=><div className="op-row" key={v.id}><span>{v.reference}<small>{v.delayedAt&&!active?"Delayed":v.calledAt&&!active?"Called":arrivalLabel(v,v.status.replaceAll("_"," "))}</small></span></div>)}
          {!ownerPublicError&&<small>Updates automatically every 15 seconds.</small>}
          <button className="op-secondary" style={{marginTop:"auto"}} onClick={()=>boardRef.current.close()}>Exit display</button>
        </div>
      </dialog>
      <button className="op-primary" onClick={done}>Done</button>
    </section>;
  }

  if (page === "owner-schedules") {
    const weekdayNames=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
    const staff = barbers.find(item=>item.id===selectedScheduleBarberId);
    const status = item => ({free:"Available",break:"Break",busy:"Busy",unknown:"Unavailable"})[teamAvailability[item.id]] || "Checking…";
    const change = next=>{setError("");setSuccess("");setTeamPage(next);setTimeAway("");window.scrollTo(0,0)};
    const feedback=<Feedback error={error || scheduleError} success={success}/>;
    if(teamPage==="add" && user.role==="owner")return <NewBarber key={salonId} save={createBarber} branches={branches} current={activeBranch}
      services={data.services.filter(x=>x.salonId===salonId&&x.active!==false)} back={()=>change("list")} busy={busy} feedback={feedback}/>;
    if(teamPage==="schedule" && staff) {
      const zone=salon.timezone || "Asia/Kolkata";
      const day=new Date(dateAtTimezone(zone)+"T12:00Z").getUTCDay();
      const next=scopedAppointments.filter(a=>a.barberId===staff.id && !["completed","cancelled","no_show"].includes(a.status))
        .map(a=>Date.parse(a.startAt||a.startsAt)).filter(t=>t>Date.now()).sort((a,b)=>a-b)[0];
      const resume=periods.some(row=>row.isBreak && Date.parse(row.startTime)<=Date.now() && Date.parse(row.endTime)>Date.now());
      async function savePeriod(body) {
        const saved=await runAction(async()=>{await request("/api/engine/barbers/"+staff.id+"/unavailability",{method:"POST",body:JSON.stringify(body)})},body.action?"Break ended.":"Time away saved.");
        if(saved)setTimeAway("");
      }
      return <section className="owner-page shift-page">
        <OwnerHeading title="Staff schedule" subtitle={staff.name+" · "+status(staff)} back={()=>change("list")}/>
        <div className="op-tabs">{["Today","Week","Leave"].map(t=><button key={t} aria-pressed={shiftTab===t} onClick={()=>{setShiftTab(t);setTimeAway(t==="Leave"?"Leave":"")}}>{t}</button>)}</div>
        {feedback}
        {shiftTab==="Week" ? <>
          <h2>Working hours</h2>
          {scheduleLoading ? <small>Loading…</small> : <>
          <div className="schedule-period-list">
                    {scheduleRows.map((period,index)=>(
                      <div className="schedule-period-row" key={`${period.weekday}-${index}`}>
                        <SelectField label="Day" value={period.weekday} onChange={(event)=>setScheduleRows((rows)=>rows.map((row,rowIndex)=>rowIndex===index?{...row,weekday:Number(event.target.value)}:row))}>
                          {weekdayNames.map((day,weekday)=><option key={day} value={weekday}>{day}</option>)}
                        </SelectField>
                        <Field label="Opens" lang="en-US" type="time" value={period.startsAt} onChange={(event)=>setScheduleRows((rows)=>rows.map((row,rowIndex)=>rowIndex===index?{...row,startsAt:event.target.value}:row))} required />
                        <Field label="Closes" lang="en-US" type="time" value={period.endsAt} onChange={(event)=>setScheduleRows((rows)=>rows.map((row,rowIndex)=>rowIndex===index?{...row,endsAt:event.target.value}:row))} required />
                        <button type="button" className="button button-quiet" aria-label={`Remove ${weekdayNames[period.weekday]} schedule`} onClick={()=>setScheduleRows((rows)=>rows.filter((_row,rowIndex)=>rowIndex!==index))}>Remove</button>
                      </div>
                    ))}
                  </div>
          <button className="op-secondary" onClick={()=>setScheduleRows(rows=>[...rows,{weekday:1,startsAt:"09:00",endsAt:"17:00"}])}>+ Add shift</button>
          <button className="op-primary" disabled={busy || !!scheduleError} onClick={saveBarberSchedule}>Save schedule</button></>}
        </> : <>
          {shiftTab==="Today" && <div className="op-row"><span>Working hours<small>{scheduleRows.filter(r=>r.weekday===day).map(r=>`${formatScheduleTime(r.startsAt)} – ${formatScheduleTime(r.endsAt)}`).join(", ")||"No shift today"}</small></span><button className="op-link" onClick={()=>setShiftTab("Week")}>Edit</button></div>}
          <div className="op-title"><h2>Breaks and leave</h2><button className="op-link" onClick={()=>setTimeAway("Break")}>+ Add break</button></div>
          {periods.map(row=><div className="op-row" key={row.startTime}><span>{row.isBreak?"Break":"Time away"}<small>{formatAppointmentSummary(row.startTime,zone)} – {formatAppointmentSummary(row.endTime,zone)}</small></span></div>)}
          {!periods.length && <small>No upcoming breaks or leave.</small>}
          {timeAway && <form className="stack-form" onSubmit={e=>{e.preventDefault();const form=new FormData(e.currentTarget);savePeriod({start:localDateTimeToIso(form.get("start"),zone),end:localDateTimeToIso(form.get("end"),zone),reason:timeAway})}}>
            <Field type="datetime-local" label="Start" name="start" lang="en-US" required/><Field type="datetime-local" label="End" name="end" lang="en-US" required/>
            <button disabled={busy} className="op-secondary">Save {timeAway.toLowerCase()}</button>
          </form>}
          <div className="op-row"><span>Next appointment<small>{next?formatAppointmentSummary(new Date(next),zone):"None scheduled"}</small></span></div>
          <button className="op-secondary" disabled={busy || (!resume && status(staff)!=="Available")} onClick={()=>savePeriod(resume?{action:"resume"}:{reason:"Break",start:new Date().toISOString(),end:new Date(Date.now()+900000).toISOString()})}>{resume?"Resume":"Take break now · 15 min"}</button>
          <button className="op-secondary" onClick={()=>{setShiftTab("Leave");setTimeAway("Leave")}}>Set leave</button>
          <small>Staff availability affects assignments and appointment slots.</small>
          <button className="op-primary" onClick={()=>setShiftTab("Week")}>Edit weekly schedule</button>
        </>}
      </section>;
    }
    return <section className="owner-page">
      <OwnerHeading title="Team" subtitle={barbers.length+" active barbers"} back={()=>setPage("owner-more")}/>
      {salons.length>1 && <SalonSelect salons={salons} value={salonId} onChange={e=>setSalonId(e.target.value)}/>}
      <div className="op-tabs">{["All","Available","Busy"].map(t=><button key={t} aria-pressed={teamFilter===t} onClick={()=>setTeamFilter(t)}>{t}</button>)}</div>
      {feedback}
      {barbers.filter(item=>teamFilter==="All" || status(item)===teamFilter).map(item=>{
        const skills=item.serviceIds||item.skills||[];
        const photo=item.avatar?.startsWith("data:image/webp;base64,")?item.avatar:safeImageSource(item.photoUrl || item.imageUrl);
        return <button className="op-row staff-row" key={item.id} onClick={()=>{setScheduleBarberId(item.id);setPeriods([]);setShiftTab("Today");change("schedule")}}>
          {item.photoId?<PrivatePhoto id={item.photoId}/>:photo?<img src={photo} alt=""/>:<i>{item.name.slice(0,1).toUpperCase()}</i>}
          <span>{item.name}<small>{skills.length?services.filter(s=>skills.includes(s.id)).map(s=>s.name).join(", ")||"No active skills":"All services"}</small>
          <em className={teamAvailability[item.id]}>{status(item)}</em></span><b>›</b>
        </button>;
      })}
      {user.role==="owner" && <button className="op-primary" disabled={!salonId} onClick={()=>change("add")}>+ Add barber</button>}
    </section>;
  }

  if (page === "owner-policy") {
    return (
      <section className="workspace narrow-workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Scheduling rules</p><h1>Queue policy</h1><p>Configure the existing server-side hybrid scheduling policy.</p></div><SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} /></div>
        {salon?.branchId ? <EmptyState title="Salon-wide policy is restricted">Your membership is limited to one branch. Ask a salon owner to update the shared scheduling policy.</EmptyState> :
          policyError ? <Feedback error={policyError} /> : !policy ? <div className="loading-inline">Loading current policy…</div> :
            <Card><form className="stack-form" onSubmit={savePolicy}>
              <SelectField label="Queue policy" name="type" value={policy.type} onChange={(event) => setPolicy({ ...policy, type: event.target.value })}>
                <option value="hybrid">Hybrid — appointments and walk-ins</option>
                <option value="fair">Fair — first eligible visit</option>
                <option value="appointment_priority">Appointment priority</option>
              </SelectField>
              <Field label="Appointment protection (minutes)" name="appointmentProtectedMinutes" type="number" min="0" value={policy.appointmentProtectedMinutes} onChange={(event) => setPolicy({ ...policy, appointmentProtectedMinutes: event.target.value })} required />
              <Field label="Appointment grace (minutes)" name="graceMinutes" type="number" min="0" value={policy.graceMinutes} onChange={(event) => setPolicy({ ...policy, graceMinutes: event.target.value })} required />
              <Field label="Late-arrival window (minutes)" name="lateMinutes" type="number" min="0" value={policy.lateMinutes} onChange={(event) => setPolicy({ ...policy, lateMinutes: event.target.value })} required />
              <Field label="Appointment priority window (minutes)" name="appointmentPriorityMinutes" type="number" min="0" value={policy.appointmentPriorityMinutes} onChange={(event) => setPolicy({ ...policy, appointmentPriorityMinutes: event.target.value })} required />
              <button className="button" type="submit" disabled={busy}>{busy ? "Saving…" : "Save scheduling policy"}</button>
            </form><Feedback error={error} success={success} /></Card>}
      </section>
    );
  }

  if (page === "owner-reports") {
    const completedVisits = scopedVisits.filter(inDashboardBranch)
      .filter((visit) => visit.status === "completed")
      .sort((left, right) => Number(right.id === paymentVisitId) - Number(left.id === paymentVisitId) || new Date(right.updatedAt || right.createdAt) - new Date(left.updatedAt || left.createdAt));
    const scopedPayments = (data.payments || []).filter((payment) =>
      readField(payment, "salonId", "salon_id") === salonId
      && inDashboardBranch(payment));
    const paymentsByVisit = new Map((data.payments || [])
      .filter((payment) => payment.visitId || payment.visit_id)
      .map((payment) => [payment.visitId || payment.visit_id, payment]));
    const reportTotal = scopedPayments
      .filter((payment) => payment.status === "paid")
      .reduce((total, payment) => total + Number(payment.amount ?? payment.amountInr ?? 0), 0);
    const noShows = scopedVisits.filter(inDashboardBranch).filter((visit) => visit.status === "no_show").length;
    const averageWait = scopedVisits.filter(inDashboardBranch)
      .filter((visit) => visit.estimatedWaitMinutes !== undefined)
      .reduce((sum, visit, _index, values) => sum + Number(visit.estimatedWaitMinutes) / values.length, 0);
    const ownerSubscriptions = (data.subscriptions || []).filter((subscription) =>
      readField(subscription, "salonId", "salon_id") === salonId);
    const paymentMethods = ["cash", "upi"].map((method) => ({
      method,
      count: scopedPayments.filter((payment) => payment.status === "paid" && (payment.method || payment.paymentMethod) === method).length,
      total: scopedPayments.filter((payment) => payment.status === "paid" && (payment.method || payment.paymentMethod) === method)
        .reduce((total, payment) => total + Number(payment.amount ?? payment.amountInr ?? 0), 0),
    }));
    const branchPicker=branches.length>1 && <SelectField label="Branch" value={selectedBranchId} onChange={e=>setSelectedBranchId(e.target.value)}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</SelectField>;
    const receipt=completedVisits.find(v=>v.id===paymentVisitId);
    const records = ownerPaymentSettings ? ownerPaymentRecords.filter(inDashboardBranch) : scopedPayments;
    const dueAmount = receipt && outstanding(receipt,records,services);
    if(receipt && !ownerBillingLoading && (dueAmount!==0 || !paymentsByVisit.has(receipt.id))){
      const ids=receipt.serviceIds?.length?receipt.serviceIds:[receipt.serviceId].filter(Boolean);
      const estimate=dueAmount??"";
      const balanceOnly=records.some(p=>p.visitId===receipt.id && p.status==="paid");
      return <form className="owner-page tail-page" onSubmit={e=>recordVisitPayment(e,receipt)}>
        <OwnerHeading title="Record payment" subtitle={visitReference(receipt)+" · "+(receipt.customer||receipt.customerName||"Guest")} back={()=>{if(!busy)setPaymentVisitId("");}}/>
        <div className="tail-hero"><label>Amount received (₹)<input name="amount" required type="number" inputMode="decimal" defaultValue={estimate} readOnly={balanceOnly} min="0.01" max="9999999999.99" step="0.01"/></label>
          <small><ServiceName serviceIds={ids} services={services}/> · Completed</small></div>
        <h2>Choose payment method</h2>
        {[["cash","Cash","Record cash received"],["upi","UPI","Record external payment"]].map(([key,title,description])=>
          <button type="button" className="op-row" key={key} aria-pressed={receiptMethod===key} onClick={()=>chooseReceipt(key)}><span>{title}<small>{description}</small></span><b>{receiptMethod===key?"✓":"Select"}</b></button>)}
        <small>Check the amount and confirm only after receipt. This records a payment without charging the customer.</small>
        <Feedback error={error}/><button className="op-primary" disabled={busy||!receiptMethod}>{busy?"Saving…":"Confirm payment"}</button>
      </form>;
    }
    const feedback=<Feedback error={error} success={success}/>;
    if(ownerReportTab==="settings") return ownerPaymentSettings ?
      <PaymentSettings key={salonId} settings={ownerPaymentSettings} save={saveOwnerPaymentSettings}
        busy={busy} feedback={feedback} back={()=>setOwnerReportTab("overview")}/> :
      <section className="bill-page">{feedback}<button onClick={()=>setOwnerReportTab("overview")}>Back to payments</button></section>;
    if(ownerReportTab==="subscription") return <Subscription current={ownerSubscriptionData.subscription || ownerSubscriptions[0]}
      transactions={ownerSubscriptionData.transactions||[]} plans={ownerSubscriptionPlans} receiptId={subscriptionReceipt}
      dashboard={()=>setPage("owner-home")} help={()=>setPage("owner-help")} manage={()=>setOwnerReportTab("plan")}
      start={startSubscriptionCheckout} busy={busy||ownerBillingLoading||Boolean(ownerPendingPaymentOrder)||Boolean(pendingRecurringSubscription)}
      feedback={feedback} back={()=>setPage("owner-more")}/>;
    if(["overview","ledger"].includes(ownerReportTab)){
      const start=financeRange==="Today"?dashboardToday:financeRange==="Month"?dashboardToday.slice(0,8)+"01":
        dateOffset(dashboardToday,-((new Date(dashboardToday+"T00:00:00Z").getUTCDay()+6)%7));
      return <Collections records={records} visits={scopedVisits.filter(inDashboardBranch)} services={data.services}
        reference={visitReference} collect={id=>{chooseReceipt("");setPaymentVisitId(id);window.scrollTo(0,0);}}
        range={financeRange} changeRange={setFinanceRange} day={dashboardToday} start={start} branch={branchPicker}
        open={setOwnerReportTab} feedback={feedback} loading={ownerBillingLoading||dataLoading||branchesLoading}
        ledger={ownerReportTab==="ledger"} back={()=>ownerReportTab==="ledger"?setOwnerReportTab("overview"):setPage("owner-more")}/>;
    }
    return (
      <section className="workspace owner-finance-workspace">
        <OwnerHeading title="Finance" subtitle={(dashboardBranch?.name||salon?.name||"Branch")+" · All dates"} back={()=>setOwnerReportTab("overview")}/>
        {branchPicker}
        <Feedback error={error} success={success} />
        <div className="owner-finance-tabs" role="tablist" aria-label="Finance views">
          {[
            ["reports", "Reports"],
            ["transactions", "Transactions"],
            ["plan", "Plan"]
          ].map(([id, label]) => (
            <button type="button" role="tab" aria-selected={ownerReportTab === id} className={ownerReportTab === id ? "selected" : ""} key={id} onClick={() => setOwnerReportTab(id)}>{label}</button>
          ))}
        </div>
        {ownerReportTab === "reports" ? (
          <>
            <div className="owner-report-summary">
              <Card className="owner-report-primary"><span>Collected</span><strong>{formatCurrency(reportTotal)}</strong><small>{scopedPayments.filter((payment) => payment.status === "paid").length} recorded paid entries</small></Card>
              <Card><span>Completed visits</span><strong>{completedVisits.length}</strong><small>Server records</small></Card>
              <Card><span>Average wait</span><strong>{averageWait ? `${Math.round(averageWait)} min` : "Unavailable"}</strong><small>API estimates only</small></Card>
              <Card><span>No-show</span><strong>{scopedVisits.filter(inDashboardBranch).length ? `${Math.round(noShows / scopedVisits.filter(inDashboardBranch).length * 100)}%` : "Unavailable"}</strong><small>{noShows} no-show records</small></Card>
            </div>
            <Card className="owner-method-report">
              <h2>Recorded payment methods</h2>
              {paymentMethods.map((item) => (
                <div key={item.method}><span>{item.method.toUpperCase()}</span><strong>{formatCurrency(item.total)}</strong><small>{item.count} entries</small></div>
              ))}
            </Card>
            <p className="privacy-note">Recorded salon receipts are not platform subscription payments. See settlement history for online collections.</p>
            <button type="button" className="owner-finance-export" onClick={() => {
              const header = ["Visit ID", "Amount", "Method", "Status", "Recorded at"];
              const rows = scopedPayments.map((payment) => [
                payment.visitId || payment.visit_id || "",
                payment.amount ?? payment.amountInr ?? "",
                payment.method || payment.paymentMethod || "",
                payment.status || "",
                payment.createdAt || payment.created_at || "",
              ]);
              const csv = [header, ...rows].map((row) => row.map((value) => `"${String(value).replaceAll("\"", "\"\"")}"`).join(",")).join("\n");
              const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
              const anchor = document.createElement("a");
              anchor.href = url;
              anchor.download = `trimtime-finance-${calendarDate}.csv`;
              anchor.click();
              URL.revokeObjectURL(url);
            }}>Export report <span aria-hidden="true">→</span></button>
          </>
        ) : ownerReportTab === "transactions" ? (
          dataLoading ? <div className="loading-inline" role="status">Loading completed visits and payment records…</div>
            : completedVisits.length === 0 ? <EmptyState title="No completed visits">Completed visits eligible for payment recording will appear here.</EmptyState>
              : <div className="visit-list">{completedVisits.map((visit) => {
                const payment = outstanding(visit,records,services)>0 ? null : paymentsByVisit.get(visit.id);
                return (
                  <Card className="payment-card" key={visit.id}>
                    <div className="visit-title">
                      <div><p className="eyebrow">{formatDate(visit.updatedAt || visit.createdAt)}</p><h2>{visit.customer || visit.customerName || "Guest customer"}</h2></div>
                      <StatusPill status={payment?.status || "unpaid"} />
                    </div>
                    <p className="muted"><ServiceName serviceIds={visit.serviceIds} serviceId={visit.serviceId} services={services} /></p>
                    {payment ? <p className="inline-note">Recorded {checkoutPrice(payment.amount ?? payment.amountInr)} by {(payment.method || payment.paymentMethod || "provider").toUpperCase()} · {formatDate(payment.createdAt)}</p>
                      : <button className="button" onClick={()=>{chooseReceipt("");setPaymentVisitId(visit.id);window.scrollTo(0,0);}}>Record payment</button>}
                  </Card>
                );
              })}</div>
        ) : (
          <div className="owner-plan-list">
            <Card className="owner-plan-card">
              <p className="eyebrow">Current salon subscription</p>
              {ownerBillingLoading ? <p role="status">Loading subscription details…</p>
                : ownerSubscriptionData.subscription ? <>
                  <h2>{ownerSubscriptionData.subscription.planName || ownerSubscriptionData.subscription.plan_name || "Plan"}</h2>
                  <StatusPill status={ownerSubscriptionData.subscription.status || "pending"} />
                  <p>{ownerSubscriptionData.subscription.endsAt
                    ? `${ownerSubscriptionData.subscription.cancelAtCycleEnd || ownerSubscriptionData.subscription.cancel_at_cycle_end
                      ? "Scheduled to end" : ownerSubscriptionData.subscription.autoRenew || ownerSubscriptionData.subscription.auto_renew
                        ? "Current billing period ends" : "Expires"} ${formatDate(ownerSubscriptionData.subscription.endsAt)}`
                    : "No auto-renewal is enabled."}</p>
                  {(ownerSubscriptionData.subscription.autoRenew || ownerSubscriptionData.subscription.auto_renew) && (
                    <div className="pending-payment-actions">
                      <button type="button" className="button button-quiet" disabled={busy}
                        onClick={() => void cancelOwnerRecurringSubscription(true)}>
                        Stop renewal at period end
                      </button>
                      <button type="button" className="button button-quiet" disabled={busy}
                        onClick={() => void cancelOwnerRecurringSubscription(false)}>
                        Cancel immediately
                      </button>
                    </div>
                  )}
                </> : ownerSubscriptions.length ? ownerSubscriptions.map((subscription) => (
                  <div key={subscription.id}>
                    <h2>{subscription.plan || subscription.planName || "Recorded plan"}</h2>
                    <StatusPill status={subscription.status || "recorded"} />
                    <p>{subscription.expiresAt ? `Recorded expiry ${formatDate(subscription.expiresAt)}` : "No expiry was returned."}</p>
                  </div>
                )) : <p>No subscription is active for this salon.</p>}
              {ownerSubscriptionData.transactions?.length > 0 && (
                <div className="owner-subscription-history">
                  <h3>Subscription payment history</h3>
                  {ownerSubscriptionData.transactions.map((transaction) => (
                    <p key={transaction.id}>
                      {formatCurrency(Number(transaction.amountPaise || transaction.amount_paise || 0) / 100)}
                      {" · "}{transaction.status}{" · "}{formatDate(transaction.createdAt || transaction.created_at)}
                    </p>
                  ))}
                </div>
              )}
              {pendingRecurringSubscription && (
                <div className="pending-payment-actions">
                  <p>Recurring subscription status needs provider reconciliation.</p>
                  <button type="button" className="button button-primary" disabled={busy}
                    onClick={() => void reconcileOwnerRecurringSubscription(pendingRecurringSubscription)}>
                    Reconcile Test Mode subscription
                  </button>
                </div>
              )}
              <p className="privacy-note">Test Mode only. Recurring billing is optional and requires separate, explicit owner consent. Subscription enforcement remains disabled.</p>
            </Card>
            <Card className="owner-plan-card">
              <p className="eyebrow">Razorpay Route · Test Mode</p>
              <button className="op-secondary" onClick={()=>setOwnerReportTab("settings")}>Payment settings</button>
            </Card>
            <Card className="owner-plan-card">
              <p className="eyebrow">Available plans</p>
              {ownerSubscriptionPlans.length ? ownerSubscriptionPlans.map((plan) => (
                <div className="owner-plan-option" key={plan.id}>
                  <div><h3>{plan.name}</h3><p>{(plan.betaAvailable || Number(plan.pricePaise || plan.price_paise || 0) === 0)
                    ? "Beta access"
                    : `${formatCurrency(Number(plan.pricePaise || plan.price_paise) / 100)} / ${plan.billingInterval || plan.billing_interval}`}</p></div>
                <div className="owner-plan-actions">
                  <button type="button" className="button" disabled={busy || Boolean(ownerPendingPaymentOrder)
                    || Boolean(ownerSubscriptionData.subscription?.autoRenew || ownerSubscriptionData.subscription?.auto_renew)}
                    onClick={() => void startSubscriptionCheckout(plan)}>
                    {(plan.betaAvailable || Number(plan.pricePaise || plan.price_paise || 0) === 0) ? "Activate beta" : "Pay once in Test Mode"}
                  </button>
                  {(plan.recurringEnabled || plan.recurring_enabled) && (
                    <>
                      <label className="recurring-consent">
                        <input type="checkbox" checked={recurringConsent[plan.id] === true}
                          onChange={(event) => setRecurringConsent((current) => ({
                            ...current, [plan.id]: event.target.checked,
                          }))} />
                        I authorize automatic {plan.billingInterval || plan.billing_interval} billing for this plan. I can cancel renewal.
                      </label>
                      <button type="button" className="button button-secondary"
                        disabled={busy || !recurringConsent[plan.id] || Boolean(ownerPendingPaymentOrder)
                          || Boolean(ownerSubscriptionData.subscription?.autoRenew || ownerSubscriptionData.subscription?.auto_renew)}
                        onClick={() => void startRecurringSubscriptionCheckout(plan)}>
                        Authorize recurring billing in Test Mode
                      </button>
                    </>
                  )}
                </div>
                </div>
              )) : <p>{ownerBillingLoading ? "Loading plans…" : "No active subscription plans are configured."}</p>}
              {ownerPendingPaymentOrder?.purpose === "subscription" && (
                <div className="pending-payment-actions">
                  <button type="button" className="button button-primary" disabled={busy} onClick={retryOwnerSubscriptionOrder}>Retry Test Mode payment</button>
                  <button type="button" className="button button-quiet" disabled={busy} onClick={async () => {
                    setBusy(true);
                    try {
                      const cancelled = await request(`/api/payments/${ownerPendingPaymentOrder.id}/cancel`, { method: "POST" });
                      if (cancelled.cancelled) {
                        setOwnerPendingPaymentOrder(null);
                        setSuccess("Unpaid subscription order cancelled.");
                      } else setError("This payment has already been captured; verify subscription status.");
                    } catch (cancelError) {
                      setError(cancelError.message);
                    } finally {
                      setBusy(false);
                    }
                  }}>Cancel unpaid order</button>
                </div>
              )}
            </Card>
            <Card className="owner-plan-card">
              <p className="eyebrow">Recent salon payments</p>
              {ownerPaymentRecords.length ? ownerPaymentRecords.slice(0, 20).map((payment) => (
                <div className="owner-plan-option" key={payment.id}>
                  <div className="owner-payment-record">
                    <div><strong>{formatCurrency(Number(payment.amountInr || payment.amount_inr || 0))}</strong>
                      <p>{payment.paymentType || payment.payment_type || payment.paymentMethod || "Payment"} · {formatDate(payment.createdAt || payment.created_at)}</p></div>
                    <StatusPill status={payment.status || "recorded"} />
                    {payment.status === "paid" && (payment.paymentMethod || payment.payment_method) === "razorpay" && (
                      <form className="inline-form owner-refund-form" onSubmit={async (event) => {
                        event.preventDefault();
                        const amount = Number(new FormData(event.currentTarget).get("refundAmount"));
                        const amountPaise = Math.round(amount * 100);
                        if (!Number.isSafeInteger(amountPaise) || amountPaise < 1) {
                          setError("Enter a valid refund amount in rupees.");
                          return;
                        }
                        setBusy(true);
                        setError("");
                        try {
                          const result = await request(`/api/payments/${payment.id}/refund`, {
                            method: "POST",
                            headers: { "Idempotency-Key": window.crypto.randomUUID() },
                            body: JSON.stringify({ amountPaise }),
                          });
                          setSuccess(`Refund request ${result.status}. Razorpay will report the final outcome by webhook.`);
                          await refreshOwnerBilling();
                        } catch (refundError) {
                          setError(refundError.message);
                        } finally {
                          setBusy(false);
                        }
                      }}>
                        <label>Refund (₹)
                          <input name="refundAmount" type="number" min="0.01" step="0.01"
                            max={Number(payment.amountInr || payment.amount_inr || 0)} required />
                        </label>
                        <button type="submit" className="button button-quiet" disabled={busy}>Request Test Mode refund</button>
                      </form>
                    )}
                  </div>
                </div>
              )) : <p>{ownerBillingLoading ? "Loading payment history…" : "No provider-backed payments recorded."}</p>}
            </Card>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="workspace">
      <div className="page-intro compact-intro"><div><p className="eyebrow">Reporting</p><h1>Business reports</h1><p>We won't estimate or invent business metrics.</p></div></div>
      <EmptyState title="Revenue reports API not available">Payment records are available in this workspace; revenue analytics are not exposed by the current API.</EmptyState>
    </section>
  );
}

function OwnerVisitDetails({record,delay,call,canCall,visit, reference, source, services, barbers, contact, payment,
  busy, error, success, onBack, onCheckIn, onAssign, onUpdate, onExtend, onAddService}) {
  const confirmation = useRef(null);
  const [intent, setIntent] = useState(null);
  const [edit, setEdit] = useState("");
  function confirmChange(next) {
    setIntent({ next, status: visit.status });
    confirmation.current.showModal();
  }
  const [choice, setChoice] = useState("");
  const [availability, setAvailability] = useState({});
  const pending = useRef(false);
  const {status} = visit;
  const arrival = ["requested","on_the_way"].includes(status);
  const waiting = ["checked_in","waiting"].includes(status);
  const active = ["serving","paused"].includes(status);
  const ids = visit.serviceIds || (visit.serviceId ? [visit.serviceId] : []);
  const assigned = barbers.find(item => item.id === visit.assignedBarberId);
  const compatible = (item,id) => {
    const skills = item?.serviceIds || item?.skills || [];
    return !skills.length || skills.includes(id);
  };
  const staff = barbers.filter(item => !item.branchId || !visit.branchId || item.branchId === visit.branchId);
  const staffKey = staff.map(item => item.id).join(",");
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    async function check() {
      if(document.hidden || !navigator.onLine)return;
      const results = await Promise.all(staff.map(async item => {
        try {
          const result = await request("/api/engine/barbers/" + encodeURIComponent(item.id) + "/availability-now");
          return [item.id, result.status];
        } catch { return [item.id, "unknown"]; }
      }));
      if (current) setAvailability(Object.fromEntries(results));
    }
    check();
    const timer = setInterval(check, 15000);
    return () => { current = false; clearInterval(timer); };
  }, [waiting,staffKey,error]);
  const canAssign = item => availability[item.id] === "free" && ids.every(id => compatible(item,id));
  const selected = staff.find(item => item.id === choice && canAssign(item)) || staff.find(canAssign);
  const extras = services.filter(item => !ids.includes(item.id) && compatible(assigned,item.id)
    && (!item.branchId || item.branchId === visit.branchId));
  const received = visit.checkedInAt || (visit.physicalCheckedIn && visit.channel !== "appointment" && visit.createdAt);
  const time = received && new Date(received).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",hour12:true,timeZone:"Asia/Kolkata"});
  const title = arrival ? "Check in" : waiting ? "Assign & mark ready" :
    status === "assigned" ? "Start service" : status === "paused" ? "Resume service" : "Complete visit";
  async function perform(action) {
    if (busy || pending.current) return;
    pending.current = true;
    try { await action(); } finally { pending.current = false; }
  }
  function proceed() {
    if (arrival) return perform(() => onCheckIn(visit));
    if (waiting) return selected && perform(() => onAssign(visit,selected.id));
    if (status === "serving") return confirmChange("completed");
    if (status === "paused" || status === "assigned") return perform(() => onUpdate(visit,"serving"));
  }
  if (status === "serving") return (
    <section className="owner-visit owner-timer">
      <header>
        <button aria-label="Back to queue" disabled={busy} onClick={onBack}>
          <svg width="16" height="22" viewBox="0 0 16 22" aria-hidden="true"><path d="M12 4 5 11l7 7" fill="none" stroke="currentColor" strokeWidth="3.5"/></svg>
        </button>
        <div><h1>Service in progress</h1><small>{reference} · {visit.customer || visit.customerName || "Guest"}</small></div>
      </header>
      <ServiceTimer visit={visit} services={services} ownerDisplay/>
      <div className="ov-card ov-line">
        <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="8" cy="7" r="3"/><circle cx="17" cy="8" r="2.5"/><path d="M2 20v-3a6 5 0 0 1 12 0v3ZM16 13a5 4 0 0 1 6 4v3h-5"/></svg>
        <div>Barber: {assigned?.name || "Unassigned"}{visit.chairNumber != null && <small>Chair {visit.chairNumber}</small>}</div>
      </div>
      <button className="timer-edit" disabled={busy} aria-expanded={edit==="time"} onClick={()=>setEdit(edit==="time"?"":"time")}>+ Extend time</button>
      {edit==="time" && <form className="timer-fields" onSubmit={event=>{
        event.preventDefault();
        const value = Number(event.currentTarget.elements.minutes.value);
        perform(()=>onExtend(visit,value));
        setEdit("");
      }}>
        <Field name="minutes" type="number" min="1" step="1" required label="Extra minutes"/>
        <button className="button" disabled={busy}>Add time</button>
      </form>}
      <button className="timer-edit" disabled={busy} aria-expanded={edit==="service"} onClick={()=>setEdit(edit==="service"?"":"service")}>+ Add service</button>
      {edit==="service" && (extras.length ? <form className="timer-fields" onSubmit={event=>{
        event.preventDefault();
        const id = event.currentTarget.elements.extra.value;
        perform(()=>onAddService(visit,id));
        setEdit("");
      }}>
        <SelectField label="Service" name="extra" required defaultValue="">
          <option value="">Choose service</option>
          {extras.map(item=><option key={item.id} value={item.id}>{item.name} · {formatCurrency(item.priceInr ?? item.price)}</option>)}
        </SelectField>
        <button className="button" disabled={busy}>Add</button>
      </form> : <small>No additional compatible services.</small>)}
      <small className="timer-info">Changes update the queue estimate and appointment protection.</small>
      <details>
        <summary>More actions</summary>
        <button className="button button-secondary" disabled={busy} onClick={()=>perform(()=>onUpdate(visit,"paused"))}>Pause service</button>
        <button className="ov-cancel" disabled={busy} onClick={()=>confirmChange("cancelled")}>Cancel visit</button>
        {contact && <a href={"tel:+91"+contact}>Call guest</a>}
      </details>
      <Feedback error={error} success={success}/>
      <dialog ref={confirmation} className="ov-confirm">
        <h3>Cancel visit?</h3><p>This removes the visit from the live queue.</p>
        <button className="button button-quiet" onClick={()=>confirmation.current.close()}>Keep visit</button>
        <button className="button" disabled={busy} onClick={()=>{confirmation.current.close();perform(()=>onUpdate(visit,"cancelled"));}}>Cancel visit</button>
      </dialog>
      <button className="ov-primary" disabled={busy} onClick={()=>perform(()=>onUpdate(visit,"completed"))}>{busy ? "Saving…" : "Complete service"}</button>
    </section>
  );
  return (
    <section className="owner-visit lf-details">
      <header>
        <button aria-label="Back to queue" onClick={onBack}>
          <svg width="16" height="22" viewBox="0 0 16 22" aria-hidden="true"><path d="M12 4 5 11l7 7" fill="none" stroke="currentColor" strokeWidth="3.5"/></svg>
        </button>
        <h1>Visit details</h1>
      </header>
      <div className="ov-card ov-person lf-person"><strong>{reference}</strong><small>{source} · Joined {queueClock(visit.createdAt)}</small>
        <h2>{visit.customer || visit.customerName || "Guest"}</h2>
        <span className={"queue-badge " + (active || status === "assigned" ? "ready" : "")}>
          {({assigned:"Ready",serving:"Active",paused:"Paused",on_the_way:"On the way",requested:"Requested"})[status] || (visit.delayedAt?"Delayed":visit.calledAt?"Called":status==="checked_in"?"Arrived":status.replaceAll("_"," "))}
        </span>
        {time && <small>Arrived at {time}</small>}
        {!time && visit.appointmentAt && <small>{formatAppointmentSummary(visit.appointmentAt)}</small>}
        {contact && <a href={"tel:+91"+contact}>Call guest</a>}
      </div>
      <h3>Services</h3>
      {ids.map(id => {
        const item = visit.serviceSnapshot?.find(s=>s.id===id) || services.find(service => service.id === id);
        return <div key={id} className="ov-card ov-line">
          <div>{item?.name || "Service unavailable"}{item && <small>{item.durationMinutes ?? item.duration} min</small>}</div>
          {item && <span>{formatCurrency(item.priceInr ?? item.price)}</span>}
        </div>;
      })}
      {waiting && <>
        <h3>Assign barber</h3>
        {!staff.length && <small>No active barbers at this location.</small>}
        <select aria-label="Assign barber" disabled={busy} value={selected?.id||""} onChange={e=>setChoice(e.target.value)}>
          {!selected&&<option value="">No available barber</option>}
          {staff.map(item=><option key={item.id} value={item.id} disabled={!canAssign(item)}>{item.name} — {canAssign(item)?"Available":availability[item.id]==="free"?"Service unsupported":availability[item.id]||"Checking"}</option>)}
        </select>
      </>}
      {!waiting && assigned && <div className="ov-card">Assigned to {assigned.name}</div>}
      {active && <ServiceTimer visit={visit} services={services}/>}
      {waiting && visit.estimatedWaitMinutes != null && <p className="ov-wait">Estimated start {queueClock(Date.now()+visit.estimatedWaitMinutes*60000)} · {visit.estimatedWaitMinutes} min wait</p>}
      <details>
        <summary>More actions</summary>
        {(active || status === "assigned") && <VisitAdjustments visit={visit} services={extras} busy={busy}
          onExtend={(v,n)=>perform(()=>onExtend(v,n))} onAddService={(v,id)=>perform(()=>onAddService(v,id))}/>}
        {status === "serving" && <button className="button button-secondary" disabled={busy} onClick={()=>perform(()=>onUpdate(visit,"paused"))}>Pause service</button>}
        <p>Total {formatCurrency(visit.offerPriceInr ?? (visit.serviceSnapshot?.length?visit.serviceSnapshot:services).filter(item=>ids.includes(item.id)).reduce((sum,item)=>sum+Number(item.priceInr ?? item.price),0))} · {payment?.status === "paid" ? "Paid" : "Payment due at salon"}</p>
        <button className="ov-cancel" disabled={busy} onClick={()=>{
          confirmChange("cancelled");
        }}>Cancel visit</button>
      </details>
      <Feedback error={error} success={success}/>
      <dialog className="ov-confirm" ref={confirmation} aria-labelledby="ov-confirm-title">
        <h3 id="ov-confirm-title">{intent?.next === "completed" ? "Complete visit?" : "Cancel visit?"}</h3>
        <p>{intent?.status !== status ? "Visit changed. Review its current status first." : "This removes the visit from the live queue."}</p>
        <button className="button button-quiet" onClick={() => confirmation.current.close()}>Keep visit</button>
        <button className="button" disabled={busy || intent?.status !== status} onClick={() => {
          confirmation.current.close();
          perform(() => onUpdate(visit,intent.next));
        }}>{intent?.next === "completed" ? "Complete visit" : "Cancel visit"}</button>
      </dialog>
      {canCall&&<button className="lf-call" disabled={busy} onClick={call}>Call customer</button>}
      {(arrival||waiting||status==="assigned")&&<div className="ov-line">
        {!visit.delayedAt&&<button className="op-link" disabled={busy} onClick={delay}>Mark delayed</button>}
        <button className="ov-cancel" disabled={busy} onClick={()=>confirmChange("cancelled")}>Cancel token</button>
        <button className="op-link" disabled={busy||!!visit.appointmentId} title={visit.appointmentId?"Unclaimed appointments close automatically":undefined} onClick={()=>window.confirm("Mark this visit as a no-show?")&&onUpdate(visit,"no_show")}>No-show</button>
      </div>}
      {status==="completed"?<button className="ov-primary" onClick={payment?onBack:record}>{payment?"Back to queue":"Record payment"}</button>:!(canCall&&!selected)&&<button className="ov-primary" disabled={busy || (waiting && !selected)} onClick={proceed}>{busy ? "Saving…" : title}</button>}
    </section>
  );
}

function VisitAdjustments({ visit, services, busy, onExtend, onAddService }) {
  const [minutes, setMinutes] = useState("15");
  const [serviceId, setServiceId] = useState("");
  return (
    <div className="visit-adjustments">
      <form className="small-action-form" onSubmit={(event) => { event.preventDefault(); void onExtend(visit, minutes); }}>
        <label><span>Extend (min)</span><input type="number" min="1" value={minutes} onChange={(event) => setMinutes(event.target.value)} /></label>
        <button className="button button-quiet" disabled={busy}>Add time</button>
      </form>
      {services.length > 0 && <form className="small-action-form" onSubmit={(event) => { event.preventDefault(); void onAddService(visit, serviceId); }}>
        <label><span>Add service</span><select value={serviceId} onChange={(event) => setServiceId(event.target.value)}><option value="">Choose service</option>{services.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <button className="button button-quiet" disabled={busy || !serviceId}>Add</button>
      </form>}
    </div>
  );
}

function ServiceTimer({ visit, services, ownerDisplay = false }) {
  const [now, setNow] = useState(() => Date.now());
  const startedAt = readField(visit, "startedAt", "started_at");
  const status = visit.status;

  useEffect(() => {
    if (status !== "serving" || !startedAt) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [status, startedAt]);

  const serviceIds = visit.serviceIds || (visit.serviceId ? [visit.serviceId] : []);
  const selectedServices = visit.serviceSnapshot?.length?visit.serviceSnapshot:services.filter((service) => serviceIds.includes(service.id));
  const serviceMinutes = selectedServices.reduce((total, service) =>
    total + Number(service.duration ?? service.durationMinutes ?? 0), 0);
  const durationMinutes = serviceMinutes
    || Number(readField(visit, "durationMinutes", "duration_minutes") || 0);
  const extensionMinutes = Number(readField(visit, "durationExtensionMinutes", "duration_extension_minutes") || 0);
  const plannedMinutes = durationMinutes + extensionMinutes;
  const elapsedSeconds = startedAt
    ? Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000))
    : 0;
  const remainingSeconds = Math.max(0, plannedMinutes * 60 - elapsedSeconds);
  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;
  const elapsed = [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");

  if (ownerDisplay) {
    const validStart = startedAt && Number.isFinite(elapsedSeconds);
    const estimate = Number(visit.serviceMinutes ?? plannedMinutes);
    return <div className="timer-face">
      <b><ServiceName serviceIds={serviceIds} services={services}/></b>
      <strong role="timer">{validStart ? hours ? elapsed : elapsed.slice(3) : "—"}</strong>
      <small>{validStart ? "Elapsed time" : "Start time unavailable"}</small>
      {estimate > 0 && validStart && <progress aria-label="Service progress" value={Math.min(elapsedSeconds,estimate*60)} max={estimate*60}/>}
      <small>{estimate > 0 ? estimate + "-minute service" : "Duration unavailable"}</small>
    </div>;
  }

  if (status === "paused") {
    return (
      <div className="service-timer-card is-paused">
        <span>PAUSED</span>
        <strong>Timer paused</strong>
        <p>Elapsed time is not recorded while the visit is paused.</p>
      </div>
    );
  }

  if (status !== "serving") {
    return (
      <div className="service-timer-card is-ready">
        <span>READY TO START</span>
        <strong>{plannedMinutes ? `${plannedMinutes} min` : "Duration unavailable"}</strong>
        <p>{startedAt ? `Server start recorded ${formatDate(startedAt)}` : "The server has not recorded a service start."}</p>
      </div>
    );
  }

  if (!startedAt) {
    return (
      <div className="service-timer-card is-ready">
        <span>IN SERVICE</span>
        <strong>Timer unavailable</strong>
        <p>The server did not record a service start.</p>
      </div>
    );
  }

  return (
    <div className="service-timer-card">
      <span>IN SERVICE</span>
      <strong>{elapsed}</strong>
      <p>{plannedMinutes
        ? remainingSeconds > 0
          ? `${Math.ceil(remainingSeconds / 60)} min estimate left`
          : "Planned duration exceeded"
        : "Duration unavailable"}</p>
    </div>
  );
}

function VisitOperationsSheet({ visit, services, barbers, payment, busy, onClose, onExtend, onAddService, onComplete, role = "owner" }) {
  const serviceIds = visit.serviceIds || (visit.serviceId ? [visit.serviceId] : []);
  const selectedServices = visit.serviceSnapshot?.length?visit.serviceSnapshot:services.filter((service) => serviceIds.includes(service.id));
  const totalPrice = selectedServices.reduce((total, service) =>
    total + Number(service.price ?? service.priceInr ?? 0), 0);
  const assignedBarber = barbers.find((barber) => barber.id === visit.assignedBarberId);
  const startedAt = readField(visit, "startedAt", "started_at");
  const title = `Visit ${visit.publicReference || visit.reference || visit.tokenNumber || visit.position || "details"}`;
  const paymentStatus = payment?.status === "paid"
    ? `${checkoutPrice(payment.amount ?? payment.amountInr)} paid · ${(payment.method || payment.paymentMethod || "recorded").toUpperCase()}`
    : "Payment due at salon";

  return (
    <BottomSheet
      title={title}
      className="visit-operation-sheet"
      onClose={onClose}
      headerLeadingAction={<button type="button" className="visit-operation-back" onClick={onClose} aria-label="Back to queue">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5m7 7-7-7 7-7" /></svg>
      </button>}
      headerAction={<span aria-hidden="true" className="visit-operation-header-spacer" />}
    >
      <div className="visit-operation-content">
        <ServiceTimer visit={visit} services={services} />
        <dl className="visit-operation-details">
          <div><dt>Customer</dt><dd>{visit.customer || visit.customerName || "Customer"}</dd></div>
          <div><dt>Assigned barber</dt><dd>{assignedBarber?.name || "Not assigned"}</dd></div>
          <div><dt>Started at</dt><dd>{startedAt ? formatDate(startedAt) : "Not recorded"}</dd></div>
          <div><dt>Services</dt><dd><ServiceName serviceIds={serviceIds} services={services} /></dd></div>
        </dl>
        <section className="visit-operation-actions">
          <h3>Service actions</h3>
          <VisitAdjustments visit={visit} services={services} busy={busy} onExtend={onExtend} onAddService={onAddService} />
          <p className="visit-operation-warning">{role === "barber"
            ? "Request changes only for your assigned visit. Protected appointment windows and billing decisions remain server-controlled."
            : "Recheck protected appointment windows before extending or adding services."}</p>
        </section>
        <dl className="visit-operation-totals">
          <div><dt>Current total</dt><dd>{totalPrice > 0 ? formatCurrency(totalPrice) : "Price not listed"}</dd></div>
          <div><dt>Payment</dt><dd>{paymentStatus}</dd></div>
        </dl>
        <button type="button" className="visit-operation-complete" disabled={busy || !["serving", "paused"].includes(visit.status)} onClick={onComplete}>
          {busy ? "Saving…" : "Complete visit"}<span aria-hidden="true">→</span>
        </button>
      </div>
    </BottomSheet>
  );
}

function BarberWorkspace({ page, data, user, refresh, setPage, signOut, dataLoading }) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [scheduleRows, setScheduleRows] = useState([]);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleError, setScheduleError] = useState("");
  const barber = data.barber;
  const barberId = barber?.id;
  const services = data.services.filter((service) =>
    service.salonId === barber?.salonId && service.active !== false
    && (!barber?.branchId || service.branchId === barber.branchId));

  async function updateVisit(visit, status) {
    setBusyId(visit.id);
    setError("");
    setSuccess("");
    try {
      await request(`/api/engine/visits/${visit.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      setSuccess(`Visit marked ${status.replaceAll("_", " ")}.`);
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  async function checkIn(visit) {
    setBusyId(visit.id);
    setError("");
    setSuccess("");
    try {
      await request(`/api/engine/visits/${visit.id}/check-in`, { method: "POST" });
      setSuccess("Customer checked in.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  async function extendVisit(visit, minutes) {
    setBusyId(visit.id);
    setError("");
    try {
      await request(`/api/engine/visits/${visit.id}/extend`, {
        method: "POST",
        body: JSON.stringify({ minutes: Number(minutes) }),
      });
      setSuccess("Service duration extension recorded.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  async function addService(visit, serviceId) {
    setBusyId(visit.id);
    setError("");
    try {
      await request(`/api/engine/visits/${visit.id}/services`, {
        method: "POST",
        body: JSON.stringify({ serviceIds: [serviceId] }),
      });
      setSuccess("Additional service added.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  async function markUnavailable(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusyId("availability");
    setError("");
    setSuccess("");
    try {
      await request(`/api/engine/barbers/${barberId}/unavailability`, {
        method: "POST",
        body: JSON.stringify({
          start: localDateTimeToIso(form.get("start"), barber?.timezone || "Asia/Kolkata"),
          end: localDateTimeToIso(form.get("end"), barber?.timezone || "Asia/Kolkata"),
          reason: form.get("reason"),
        }),
      });
      setSuccess("Availability change recorded.");
      event.currentTarget.reset();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusyId("");
    }
  }

  useEffect(() => {
    if (page !== "barber-schedule" || !barberId) return undefined;
    let active = true;
    setScheduleLoading(true);
    setScheduleError("");
    request(`/api/engine/barbers/${barberId}/schedule`)
      .then((result) => { if (active) setScheduleRows(Array.isArray(result) ? result : []); })
      .catch((requestError) => {
        if (active) {
          setScheduleRows([]);
          setScheduleError(requestError.message);
        }
      })
      .finally(() => { if (active) setScheduleLoading(false); });
    return () => { active = false; };
  }, [page, barberId]);

  const appointments = data.appointments.filter((appointment) =>
    !["completed", "cancelled", "no_show"].includes(appointment.status));
  const visits = data.visits.filter((visit) => activeVisitStatuses.has(visit.status));
  const selectedVisit = visits.find((visit) => visit.id === selectedVisitId) || null;
  const activeVisits = visits.filter((visit) => ["assigned", "serving", "paused"].includes(visit.status));
  const upcomingAppointments = appointments
    .filter((appointment) => readField(appointment, "startAt", "startsAt"))
    .sort((left, right) => new Date(readField(left, "startAt", "startsAt"))
      - new Date(readField(right, "startAt", "startsAt")));

  if (page === "barber-schedule") {
    const weekdayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const scheduleView = "schedule";
    return (
      <section className="workspace barber-schedule-workspace">
        <div className="barber-schedule-heading">
          <h1>Schedule &amp; account</h1>
          <p>{barber?.name || user?.displayName || "Barber"} · {barber?.branchName || "Assigned branch"}</p>
        </div>
        <div className="barber-schedule-tabs" role="tablist" aria-label="Barber account view">
          <button type="button" role="tab" aria-selected="true" className="selected">Schedule</button>
          <button type="button" role="tab" aria-selected="false" onClick={() => setSignOutConfirmOpen(true)}>Profile</button>
        </div>
        <Feedback error={error || scheduleError} success={success} />
        <ProfilePhoto/>
        <AccountSecurity/>
        <Card className="barber-calendar-card">
          <div className="barber-calendar-title"><strong>December 2026</strong><div><button type="button" aria-label="Previous month">‹</button><button type="button" aria-label="Next month">›</button></div></div>
          <div className="barber-calendar-grid">
            {["M","T","W","T","F","S","S"].map((day, index) => <strong key={`weekday-${index}`}>{day}</strong>)}
            {[7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30].map((day) =>
              <button type="button" className={day === 18 ? "selected" : ""} key={day}>{day}</button>)}
          </div>
        </Card>
        <Card className="barber-personal-schedule">
          <div className="section-kicker">Today</div>
          <h2>Published recurring hours</h2>
          {scheduleLoading ? <div className="loading-inline" role="status">Loading your schedule…</div>
            : scheduleRows.length === 0 ? <EmptyState title="No schedule published">The salon has not published recurring hours for this barber.</EmptyState>
              : <div className="barber-schedule-list">{scheduleRows.map((period, index) => (
                <div key={`${period.weekday}-${index}`}><strong>{weekdayNames[Number(period.weekday)]}</strong><span>{formatScheduleTime(period.startsAt || period.start)} – {formatScheduleTime(period.endsAt || period.end)}</span></div>
              ))}</div>}
        </Card>
        <button type="button" className="barber-request-availability" onClick={() => setSignOutConfirmOpen(true)}>Request availability change <span aria-hidden="true">→</span></button>
        {signOutConfirmOpen && <BottomSheet title="Availability change" onClose={() => setSignOutConfirmOpen(false)}>
          <form className="profile-preference-form" onSubmit={markUnavailable}>
            <p className="inline-note">Submit a server-recorded break or leave request. Existing assigned work and owner-approved schedules are not changed automatically.</p>
            <Field label="Starts" name="start" lang="en-US" type="datetime-local" required />
            <Field label="Ends" name="end" lang="en-US" type="datetime-local" required />
            <Field label="Reason" name="reason" placeholder="Break or leave" />
            <div className="button-row">
              <button type="submit" className="button" disabled={busyId === "availability" || !barberId}>{busyId === "availability" ? "Saving…" : "Submit availability change"}</button>
              <button type="button" className="button button-quiet" onClick={() => setSignOutConfirmOpen(false)}>Cancel</button>
            </div>
          </form>
        </BottomSheet>}
      </section>
    );
  }

  if (page === "barber-service") {
    return (
      <section className="workspace barber-service-workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Active service</p><h1>My service workspace</h1><p>Open an assigned visit to see the server timer and service actions.</p></div></div>
        <Feedback error={error} success={success} />
        {activeVisits.length === 0
          ? <EmptyState title="No active service">Assigned visits will appear here when you start or resume work.</EmptyState>
          : <div className="visit-list">{activeVisits.map((visit) => (
            <Card className="queue-card" key={visit.id}>
              <div className="queue-card-header"><div className="queue-number">{visit.position ?? "—"}</div><div className="queue-identity"><p className="eyebrow">{visit.channel || "visit"}</p><h2>{visit.customer || visit.customerName || "Customer"}</h2><p className="muted"><ServiceName serviceIds={visit.serviceIds} services={data.services} /></p></div><StatusPill status={visit.status} /></div>
              <div className="queue-controls">
                <button type="button" className="button button-secondary" onClick={() => setSelectedVisitId(visit.id)}>Open service</button>
                {visit.status === "serving" && <button type="button" className="button" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "completed")}>Complete visit</button>}
                {visit.status === "serving" && <button type="button" className="button button-quiet" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "paused")}>Pause</button>}
                {visit.status === "paused" && <button type="button" className="button" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "serving")}>Resume service</button>}
              </div>
            </Card>
          ))}</div>}
        {selectedVisit && <VisitOperationsSheet visit={selectedVisit} services={services} barbers={barber ? [barber] : []} payment={data.payments?.find((payment) => (payment.visitId || payment.visit_id) === selectedVisit.id)} busy={busyId === selectedVisit.id} onClose={() => setSelectedVisitId("")} onExtend={extendVisit} onAddService={addService} onComplete={() => updateVisit(selectedVisit, "completed")} role="barber" />}
      </section>
    );
  }

  return (
    <section className="workspace barber-workboard">
      <div className="barber-today-heading">
        <h1>Today</h1>
        <p>{user?.displayName ? user.displayName.split(" ")[0] : barber?.name || "Barber"} · {barber?.branchName || barber?.branchId ? "Authorized branch" : "Branch unavailable"} · <strong>Ready</strong></p>
      </div>
      <Feedback error={error} success={success} />
      {visits.length > 0
        ? <Card className="barber-next-card">
            <span>Your next customer</span>
            <strong>{visits[0].publicReference || visits[0].reference || visits[0].tokenNumber || `T-${visits[0].position || "—"}`} {visits[0].customer || visits[0].customerName || "Customer"}</strong>
            <small><ServiceName serviceIds={visits[0].serviceIds} services={services} /> · {visits[0].status === "assigned" ? "Ready" : visits[0].status.replaceAll("_", " ")}</small>
          </Card>
        : <Card className="barber-next-card"><span>Your next customer</span><strong>No assigned visit</strong><small>Waiting for the salon server</small></Card>}
      <div className="section-heading barber-assigned-heading"><div><h2>Assigned visits</h2></div></div>
      {visits.length === 0
        ? dataLoading ? <div className="loading-inline" role="status">Loading your workboard…</div> : <EmptyState title="No assigned visits">When a visit is assigned to you, it will appear here.</EmptyState>
        : <div className="visit-list">{visits.map((visit) => (
          <Card className="barber-assigned-card" key={visit.id}>
            <button type="button" className="barber-assigned-open" onClick={() => setSelectedVisitId(visit.id)}>
              <span className="barber-visit-token">{visit.publicReference || visit.reference || visit.tokenNumber || `T-${visit.position || "—"}`}</span>
              <span className="barber-visit-copy"><strong>{visit.customer || visit.customerName || "Customer"}</strong><small>{visit.status === "assigned" ? "Ready" : visit.status.replaceAll("_", " ")} · <ServiceName serviceIds={visit.serviceIds} services={data.services} /></small></span>
              <StatusPill status={visit.status === "assigned" ? "Ready" : visit.status === "serving" ? "Active" : visit.status === "paused" ? "Paused" : visit.status} />
            </button>
            <div className="queue-controls barber-assigned-actions">
              {!visit.physicalCheckedIn && <button type="button" className="button button-secondary" disabled={busyId === visit.id} onClick={() => checkIn(visit)}>Check in</button>}
              {["checked_in", "waiting", "assigned", "paused"].includes(visit.status) && <button type="button" className="button" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "serving")}>Start service</button>}
              {visit.status === "serving" && <button type="button" className="button" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "completed")}>Complete visit</button>}
              {visit.status === "serving" && <button type="button" className="button button-quiet" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "paused")}>Pause</button>}
              {visit.status === "paused" && <button type="button" className="button button-secondary" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "serving")}>Resume service</button>}
              <button type="button" className="button button-secondary" onClick={() => setSelectedVisitId(visit.id)}>Open service</button>
            </div>
          </Card>
        ))}</div>}
      <div className="barber-work-actions">
        <button type="button" onClick={() => setPage("barber-service")}>Take break</button>
        <button type="button" onClick={() => setPage("barber-schedule")}>View schedule</button>
      </div>
      {visits.length > 0 && <button type="button" className="barber-open-assigned" onClick={() => setSelectedVisitId(visits[0].id)}>Open assigned visit <span aria-hidden="true">→</span></button>}
      <div className="section-heading"><div><p className="eyebrow">Appointments</p><h2>Upcoming</h2></div></div>
      {upcomingAppointments.length === 0
        ? <EmptyState title="No upcoming appointments">Assigned appointments will appear here.</EmptyState>
        : <div className="visit-list">{upcomingAppointments.slice(0, 5).map((appointment) => (
          <Card className="appointment-card" key={appointment.id}>
            <div className="visit-card-main"><div className="visit-title"><div><p className="eyebrow">{formatDate(readField(appointment, "startAt", "startsAt"))}</p><h2>{appointment.customer || appointment.customerName || "Customer"}</h2></div><StatusPill status={appointment.status} /></div><p className="muted"><ServiceName serviceIds={appointment.serviceIds} serviceId={appointment.serviceId} services={data.services} /></p></div>
          </Card>
        ))}</div>}
      {selectedVisit && <VisitOperationsSheet visit={selectedVisit} services={services} barbers={barber ? [barber] : []} payment={data.payments?.find((payment) => (payment.visitId || payment.visit_id) === selectedVisit.id)} busy={busyId === selectedVisit.id} onClose={() => setSelectedVisitId("")} onExtend={extendVisit} onAddService={addService} onComplete={() => updateVisit(selectedVisit, "completed")} role="barber" />}
    </section>
  );
}

function AdminWorkspace({ page, overview, data, refresh, setPage, signOut, dataLoading }) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [success, setSuccess] = useState("");
  const [applicationReview, setApplicationReview] = useState(null);
  const [applicationReviewStatus, setApplicationReviewStatus] = useState("correction_requested");
  const [applicationReviewNotes, setApplicationReviewNotes] = useState("");
  const [selectedAdminApplicationId, setSelectedAdminApplicationId] = useState("");
  const [selectedAdminUserId, setSelectedAdminUserId] = useState("");
  const [selectedSupportCase, setSelectedSupportCase] = useState(null);
  const [supportCaseDetail, setSupportCaseDetail] = useState(null);
  const [supportAction, setSupportAction] = useState("");
  const [supportReason, setSupportReason] = useState("");
  const [supportNotify, setSupportNotify] = useState(true);
  const [moderationReview, setModerationReview] = useState(null);
  const [communicationDraft, setCommunicationDraft] = useState(null);
  const [communicationAudienceCount, setCommunicationAudienceCount] = useState(null);
  const [adminSessions, setAdminSessions] = useState([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [adminBillingPlans, setAdminBillingPlans] = useState([]);
  const [adminBillingPayments, setAdminBillingPayments] = useState({ attempts: [], transfers: [] });
  const [adminBillingSettings, setAdminBillingSettings] = useState(null);
  const [adminBillingLoading, setAdminBillingLoading] = useState(false);
  const admin = data || {};
  const users = admin.users || [];
  const salons = admin.salons || [];
  const memberships = admin.memberships || [];
  const visits = admin.visits || [];
  const appointments = admin.appointments || [];
  const payments = admin.payments || [];
  const subscriptions = admin.subscriptions || [];
  const reviews = admin.reviews || [];
  const complaints = admin.complaints || [];
  const notifications = admin.notifications || [];
  const auditLogs = admin.auditLogs || [];
  const applications = admin.ownerApplications || [];

  useEffect(() => {
    setApplicationReview(null);
    setSelectedSupportCase(null);
    setSupportCaseDetail(null);
    setModerationReview(null);
    setCommunicationDraft(null);
    setCommunicationAudienceCount(null);
    setTab(page === "admin-settings" ? "audit" : page === "admin-support" ? "complaints" : page === "admin-communications" ? "alerts" : "all");
    setQuery("");
  }, [page]);
  useEffect(() => {
    if (page !== "admin-billing") return undefined;
    let active = true;
    setAdminBillingLoading(true);
    Promise.all([
      request("/api/admin/subscription-plans"),
      request("/api/admin/payments"),
      request("/api/admin/payment-settings"),
    ]).then(([plans, paymentsData, settings]) => {
      if (!active) return;
      setAdminBillingPlans(plans || []);
      setAdminBillingPayments(paymentsData || { attempts: [], transfers: [] });
      setAdminBillingSettings(settings);
    }).catch((billingError) => {
      if (active) setError(billingError.message);
    }).finally(() => {
      if (active) setAdminBillingLoading(false);
    });
    return () => { active = false; };
  }, [page]);

  async function runAction(action, successMessage) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const result = await action();
      setSuccess(successMessage);
      await refresh();
      return result ?? true;
    } catch (requestError) {
      setError(requestError.message);
      return false;
    } finally {
      setBusy(false);
    }

    async function reloadAdminBilling() {
      const [plans, paymentsData, settings] = await Promise.all([
        request("/api/admin/subscription-plans"),
        request("/api/admin/payments"),
        request("/api/admin/payment-settings"),
      ]);
      setAdminBillingPlans(plans || []);
      setAdminBillingPayments(paymentsData || { attempts: [], transfers: [] });
      setAdminBillingSettings(settings);
    }

    function planFromForm(form, id = null) {
      const values = new FormData(form);
      const priceInr = Number(values.get("priceInr"));
      return {
        ...(id ? { id } : {}),
        name: String(values.get("name") || "").trim(),
        pricePaise: Math.round(priceInr * 100),
        billingInterval: values.get("billingInterval"),
        trialDurationDays: Number(values.get("trialDurationDays")),
        gracePeriodDays: Number(values.get("gracePeriodDays")),
        maxBranches: String(values.get("maxBranches") || "").trim()
          ? Number(values.get("maxBranches")) : null,
        betaAccess: values.get("betaAccess") === "on",
        recurringEnabled: values.get("recurringEnabled") === "on",
        razorpayPlanId: String(values.get("razorpayPlanId") || "").trim() || null,
        recurringTotalCount: Number(values.get("recurringTotalCount") || 999),
        active: values.get("active") === "on",
      };
    }

    async function saveAdminPlan(event, id = null) {
      event.preventDefault();
      const plan = planFromForm(event.currentTarget, id);
      const body = { ...plan };
      delete body.id;
      const saved = await runAction(() => request(
        id ? `/api/admin/subscription-plans/${encodeURIComponent(id)}` : "/api/admin/subscription-plans",
        { method: id ? "PATCH" : "POST", body: JSON.stringify(body) },
      ), id ? "Subscription plan updated." : "Subscription plan created.");
      if (saved) await reloadAdminBilling();
    }

    async function updatePlatformBetaAccess(event) {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const betaAccessEnabled = values.get("betaAccessEnabled") === "on";
      const saved = await runAction(() => request("/api/admin/payment-settings", {
        method: "PATCH",
        body: JSON.stringify({ betaAccessEnabled }),
      }), "Platform beta access updated.");
      if (saved) await reloadAdminBilling();
    }
  }

  async function updateSalonStatus(salon, status) {
    await runAction(() => request(`/api/admin/salons/${salon.id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }), `Salon marked ${status}.`);
  }

  async function updateApplicationStatus(application, status, reviewNotes = "") {
    return runAction(() => request(`/api/admin/onboarding/applications/${application.id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status, reviewNotes }),
    }), `Application marked ${status.replaceAll("_", " ")}.`);
  }

  function openApplicationReview(application, status) {
    setApplicationReview(application);
    setApplicationReviewStatus(status);
    setApplicationReviewNotes("");
  }

  async function submitApplicationReview(event) {
    event.preventDefault();
    if (!applicationReview || applicationReviewNotes.trim().length < 5) return;
    const saved = await updateApplicationStatus(applicationReview, applicationReviewStatus, applicationReviewNotes.trim());
    if (saved) setApplicationReview(null);
  }

  async function updateUserStatus(user, status) {
    await runAction(() => request(`/api/admin/users/${user.id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }), `Account marked ${status}.`);
  }

  async function updateComplaintStatus(complaint, status) {
    await runAction(() => request(`/api/admin/complaints/${complaint.id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }), `Complaint marked ${status}.`);
  }

  async function updateReviewVerification(review, verified) {
    await runAction(() => request(`/api/admin/reviews/${review.id}/verified`, {
      method: "PATCH",
      body: JSON.stringify({ verified }),
    }), `Review verification ${verified ? "enabled" : "removed"}.`);
  }

  async function openSupportCase(complaint) {
    setSelectedSupportCase(complaint);
    setSupportCaseDetail(null);
    setError("");
    try {
      setSupportCaseDetail(await request(`/api/admin/complaints/${complaint.id}/case`));
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  function beginSupportAction(action) {
    setSupportAction(action);
    setSupportReason("");
    setSupportNotify(true);
  }

  async function submitSupportAction(event) {
    event.preventDefault();
    if (!selectedSupportCase || supportReason.trim().length < 3) return;
    const saved = await runAction(() => request(`/api/admin/complaints/${selectedSupportCase.id}/actions`, {
      method: "POST",
      body: JSON.stringify({ action: supportAction, reason: supportReason.trim(), notify: supportNotify }),
    }), supportAction === "reply" ? "Reply recorded in the case history." : "Case action recorded and audited.");
    if (saved) {
      setSupportAction("");
      await openSupportCase(selectedSupportCase);
    }
  }

  async function submitModeration(event) {
    event.preventDefault();
    if (!moderationReview || supportReason.trim().length < 3) return;
    const saved = await runAction(() => request(`/api/admin/reviews/${moderationReview.id}/moderation`, {
      method: "POST",
      body: JSON.stringify({ verified: false, reason: supportReason.trim(), notify: supportNotify }),
    }), "Review moderation was recorded and audited.");
    if (saved) {
      setModerationReview(null);
      setSupportReason("");
    }
  }

  async function createNotification(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    await runAction(() => request("/api/notifications", {
      method: "POST",
      body: JSON.stringify({
        title: form.get("title"),
        details: form.get("details"),
        audience: form.get("audience"),
        status: "draft",
      }),
    }), "Notification draft recorded.");
    formElement.reset();
  }

  function openCommunicationDraft(notification = null) {
    const payload = notification?.payload || {};
    setCommunicationDraft({ id: notification?.id || "", title: payload.title || "", details: payload.details || "", audience: payload.audience || "owners", kind: payload.kind || "announcement" });
    setCommunicationAudienceCount(null);
    setError("");
  }

  async function saveCommunicationDraft(event) {
    event.preventDefault();
    if (!communicationDraft) return;
    const { id: draftId, ...payload } = communicationDraft;
    const saved = await runAction(() => request(draftId ? `/api/admin/communications/drafts/${draftId}` : "/api/admin/communications/drafts", {
      method: draftId ? "PATCH" : "POST",
      body: JSON.stringify(payload),
    }), draftId ? "Announcement draft updated." : "Announcement draft saved.");
    if (saved) {
      setCommunicationAudienceCount(saved.audienceCount ?? null);
      setCommunicationDraft({ ...communicationDraft, id: saved.notification?.id || draftId });
    }
  }

  async function markCommunicationRead(notification) {
    await runAction(() => request(`/api/admin/communications/${notification.id}/read`, { method: "POST" }), "Alert marked as read.");
  }

  async function loadAdminSessions() {
    setSessionsLoading(true);
    setError("");
    try { setAdminSessions(await request("/api/me/sessions")); }
    catch (requestError) { setError(requestError.message); }
    finally { setSessionsLoading(false); }
  }

  async function revokeAdminSession(session) {
    const saved = await runAction(() => request(`/api/me/sessions/${session.id}`, { method: "DELETE" }), "Session revoked.");
    if (saved) await loadAdminSessions();
  }

  function exportAudit(entries) {
    const rows = [["Timestamp", "Action", "Resource", "Result"], ...entries.map((entry) => [
      entry.at || entry.createdAt || entry.created_at || "", entry.action || entry.event || "", entry.resourceType || entry.resource_type || "", "success",
    ])];
    const csv = rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url; link.download = "trimtime-audit-export.csv"; link.click();
    URL.revokeObjectURL(url);
  }

  const queryLower = query.trim().toLowerCase();
  const matches = (value) => String(value || "").toLowerCase().includes(queryLower);
  const header = (eyebrow, title, description) => (
    <div className="page-intro admin-page-intro"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p>{description}</p></div><span className="admin-verification-badge">Verified admin</span></div>
  );
  const search = (placeholder) => (
    <label className="admin-search-field"><span className="sr-only">{placeholder}</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={placeholder} /></label>
  );

  if (page === "admin-salons" && applicationReview) {
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Review owner application", applicationReview.salonName)}
        <BottomSheet title={applicationReviewStatus === "rejected" ? "Reject application" : "Request corrections"} onClose={() => setApplicationReview(null)}>
          <form className="profile-preference-form" onSubmit={submitApplicationReview}>
            <Field label="Review notes">
              <textarea value={applicationReviewNotes} maxLength={2000} rows={5} required onChange={(event) => setApplicationReviewNotes(event.target.value)} />
            </Field>
            <p className="inline-note">The applicant will see these notes. No owner membership is created by this action.</p>
            <Feedback error={error} />
            <div className="button-row">
              <button type="submit" className="button" disabled={busy || applicationReviewNotes.trim().length < 5}>{busy ? "Saving…" : "Save review"}</button>
              <button type="button" className="button button-quiet" disabled={busy} onClick={() => setApplicationReview(null)}>Cancel</button>
            </div>
          </form>
        </BottomSheet>
      </section>
    );
  }

  if (page === "admin-salons") {
    const filtered = salons.filter((salon) => matches(salon.name || salon.address)
      && (tab === "all" || (salon.status || "pending") === tab));
    const pendingApplications = applications.filter((application) =>
      ["pending", "correction_requested"].includes(application.status));
    const selectedApplication = pendingApplications.find((application) =>
      application.id === selectedAdminApplicationId) || pendingApplications[0] || null;
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Salons & verification", "Review server-recorded salon status and apply authorized verification decisions.")}
        <Feedback error={error} success={success} />
        <div className="admin-salon-tabs">{["pending", "active", "restricted"].map((status) =>
          <button type="button" className={tab === status ? "selected" : ""} key={status} onClick={() => setTab(status)}>{status[0].toUpperCase() + status.slice(1)}</button>)}</div>
        <label className="admin-salon-search">
          <span className="sr-only">Search salon</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></svg>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search or filter records" />
          <button type="button" aria-label="Filter salons">Filters</button>
        </label>
        <Card className="admin-salon-table">
          <div className="admin-salon-table-head"><strong>Salon</strong><strong>Location</strong><strong>Status</strong></div>
          {tab === "pending" && pendingApplications.length > 0
            ? pendingApplications.map((application) => (
                <button type="button" className={`admin-salon-row${selectedAdminApplicationId === application.id ? " selected" : ""}`} key={application.id}
                  onClick={() => setSelectedAdminApplicationId(application.id)}>
                  <strong>{application.salonName}</strong>
                  <span>{application.city || "Location unavailable"}</span>
                  <StatusPill status={application.status === "correction_requested" ? "Review" : "Pending"} />
                </button>
              ))
            : filtered.length === 0
              ? <EmptyState title="No salons match">No server-recorded salon matches this filter.</EmptyState>
              : filtered.map((salon) => (
                  <button type="button" className="admin-salon-row" key={salon.id} onClick={() => setSelectedAdminApplicationId("")}>
                    <strong>{salon.name}</strong>
                    <span>{[salon.locality, salon.city].filter(Boolean).join(", ") || salon.address || "Location unavailable"}</span>
                    <StatusPill status={salon.status || "pending"} />
                  </button>
                ))}
        </Card>
        {tab === "pending" && selectedApplication && (
          <Card className="admin-verification-detail">
            <div><h2>Verification detail</h2><p>{selectedApplication.salonName} · Review branch location and evidence</p></div>
            <div className="admin-verification-actions">
              <button type="button" className="button" disabled={busy} onClick={() => updateApplicationStatus(selectedApplication, "approved")}>Approve</button>
              <button type="button" className="button button-quiet" disabled={busy} onClick={() => openApplicationReview(selectedApplication, "correction_requested")}>Request correction</button>
              <button type="button" className="button button-quiet" disabled={busy} onClick={() => openApplicationReview(selectedApplication, "rejected")}>Reject</button>
            </div>
          </Card>
        )}
        {tab === "pending" && <button type="button" className="admin-salon-review-button" disabled={!selectedApplication} onClick={() => selectedApplication && openApplicationReview(selectedApplication, "correction_requested")}>
          Review application <span aria-hidden="true">→</span>
        </button>}
      </section>
    );
  }

  if (page === "admin-people") {
    const filtered = users.filter((user) => matches(user.phone || user.role)
      && (tab === "all" || user.role === tab));
    const roleTabs = [
      ["customer", "Customers"],
      ["owner", "Owners"],
      ["barber", "Barbers"],
      ["membership", "Memberships"],
    ];
    const selectedUser = filtered.find((user) => user.id === selectedAdminUserId)
      || filtered[0] || null;
    const maskPhone = (phone) => {
      const digits = String(phone || "").replace(/\D/g, "");
      return digits.length > 4 ? `•••• ••${digits.slice(-4)}` : "Contact unavailable";
    };
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "People & access", "Review authenticated accounts and server-recorded memberships.")}
        <Feedback error={error} success={success} />
        <div className="admin-people-tabs">{roleTabs.map(([role, label]) =>
          <button type="button" className={tab === role ? "selected" : ""} key={role}
            onClick={() => setTab(role)}>{label}</button>)}</div>
        <label className="admin-salon-search">
          <span className="sr-only">Search account</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></svg>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search or filter records" />
          <button type="button" aria-label="Filter accounts">Filters</button>
        </label>
        {filtered.length === 0 ? <EmptyState title="No accounts match">No server-recorded account matches this filter.</EmptyState>
          : <Card className="admin-people-table">
              <div className="admin-people-table-head"><strong>Account</strong><strong>Membership</strong><strong>State</strong></div>
              {filtered.map((account) => {
                const membershipCount = memberships.filter((member) => (member.userId || member.user_id) === account.id).length;
                const membershipLabel = membershipCount
                  ? `${membershipCount} membership record${membershipCount === 1 ? "" : "s"}`
                  : account.role === "owner" ? "Owner application" : "Customer";
                return <button type="button" className={`admin-people-row${selectedUser?.id === account.id ? " selected" : ""}`} key={account.id}
                  onClick={() => setSelectedAdminUserId(account.id)}>
                    <strong>{account.displayName || account.name || (account.phone ? maskPhone(account.phone) : "Masked account")}</strong>
                    <span>{membershipLabel}</span>
                    <StatusPill status={account.status || "active"} />
                  </button>;
              })}
            </Card>}
        {selectedUser && (
          <Card className="admin-verification-detail">
            <div><h2>Account detail</h2><p>{maskPhone(selectedUser.phone)} · {selectedUser.role} · authorized memberships only</p></div>
            {selectedUser.role !== "super_admin" && <button type="button" className="button button-quiet" disabled={busy}
              onClick={() => updateUserStatus(selectedUser, selectedUser.status === "suspended" ? "active" : "suspended")}>
              {selectedUser.status === "suspended" ? "Restore account" : "Suspend account"}
            </button>}
          </Card>
        )}
        {selectedUser?.role !== "super_admin" && <button type="button" className="admin-salon-review-button" disabled={busy}
          onClick={() => updateUserStatus(selectedUser, selectedUser.status === "suspended" ? "active" : "suspended")}>
          Review access <span aria-hidden="true">→</span>
        </button>}
      </section>
    );
  }

  if (page === "admin-operations") {
    const filteredVisits = visits.filter((visit) => matches(visit.id || visit.customer || visit.customerName));
    const selectedOperation = tab === "appointments"
      ? appointments.find((item) => matches(item.id || item.customer || item.customerName)) || appointments[0] || null
      : filteredVisits[0] || null;
    const maskCustomer = (value) => {
      const name = String(value || "").trim();
      return name && name !== "Guest customer" ? name : "Guest";
    };
    const reference = (record, prefix) =>
      record.publicReference || record.reference || record.tokenNumber
      || `${prefix}-${String(record.id || "").slice(0, 4).toUpperCase()}`;
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Bookings & queue monitoring", "Read-only platform operations from server records.")}
        <div className="admin-operations-tabs">{["appointments", "queue", "exceptions"].map((value) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value}
            onClick={() => setTab(value)}>{value === "queue" ? "Live queue" : value[0].toUpperCase() + value.slice(1)}</button>)}</div>
        <label className="admin-salon-search">
          <span className="sr-only">Search operation</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></svg>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search or filter records" />
          <button type="button" aria-label="Filter operations">Filters</button>
        </label>
        <Card className="admin-operations-table">
          <div className="admin-operations-table-head"><strong>Reference</strong><strong>Salon / time</strong><strong>State</strong></div>
          {tab === "appointments" ? appointments.filter((item) => matches(item.id || item.customer || item.customerName)).map((appointment) => (
            <button type="button" className="admin-operations-row" key={appointment.id}>
              <strong>{reference(appointment, "A")}</strong>
              <span>{salons.find((salon) => salon.id === appointment.salonId)?.name || "Salon unavailable"} · {formatDate(readField(appointment, "startAt", "startsAt"))}</span>
              <StatusPill status={appointment.status || "recorded"} />
            </button>
          )) : tab === "queue" ? filteredVisits.map((visit) => (
            <button type="button" className="admin-operations-row" key={visit.id}>
              <strong>{reference(visit, "T")}</strong>
              <span>{salons.find((salon) => salon.id === visit.salonId)?.name || "Salon unavailable"} · {formatDate(visit.createdAt)}</span>
              <StatusPill status={visit.status || "recorded"} />
            </button>
          )) : filteredVisits.filter((visit) => ["paused", "no_show", "cancelled"].includes(visit.status)).map((visit) => (
            <button type="button" className="admin-operations-row" key={visit.id}>
              <strong>{reference(visit, "T")}</strong>
              <span>{salons.find((salon) => salon.id === visit.salonId)?.name || "Salon unavailable"} · {formatDate(visit.createdAt)}</span>
              <StatusPill status={visit.status} />
            </button>
          ))}
        </Card>
        {selectedOperation && (
          <Card className="admin-operation-detail">
            <div><h2>Visit timeline</h2><p>{maskCustomer(selectedOperation.customer || selectedOperation.customerName)} · Source, arrival, assignment and timestamps</p></div>
          </Card>
        )}
        <button type="button" className="admin-salon-review-button" disabled={!selectedOperation} onClick={() => setTab("exceptions")}>Inspect visit <span aria-hidden="true">→</span></button>
      </section>
    );
  }

  if (page === "admin-billing") {
    return (
      <section className="workspace admin-workspace admin-billing-workspace">
        {header("Platform administration", "Subscriptions & payments", "Recorded platform subscriptions and salon payment records.")}
        <Feedback error={error} success={success} />
        <div className="admin-billing-tabs">{[
          ["subscriptions", "Subscriptions"],
          ["payments", "Payments"],
          ["rules", "Plan rules"],
        ].map(([value, label]) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value} onClick={() => setTab(value)}>{label}</button>)}</div>
        {adminBillingLoading ? <p className="loading-inline" role="status">Loading provider billing records…</p>
          : tab === "payments" ? (
            <div className="admin-billing-panels">
              <Card className="admin-billing-table">
                <h2>Payment attempts</h2>
                <div className="admin-billing-table-head"><strong>Amount / purpose</strong><strong>Salon</strong><strong>State</strong></div>
                {adminBillingPayments.attempts?.length ? adminBillingPayments.attempts.map((attempt) => (
                  <div className="admin-billing-row" key={attempt.id}>
                    <strong>{formatCurrency(Number(attempt.amountPaise || attempt.amount_paise || 0) / 100)} · {attempt.purpose}</strong>
                    <span>{salons.find((salon) => salon.id === (attempt.salonId || attempt.salon_id))?.name || "Salon unavailable"}</span>
                    <StatusPill status={attempt.status || "unknown"} />
                  </div>
                )) : <EmptyState title="No payment attempts">No Razorpay Test Mode payment attempts are recorded.</EmptyState>}
              </Card>
              <Card className="admin-billing-table">
                <h2>Route transfer and settlement status</h2>
                <div className="admin-billing-table-head"><strong>Amount</strong><strong>Transfer state</strong><strong>Settlement</strong></div>
                {adminBillingPayments.transfers?.length ? adminBillingPayments.transfers.map((transfer) => (
                  <div className="admin-billing-row" key={transfer.id}>
                    <strong>{formatCurrency(Number(transfer.amountPaise || transfer.amount_paise || 0) / 100)}</strong>
                    <StatusPill status={transfer.status || "pending"} />
                    <StatusPill status={transfer.settlementStatus || transfer.settlement_status || "pending"} />
                  </div>
                )) : <EmptyState title="No Route transfers">No transfers are recorded. Payment capture is not settlement confirmation.</EmptyState>}
              </Card>
              <Card className="admin-billing-table">
                <h2>Recorded salon receipts</h2>
                <div className="admin-billing-table-head"><strong>Amount</strong><strong>Salon / method</strong><strong>State</strong></div>
                {payments.length ? payments.map((payment) => (
                  <div className="admin-billing-row" key={payment.id}>
                    <strong>{checkoutPrice(payment.amount ?? payment.amountInr)}</strong>
                    <span>{salons.find((salon) => salon.id === payment.salonId)?.name || "Salon unavailable"} · {(payment.method || payment.paymentMethod || "recorded").toUpperCase()}</span>
                    <StatusPill status={payment.status || "recorded"} />
                  </div>
                )) : <EmptyState title="No recorded receipts">No separate salon receipt records are available.</EmptyState>}
              </Card>
            </div>
          ) : tab === "rules" ? (
            <div className="admin-billing-panels">
              <Card className="admin-rule-card admin-plan-details">
                <h2>Platform beta access</h2>
                <p>Beta plans are free only while the platform beta gate is enabled. This does not enable customer online checkout or change the server Test Mode feature flags.</p>
                <form className="admin-beta-form" onSubmit={(event) => void updatePlatformBetaAccess(event)}>
                  <label><input type="checkbox" name="betaAccessEnabled" defaultChecked={adminBillingSettings?.betaAccessEnabled === true} />
                    Enable platform beta access</label>
                  <button type="submit" className="button" disabled={busy || !adminBillingSettings}>Save beta setting</button>
                </form>
              </Card>
              <Card className="admin-plan-editor">
                <h2>Create a subscription plan</h2>
                <form className="admin-plan-form" onSubmit={(event) => void saveAdminPlan(event)}>
                  <label>Plan name<input name="name" minLength="2" maxLength="80" required /></label>
                  <label>Price (₹)<input name="priceInr" type="number" min="0" max="9999999999.99" step="0.01" required /></label>
                  <label>Billing interval<select name="billingInterval"><option value="month">Monthly</option><option value="year">Yearly</option></select></label>
                  <label>Trial days<input name="trialDurationDays" type="number" min="0" max="365" defaultValue="0" required /></label>
                  <label>Grace days<input name="gracePeriodDays" type="number" min="0" max="365" defaultValue="0" required /></label>
                  <label>Maximum branches<input name="maxBranches" type="number" min="1" placeholder="Unlimited" /></label>
                  <label><input name="betaAccess" type="checkbox" /> Beta access plan</label>
                  <label><input name="recurringEnabled" type="checkbox" /> Allow optional recurring billing</label>
                  <label>Razorpay Plan ID<input name="razorpayPlanId" placeholder="plan_…" /></label>
                  <label>Billing cycles<input name="recurringTotalCount" type="number" min="1" max="999" defaultValue="999" required /></label>
                  <label><input name="active" type="checkbox" defaultChecked /> Active</label>
                  <button type="submit" className="button" disabled={busy}>Create plan</button>
                </form>
              </Card>
              <Card className="admin-plan-editor">
                <h2>Manage existing plans</h2>
                {adminBillingPlans.map((plan) => (
                  <form className="admin-plan-form admin-plan-edit" key={plan.id} onSubmit={(event) => void saveAdminPlan(event, plan.id)}>
                    <label>Plan name<input name="name" defaultValue={plan.name} minLength="2" maxLength="80" required /></label>
                    <label>Price (₹)<input name="priceInr" type="number" min="0" max="9999999999.99" step="0.01"
                      defaultValue={(Number(plan.pricePaise || plan.price_paise || 0) / 100).toFixed(2)} required /></label>
                    <label>Billing interval<select name="billingInterval" defaultValue={plan.billingInterval || plan.billing_interval || "month"}>
                      <option value="month">Monthly</option><option value="year">Yearly</option></select></label>
                    <label>Trial days<input name="trialDurationDays" type="number" min="0" max="365" defaultValue={plan.trialDurationDays || plan.trial_duration_days || 0} required /></label>
                    <label>Grace days<input name="gracePeriodDays" type="number" min="0" max="365" defaultValue={plan.gracePeriodDays || plan.grace_period_days || 0} required /></label>
                    <label>Maximum branches<input name="maxBranches" type="number" min="1" placeholder="Unlimited"
                      defaultValue={plan.maxBranches ?? plan.max_branches ?? ""} /></label>
                    <label><input name="betaAccess" type="checkbox" defaultChecked={plan.betaAccess === true || plan.beta_access === true} /> Beta access</label>
                    <label><input name="recurringEnabled" type="checkbox"
                      defaultChecked={plan.recurringEnabled === true || plan.recurring_enabled === true} /> Allow optional recurring billing</label>
                    <label>Razorpay Plan ID<input name="razorpayPlanId"
                      defaultValue={plan.razorpayPlanId || plan.razorpay_plan_id || ""}
                      placeholder="plan_…" /></label>
                    <label>Billing cycles<input name="recurringTotalCount" type="number" min="1" max="999"
                      defaultValue={plan.recurringTotalCount || plan.recurring_total_count || 999} required /></label>
                    <label><input name="active" type="checkbox" defaultChecked={plan.active === true} /> Active</label>
                    <button type="submit" className="button" disabled={busy}>Save {plan.name}</button>
                  </form>
                ))}
                {!adminBillingPlans.length && <EmptyState title="No plans configured">Create a plan above to make it available to salon owners.</EmptyState>}
              </Card>
              <p className="privacy-note">Recurring plans require an existing Razorpay Test Mode plan ID. Feature flags keep recurring billing disabled by default; plan edits are audited.</p>
            </div>
          )
          : <Card className="admin-billing-table">
              <div className="admin-billing-table-head"><strong>Salon</strong><strong>Recorded plan</strong><strong>Status</strong></div>
              {subscriptions.length ? subscriptions.map((subscription) => (
                <div className="admin-billing-row" key={subscription.id}>
                  <strong>{salons.find((salon) => salon.id === subscription.salonId)?.name || "Salon unavailable"}</strong>
                  <span>{subscription.plan || subscription.planName || "Not activated"}</span>
                  <StatusPill status={subscription.status || "pending"} />
                </div>
              )) : <EmptyState title="No subscriptions">No recorded subscription records are available.</EmptyState>}
            </Card>}
      </section>
    );
  }

  if (page === "admin-support") {
    const visibleComplaints = complaints.filter((complaint) => matches([complaint.id, complaint.details, complaint.description, complaint.subject, complaint.type].join(" ")));
    const visibleReviews = reviews.filter((review) => {
      const source = review.sourceJson || review.source_json || {};
      const reported = Boolean(review.reportedAt || review.reported_at || source.reported || source.reportReason || review.moderationReason || review.moderation_reason);
      return reported && matches([review.id, review.comment, review.details, review.rating].join(" "));
    });
    const caseRecord = supportCaseDetail?.complaint || selectedSupportCase;
    const caseEvents = supportCaseDetail?.events || [];
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Support & review moderation", "Inspect protected cases, preserve the history, and record accountable resolutions.")}
        <Feedback error={error} success={success} />
        <div className="admin-segmented">{["complaints", "reviews"].map((value) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value} onClick={() => setTab(value)}>{value === "reviews" ? "Reported reviews" : "Complaints"}</button>)}</div>
        {search(tab === "reviews" ? "Search reported reviews" : "Search or filter cases")}
        {tab === "reviews" ? (
          <Card className="admin-support-table">
            <div className="admin-support-table-head"><strong>Review</strong><strong>Evidence</strong><strong>Status</strong></div>
            {visibleReviews.length ? visibleReviews.map((review) => (
              <button type="button" className="admin-support-row" key={review.id} onClick={() => { setModerationReview(review); setSupportReason(""); setSupportNotify(true); }}>
                <strong>{review.rating ? `${review.rating}/5 review` : "Reported review"}</strong>
                <span>{review.comment || review.details || "No public comment recorded"}</span>
                <StatusPill status={review.moderatedAt || review.moderated_at ? "moderated" : "reported"} />
              </button>
            )) : <EmptyState title="No reported reviews">No review records match this filter.</EmptyState>}
          </Card>
        ) : <Card className="admin-support-table">
          <div className="admin-support-table-head"><strong>Case</strong><strong>Subject</strong><strong>Status</strong></div>
          {visibleComplaints.length ? visibleComplaints.map((complaint) => (
            <button type="button" className={`admin-support-row${selectedSupportCase?.id === complaint.id ? " selected" : ""}`} key={complaint.id} onClick={() => openSupportCase(complaint)}>
              <strong>CP-{String(complaint.id || "").slice(0, 6).toUpperCase()}</strong>
              <span>{complaint.subject || complaint.type || complaint.details || complaint.description || "Support case"}</span>
              <StatusPill status={complaint.status || "open"} />
            </button>
          )) : <EmptyState title="No complaints match">No protected case records match this filter.</EmptyState>}
        </Card>}
        {selectedSupportCase && <Card className="admin-case-preview">
          <div><p className="eyebrow">Case drawer</p><h2>{caseRecord?.subject || caseRecord?.type || "Support case"}</h2><p>Thread, preserved evidence and resolution reason are available only to authorized administrators.</p></div>
          <button type="button" className="button" onClick={() => openSupportCase(selectedSupportCase)}>Open case <span aria-hidden="true">→</span></button>
        </Card>}
        {selectedSupportCase && supportCaseDetail && <BottomSheet title="Case drawer" onClose={() => { setSelectedSupportCase(null); setSupportCaseDetail(null); }}>
          <div className="admin-case-drawer">
            <div className="admin-case-meta"><StatusPill status={caseRecord.status || "open"} /><span>Case {`CP-${String(caseRecord.id || "").slice(0, 6).toUpperCase()}`}</span></div>
            <section><h3>Reported evidence</h3><p>{caseRecord.details || caseRecord.description || "No additional evidence was recorded."}</p></section>
            <section><h3>Case history</h3><div className="admin-case-thread">{caseEvents.length ? caseEvents.map((entry) => <article key={entry.id}><strong>{String(entry.eventType || entry.event_type || "update").replaceAll("_", " ")}</strong><p>{entry.body || "No reason recorded"}</p><small>{formatDate(entry.createdAt || entry.created_at)}</small></article>) : <p className="muted">No staff action has been recorded yet.</p>}</div></section>
            {caseRecord.resolutionReason && <section><h3>Resolution reason</h3><p>{caseRecord.resolutionReason}</p></section>}
            <div className="admin-case-actions">
              <button type="button" className="button button-secondary" disabled={busy} onClick={() => beginSupportAction("assign")}>Assign to me</button>
              <button type="button" className="button button-secondary" disabled={busy} onClick={() => beginSupportAction("reply")}>Reply</button>
              <button type="button" className="button" disabled={busy} onClick={() => beginSupportAction(caseRecord.status === "resolved" ? "reopen" : "resolve")}>{caseRecord.status === "resolved" ? "Reopen case" : "Resolve case"}</button>
            </div>
          </div>
        </BottomSheet>}
        {supportAction && <BottomSheet title={supportAction === "resolve" ? "Resolve case" : supportAction === "reopen" ? "Reopen case" : supportAction === "assign" ? "Assign case" : "Reply to case"} onClose={() => setSupportAction("")}>
          <form className="profile-preference-form" onSubmit={submitSupportAction}>
            <Field label={supportAction === "reply" ? "Reply" : "Reason"}><textarea value={supportReason} rows={5} minLength={3} maxLength={2000} required onChange={(event) => setSupportReason(event.target.value)} /></Field>
            <label className="admin-notify-choice"><input type="checkbox" checked={supportNotify} onChange={(event) => setSupportNotify(event.target.checked)} /> Notify the affected party</label>
            <p className="inline-note">This action appends to the protected case history and cannot delete reported evidence.</p>
            <div className="button-row"><button type="submit" className="button" disabled={busy || supportReason.trim().length < 3}>{busy ? "Saving…" : "Confirm action"}</button><button type="button" className="button button-quiet" onClick={() => setSupportAction("")}>Cancel</button></div>
          </form>
        </BottomSheet>}
        {moderationReview && <BottomSheet title="Moderate reported review" onClose={() => setModerationReview(null)}>
          <form className="profile-preference-form" onSubmit={submitModeration}>
            <p className="inline-note">Removing verification hides this review from verified-public rating data; it does not delete the original evidence.</p>
            <Field label="Moderation reason"><textarea value={supportReason} rows={5} minLength={3} maxLength={2000} required onChange={(event) => setSupportReason(event.target.value)} /></Field>
            <label className="admin-notify-choice"><input type="checkbox" checked={supportNotify} onChange={(event) => setSupportNotify(event.target.checked)} /> Notify the affected party</label>
            <div className="button-row"><button type="submit" className="button" disabled={busy || supportReason.trim().length < 3}>{busy ? "Saving…" : "Confirm moderation"}</button><button type="button" className="button button-quiet" onClick={() => setModerationReview(null)}>Cancel</button></div>
          </form>
        </BottomSheet>}
      </section>
    );
  }

  if (page === "admin-communications") {
    const communicationRecords = notifications.map((notification) => ({ ...notification, ...(notification.payload || {}) }))
      .filter((notification) => notification.type === "platform_communication" || notification.kind === "alert")
      .filter((notification) => matches([notification.title, notification.details, notification.audience, notification.status].join(" ")));
    const visibleRecords = communicationRecords.filter((notification) =>
      tab === "alerts" ? notification.kind === "alert" : notification.kind !== "alert");
    const deliveryConfigured = Boolean(admin.settings?.notificationDeliveryConfigured);
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Alerts & announcements", "Review platform alerts and prepare audience-limited announcement drafts.")}
        <Feedback error={error} success={success} />
        <div className="admin-segmented">{[["alerts", "Alerts"], ["announcements", "Announcements"]].map(([value, label]) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value} onClick={() => setTab(value)}>{label}</button>)}</div>
        {search(tab === "alerts" ? "Search alerts" : "Search announcements")}
        <Card className="admin-support-table admin-communications-table">
          <div className="admin-support-table-head"><strong>Subject</strong><strong>Audience</strong><strong>State</strong></div>
          {visibleRecords.length ? visibleRecords.map((notification) => (
            <button type="button" className="admin-support-row" key={notification.id} onClick={() => tab === "alerts" ? markCommunicationRead(notification) : openCommunicationDraft(notification)}>
              <strong>{notification.title || notification.type || "Platform message"}</strong><span>{notification.audience || "Admin"}</span>
              <StatusPill status={tab === "alerts" ? (notification.readAt || notification.read_at ? "read" : "new") : (notification.status || "draft")} />
            </button>
          )) : <EmptyState title={tab === "alerts" ? "No alerts" : "No announcement drafts"}>{tab === "alerts" ? "No server-recorded alerts match this filter." : "Create a draft to preview an approved audience."}</EmptyState>}
        </Card>
        <Card className="admin-case-preview admin-communication-preview">
          <div><p className="eyebrow">{tab === "alerts" ? "Inbox" : "Announcement draft"}</p><h2>{tab === "alerts" ? "Read status is server-recorded" : "Preview audience and delivery settings"}</h2><p>{tab === "alerts" ? "Opening an unread alert records the read state; recipients are never shown." : deliveryConfigured ? "Delivery is configured. Send confirmation remains required." : "Delivery is not configured. Drafts can be saved, but they cannot be sent or scheduled."}</p></div>
          {tab === "announcements" && <button type="button" className="button" onClick={() => openCommunicationDraft()}>Create draft <span aria-hidden="true">→</span></button>}
        </Card>
        {communicationDraft && <BottomSheet title={communicationDraft.id ? "Edit announcement draft" : "Create announcement draft"} onClose={() => setCommunicationDraft(null)}>
          <form className="profile-preference-form admin-communication-drawer" onSubmit={saveCommunicationDraft}>
            <Field label="Subject"><input value={communicationDraft.title} minLength={3} maxLength={160} required onChange={(event) => setCommunicationDraft({ ...communicationDraft, title: event.target.value })} /></Field>
            <Field label="Message"><textarea value={communicationDraft.details} rows={5} minLength={3} maxLength={4000} required onChange={(event) => setCommunicationDraft({ ...communicationDraft, details: event.target.value })} /></Field>
            <SelectField label="Audience" value={communicationDraft.audience} onChange={(event) => setCommunicationDraft({ ...communicationDraft, audience: event.target.value })}><option value="admin">Admins</option><option value="owners">Owners</option><option value="barbers">Barbers</option><option value="customers">Customers</option></SelectField>
            <p className="inline-note">Preview exposes only the authorized audience count, never individual recipients.{communicationAudienceCount !== null ? ` Current audience: ${communicationAudienceCount}.` : ""}</p>
            <div className="admin-draft-delivery"><strong>Delivery</strong><span>{deliveryConfigured ? "Configured" : "Not configured"}</span><p>{deliveryConfigured ? "Sending requires a separate confirmation." : "Scheduling and send are disabled until a supported delivery provider is configured."}</p></div>
            <div className="button-row"><button type="submit" className="button" disabled={busy}>{busy ? "Saving…" : "Save draft"}</button><button type="button" className="button button-quiet" disabled>Schedule / send unavailable</button></div>
          </form>
        </BottomSheet>}
      </section>
    );
  }

  if (page === "admin-settings") {
    const settings = admin.settings || {};
    const filteredAudit = auditLogs.filter((entry) => matches([entry.action, entry.event, entry.resourceType, entry.resource_type, entry.resourceId, entry.resource_id].join(" ")));
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Audit, settings & admin account", "Protected audit evidence, non-secret runtime preferences, and session controls.")}
        <div className="admin-segmented">{[["audit", "Audit log"], ["preferences", "Preferences"], ["security", "Account security"]].map(([value, label]) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value} onClick={() => setTab(value)}>{label}</button>)}</div>
        {tab === "audit" ? <>
          {search("Search or filter audit events")}
          <Card className="admin-support-table admin-audit-table"><div className="admin-support-table-head"><strong>Event</strong><strong>Actor / time</strong><strong>Result</strong></div>
            {filteredAudit.length ? filteredAudit.map((entry) => <div className="admin-support-row" key={entry.id}><strong>{String(entry.action || entry.event || "Audit event").replaceAll("_", " ")}</strong><span>{entry.actorId || entry.actor_id ? "Authorized actor" : "System"} · {formatDate(entry.at || entry.createdAt || entry.created_at)}</span><StatusPill status="success" /></div>) : <EmptyState title="No audit events match">Changing the filter never removes audit records.</EmptyState>}
          </Card>
          <Card className="admin-case-preview"><div><p className="eyebrow">Audit detail</p><h2>Append-only activity evidence</h2><p>Exports contain timestamps, actions, resources, and results—never credentials, tokens, or personal contact data.</p></div><button type="button" className="button" disabled={!filteredAudit.length} onClick={() => exportAudit(filteredAudit)}>Export audit <span aria-hidden="true">→</span></button></Card>
        </> : tab === "preferences" ? <>
          <Card className="admin-rule-card admin-preferences-card"><h2>Platform preferences</h2><p>These server-reported values are intentionally non-secret.</p><dl><div><dt>Storage</dt><dd>{settings.storage || "Unavailable"}</dd></div><div><dt>Development authentication</dt><dd>{settings.developmentAuth ? "Enabled" : "Disabled"}</dd></div><div><dt>OTP delivery</dt><dd>{settings.otpDeliveryConfigured ? "Configured" : "Not configured"}</dd></div><div><dt>Notification delivery</dt><dd>{settings.notificationDeliveryConfigured ? "Configured" : "Not configured"}</dd></div></dl></Card>
          <Card className="admin-case-preview"><div><p className="eyebrow">Privileged edits</p><h2>Runtime changes are not available here</h2><p>Secrets and deployment configuration are excluded. BYS does not currently provide a separate re-authentication ceremony for platform preference edits.</p></div></Card>
        </> : <>
          <Card className="admin-rule-card"><h2>Account security</h2><p>Session and OTP controls remain server-authoritative. No password, MFA secret, or refresh credential is displayed.</p></Card>
          <Card className="admin-security-sessions"><div className="admin-security-heading"><div><p className="eyebrow">Your sessions</p><h2>Active sign-ins</h2><p>Revoking a session also invalidates its refresh-token family.</p></div><button type="button" className="button button-secondary" disabled={sessionsLoading} onClick={loadAdminSessions}>{sessionsLoading ? "Loading…" : "Load sessions"}</button></div>
            {adminSessions.length > 0 && <div className="admin-session-list">{adminSessions.map((session) => <div className="admin-session-row" key={session.id}><div><strong>{session.current ? "This device" : "Other session"}</strong><span>Created {formatDate(session.createdAt || session.created_at)} · {session.revokedAt || session.revoked_at ? "Revoked" : "Active"}</span></div>{!session.revokedAt && !session.revoked_at && <button type="button" className="button button-quiet" disabled={busy} onClick={() => revokeAdminSession(session)}>Revoke</button>}</div>)}</div>}
          </Card>
          <button type="button" className="profile-signout-button" onClick={() => setSignOutConfirmOpen(true)}>Sign out <span aria-hidden="true">→</span></button>
        </>}{false && (
          <div className="admin-table">{auditLogs.map((entry) => (
            <Card className="admin-record-row" key={entry.id}><div><h2>{entry.action || entry.event || "Audit event"}</h2><p>{entry.resourceType || entry.resource_type || "resource"} · {formatDate(entry.at || entry.createdAt)}</p></div><StatusPill status="success" /></Card>
          ))}</div>
        )}{false && <>
          <Card className="admin-rule-card"><h2>Runtime settings</h2><p>Storage: {settings.storage || "Unavailable"}</p><p>Development auth: {settings.developmentAuth ? "Enabled" : "Disabled"}</p><p>OTP delivery URL: {settings.otpDeliveryConfigured ? "Configured" : "Not configured"}</p></Card>
        </>}
        {tab === "security" && <AccountSecurity/>}
        {tab === "security" && <button type="button" className="profile-signout-button" onClick={() => setSignOutConfirmOpen(true)}>Sign out <span aria-hidden="true">→</span></button>}
        {signOutConfirmOpen && <BottomSheet title="Sign out of BYS?" onClose={() => setSignOutConfirmOpen(false)}>
          <div className="profile-preference-form">
            <p className="inline-note">This ends your administrator session on this device.</p>
            <div className="button-row">
              <button type="button" className="button" onClick={() => { setSignOutConfirmOpen(false); signOut?.(); }}>Sign out</button>
              <button type="button" className="button button-quiet" onClick={() => window.history.back()}>Cancel</button>
            </div>
          </div>
        </BottomSheet>}
      </section>
    );
  }

  if (!overview) {
    return <section className="workspace">{dataLoading ? <div className="loading-inline" role="status">Loading platform metrics…</div> : <EmptyState title="Platform overview unavailable">The server did not return administrative metrics.</EmptyState>}</section>;
  }
  const activeVisits = visits.filter((visit) => activeVisitStatuses.has(visit.status)).length;
  const pendingVerifications = applications.filter((application) =>
    ["pending", "correction_requested"].includes(application.status)).length;
  const pendingSalons = pendingVerifications;
  const customerCount = users.filter((user) => user.role === "customer").length;
  const chartValues = [1, 2, 3, 4, 5, 6, 7].map((offset) => {
    const date = dateOffset(dateAtTimezone(), -offset);
    return visits.filter((visit) => visit.createdAt && dateAtTimezone("Asia/Kolkata", new Date(visit.createdAt)) === date).length;
  }).reverse();
  return (
    <section className="workspace admin-workspace admin-overview">
      {header("Platform administration", "Platform overview & health", "Protected server counts and operational records.")}
      <ImageAdmin/>
      <div className="admin-overview-grid">
        <Card className="admin-primary-metric"><span>Total salons</span><strong>{salons.length}</strong></Card>
        <Card className="admin-pending-metric"><span>Pending verification</span><strong>{pendingSalons}</strong></Card>
        <Card><span>Customers</span><strong>{customerCount}</strong><small>Registered customer accounts</small></Card>
        <Card><span>Active visits</span><strong>{activeVisits}</strong><small>Authoritative lifecycle records</small></Card>
      </div>
      <div className="admin-overview-content">
        <Card className="admin-chart-card">
          <h2>Visits by day</h2>
          <div className="admin-chart">{chartValues.map((value, index) => {
            const maximum = Math.max(...chartValues, 1);
            return <div key={index}><span style={{ height: `${Math.max(8, (value / maximum) * 150)}px` }} /><small>{["M","T","W","T","F","S","S"][index]}</small></div>;
          })}</div>
        </Card>
        <Card className="admin-health-card">
          <div className="admin-health-heading"><h2>Platform health</h2><button type="button" onClick={() => refresh()} disabled={dataLoading}>Refresh</button></div>
          <div><span>API</span><strong>{overview ? "Operational" : "Unavailable"}</strong></div>
          <div><span>Database</span><strong>{admin.settings?.storage || "Unavailable"}</strong></div>
          <div><span>OTP delivery</span><strong>{admin.settings?.otpDeliveryConfigured ? "Configured" : "Not configured"}</strong></div>
          <div><span>Last checked</span><strong>{dataLoading ? "Checking…" : "Just now"}</strong></div>
        </Card>
      </div>
      <button type="button" className="button admin-view-exceptions" onClick={() => setPage("admin-operations")}>View exceptions <span aria-hidden="true">→</span></button>
    </section>
  );
}

export { AccountWorkspace, AdminWorkspace, BarberWorkspace, CustomerWorkspace, OwnerWorkspace };
