import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import { API_BASE_URL, request } from "../api.js";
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
import DiscoveryFilters, { emptyDiscoveryFilters } from "./DiscoveryFilters.jsx";
import SalonDetailsSheet from "./SalonDetailsSheet.jsx";

const MapView = lazy(() => import("./MapView.jsx"));
const MapViewFallback = () => <div className="map-view map-view-loading" role="status">Loading interactive map…</div>;

const activeVisitStatuses = new Set(["requested", "on_the_way", "checked_in", "waiting", "assigned", "serving", "paused"]);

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

function branchCodeCandidates(value) {
  const raw = value.trim();
  if (!raw) return [];
  const candidates = new Set([raw]);
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      for (const key of ["branchId", "branch_id", "salonId", "salon_id"]) {
        if (typeof parsed[key] === "string" && parsed[key].trim()) candidates.add(parsed[key].trim());
      }
    }
  } catch {
    // QR contents are commonly a URL or plain branch identifier.
  }
  try {
    const parsed = new URL(raw, window.location.origin);
    for (const key of ["branchId", "branch_id", "salonId", "salon_id"]) {
      const value = parsed.searchParams.get(key);
      if (value) candidates.add(value);
    }
    const pathId = parsed.pathname.split("/").filter(Boolean).at(-1);
    if (pathId) candidates.add(decodeURIComponent(pathId));
  } catch {
    // Keep the raw value as a candidate for non-URL branch codes.
  }
  return [...candidates];
}

function CustomerVisitTracker({ visit, salon, services, onClose, onTheWay, onCheckIn, onCancel, busy }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const imageUrl = safeImageSource(salon?.imageUrl || salon?.coverImageUrl || salon?.photoUrl);
  const address = [salon?.address, salon?.locality, salon?.city].filter(Boolean).join(" · ");
  const status = visit.status;
  const isComplete = status === "completed";
  const isOnTheWay = ["on_the_way", "checked_in", "waiting", "assigned", "serving", "paused", "completed"].includes(status);
  const isArrived = Boolean(visit.physicalCheckedIn);
  const serviceStarted = ["serving", "paused", "completed"].includes(status);
  const estimatedTurn = visit.estimatedTurnAt || visit.estimatedStartAt;
  const hasWaitEstimate = visit.estimatedWaitMinutes !== undefined && visit.estimatedWaitMinutes !== null;
  const hasPosition = visit.position !== undefined && visit.position !== null;
  const steps = [
    { title: "Queue joined", detail: visit.createdAt ? formatDate(visit.createdAt) : "Visit recorded", complete: true, current: status === "requested" },
    { title: "On the way", detail: isOnTheWay ? "The salon has been notified" : "Head to the salon when ready", complete: isOnTheWay, current: status === "on_the_way" },
    { title: "Arrived at salon", detail: isArrived ? "Physical arrival confirmed" : "Check in at the front desk", complete: isArrived, current: isArrived && !serviceStarted },
    { title: "Service starts", detail: serviceStarted ? "Your service is in progress" : "Your service will begin when the barber is ready", complete: serviceStarted, current: serviceStarted && !isComplete },
    ...(isComplete ? [{ title: "Visit complete", detail: "Thanks for visiting", complete: true, current: false }] : [])
  ];

  return (
    <dialog ref={dialogRef} className="customer-tracker-overlay" aria-label="Live visit tracker"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="customer-tracker-header">
        <div className="tracker-brand"><span aria-hidden="true">✂</span> TrimTime</div>
        <div className="tracker-live"><span /> Live</div>
        <button type="button" className="tracker-close" onClick={onClose} aria-label="Close live visit tracker">Done</button>
        <h1>Live queue</h1>
      </header>
      <main className="customer-tracker-content">
        <section className="tracker-salon-card">
          {imageUrl ? <img src={imageUrl} alt="" /> : <div className="tracker-salon-placeholder" aria-hidden="true">{(salon?.name || "T").trim().slice(0, 1).toUpperCase()}</div>}
          <div className="tracker-salon-name"><h2>{salon?.name || "Salon visit"}</h2><p>{address || "Location details unavailable"}</p></div>
          {visit.tokenNumber && <div className="tracker-token"><span>Token</span><strong>{visit.tokenNumber}</strong></div>}
        </section>
        <section className="tracker-wait-card" aria-label="Queue wait estimate">
          <span>{hasWaitEstimate ? "Estimated wait" : "Wait estimate"}</span>
          <strong>{hasWaitEstimate ? `${visit.estimatedWaitMinutes} min` : "Unavailable"}</strong>
          <small>{hasPosition ? `Queue position ${visit.position}` : "Position not provided"}</small>
        </section>
        <section className="tracker-queue-facts">
          <article><span aria-hidden="true">♧</span><strong>{hasPosition ? visit.position : "—"}</strong><small>{hasPosition ? "Queue position" : "Position unavailable"}</small></article>
          <article><span aria-hidden="true">◷</span><strong>{estimatedTurn ? formatDate(estimatedTurn) : "—"}</strong><small>{estimatedTurn ? "Estimated turn" : "Turn time unavailable"}</small></article>
        </section>
        <p className="tracker-service"><span>YOUR SERVICE</span><strong><ServiceName serviceIds={visit.serviceIds} serviceId={visit.serviceId} services={services} /></strong></p>
        <ol className="tracker-timeline" aria-label="Visit progress">
          {steps.map((step) => (
            <li className={`${step.complete ? "complete" : ""}${step.current ? " current" : ""}`} key={step.title}>
              <span className="tracker-step-mark" aria-hidden="true">{step.complete ? "✓" : ""}</span>
              <div><strong>{step.title}</strong><small>{step.detail}</small></div>
            </li>
          ))}
        </ol>
        {!visit.physicalCheckedIn && <p className="tracker-arrival-note">On the way is not check-in. Confirm arrival only when you're physically at the salon.</p>}
      </main>
      <footer className="customer-tracker-actions">
        {status === "requested" && <button type="button" className="button button-primary" disabled={busy} onClick={onTheWay}>I'm on my way</button>}
        {!visit.physicalCheckedIn && ["on_the_way", "requested"].includes(status) && <button type="button" className="button button-secondary" disabled={busy} onClick={onCheckIn}>I've arrived</button>}
        {!isComplete && <button type="button" className="tracker-cancel" disabled={busy} onClick={onCancel}>Cancel visit</button>}
      </footer>
    </dialog>
  );
}

function QrWalkInScreen({ customerName, visits, appointments, refresh, setPage }) {
  const [visitName, setVisitName] = useState(customerName);
  const [locations, setLocations] = useState([]);
  const [locationsLoading, setLocationsLoading] = useState(true);
  const [locationsError, setLocationsError] = useState("");
  const [branchCode, setBranchCode] = useState("");
  const [matches, setMatches] = useState([]);
  const [selectedLocation, setSelectedLocation] = useState(null);
  const [selectedServiceIds, setSelectedServiceIds] = useState([]);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const videoRef = useRef(null);

  useEffect(() => {
    let active = true;
    request("/api/discovery?limit=100")
      .then((result) => {
        if (active) setLocations(result.items || []);
      })
      .catch((requestError) => {
        if (active) setLocationsError(requestError.message);
      })
      .finally(() => {
        if (active) setLocationsLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!cameraOpen) return undefined;
    let active = true;
    let stream;
    let scanTimer;
    const startCamera = async () => {
      if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
        setCameraError("Camera QR scanning isn't supported here. Enter the branch code below instead.");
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
              setBranchCode(results[0].rawValue);
              setCameraOpen(false);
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
          ? "Camera permission is unavailable. Enter the branch code manually."
          : "Couldn't start the camera. Enter the branch code manually.");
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

  const canScan = "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);
  const matchingVisits = selectedLocation ? visits.filter((visit) =>
    visit.salonId === selectedLocation.salonId
    && (visit.branchId || null) === (selectedLocation.branchId || null)
    && visit.appointmentId
    && ["requested", "on_the_way"].includes(visit.status)
    && !visit.physicalCheckedIn) : [];

  async function verifyBranch(event) {
    event.preventDefault();
    setError("");
    setSelectedLocation(null);
    setSelectedServiceIds([]);
    const candidates = branchCodeCandidates(branchCode);
    let found = locations.filter((location) =>
      candidates.some((candidate) =>
        [location.branchId, location.salonId, location.id].some((id) => id && String(id).toLowerCase() === candidate.toLowerCase())));
    let publicTokenError = "";
    if (!found.length) {
      for (const candidate of candidates) {
        try {
          const publicQueue = await request(`/api/public/queue/${encodeURIComponent(candidate)}`);
          found = locations.filter((location) =>
            location.salonId === publicQueue.salonId
            && (!publicQueue.branchId || location.branchId === publicQueue.branchId));
          if (found.length) break;
        } catch (requestError) {
          publicTokenError = requestError.message;
        }
      }
    }
    if (!found.length) {
      setMatches([]);
      setError(publicTokenError || "No active branch matches this QR or code. Check it with the salon and try again.");
      return;
    }
    if (found.length === 1) {
      setSelectedLocation(found[0]);
      return;
    }
    setMatches(found);
  }

  async function checkInAppointment(visit) {
    setBusy(true);
    setError("");
    try {
      await request(`/api/engine/visits/${visit.id}/check-in`, { method: "POST" });
      await refresh();
      setPage("bookings");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function joinQueue() {
    if (!selectedLocation || !visitName.trim() || !selectedServiceIds.length) return;
    setBusy(true);
    setError("");
    try {
      await request("/api/engine/visits", {
        method: "POST",
        body: JSON.stringify({
          customer: visitName.trim(),
          salonId: selectedLocation.salonId,
          branchId: selectedLocation.branchId || null,
          serviceId: selectedServiceIds[0],
          serviceIds: selectedServiceIds,
          channel: "qr"
        })
      });
      await refresh();
      setPage("bookings");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  const toggleService = (serviceId) => {
    setSelectedServiceIds((current) => current.includes(serviceId)
      ? current.filter((id) => id !== serviceId)
      : [...current, serviceId]);
  };
  const selectLocation = (location) => {
    setSelectedLocation(location);
    setMatches([]);
    setSelectedServiceIds([]);
    setError("");
  };

  return (
    <section className="workspace customer-qr-page">
      <header className="customer-qr-heading">
        <div><h1>Scan salon QR</h1><p>Walk-in or appointment check-in</p></div>
      </header>
      <div className={`qr-camera-frame${cameraOpen ? " scanning" : ""}`}>
        {cameraOpen ? <video ref={videoRef} autoPlay playsInline aria-label="Camera QR scanner" /> : <div className="qr-camera-placeholder"><span aria-hidden="true">⌗</span><strong>Align QR in frame</strong><small>Scan a published TrimTime branch QR</small></div>}
        <i className="qr-corner top-left" /><i className="qr-corner top-right" /><i className="qr-corner bottom-left" /><i className="qr-corner bottom-right" />
      </div>
      <div className="qr-camera-actions">
        <button type="button" className="button button-secondary" disabled={!canScan || cameraOpen} onClick={() => { setCameraError(""); setCameraOpen(true); }}>
          {cameraOpen ? "Scanning…" : canScan ? "Open camera" : "Camera unavailable"}
        </button>
        {cameraOpen && <button type="button" className="button button-quiet" onClick={() => setCameraOpen(false)}>Stop camera</button>}
      </div>
      {cameraError && <p className="qr-message" role="status">{cameraError}</p>}
      <form className="qr-code-form" onSubmit={verifyBranch}>
        <label htmlFor="qr-branch-code">Or enter branch code</label>
        <input id="qr-branch-code" autoComplete="off" value={branchCode} onChange={(event) => setBranchCode(event.target.value)} placeholder="Paste branch code or QR text" />
        <p>After verification, confirm the salon and choose a service or check in to an existing appointment.</p>
        <button type="submit" className="button qr-verify-button" disabled={locationsLoading || !branchCode.trim()}>
          {locationsLoading ? "Loading published branches…" : "Verify branch code"} <span aria-hidden="true">→</span>
        </button>
      </form>
      {locationsError && <Feedback error={locationsError} />}
      {error && <Feedback error={error} />}
      {matches.length > 1 && <section className="qr-branch-options" aria-label="Choose branch">
        <h2>Select your branch</h2>
        {matches.map((location) => <button type="button" key={location.branchId || location.id} onClick={() => selectLocation(location)}>
          <strong>{location.branchName || location.name}</strong><span>{[location.locality, location.city].filter(Boolean).join(" · ") || location.address}</span>
        </button>)}
      </section>}
      {selectedLocation && <section className="qr-confirmation">
        <div className="qr-branch-card">
          <span className="qr-branch-mark" aria-hidden="true">✓</span>
          <div><p>Verified branch</p><h2>{selectedLocation.branchName || selectedLocation.name}</h2><span>{[selectedLocation.address, selectedLocation.locality, selectedLocation.city].filter(Boolean).join(" · ") || "Address not published"}</span></div>
        </div>
        {!visitName.trim() && <label className="qr-customer-name" htmlFor="qr-customer-name">
          Your name
          <input id="qr-customer-name" autoComplete="name" value={visitName} onChange={(event) => setVisitName(event.target.value)} />
        </label>}
        {matchingVisits.length > 0 && <div className="qr-appointment-checkins">
          <h3>Your appointment at this branch</h3>
          {matchingVisits.map((visit) => {
            const appointment = appointments.find((item) => item.id === visit.appointmentId);
            return <div key={visit.id}>
              <span>{formatDate(appointment?.startAt || appointment?.startsAt || visit.appointmentAt)}</span>
              <button type="button" className="button button-secondary" disabled={busy} onClick={() => checkInAppointment(visit)}>Check in</button>
            </div>;
          })}
        </div>}
        <div className="qr-service-list">
          <h3>Choose services to join the queue</h3>
          {!selectedLocation.services?.length ? <EmptyState title="No services published">Ask the salon to publish active services before joining the queue.</EmptyState> :
            selectedLocation.services.map((service) => {
              const checked = selectedServiceIds.includes(service.id);
              return <button type="button" className={`qr-service-option${checked ? " selected" : ""}`} aria-pressed={checked} key={service.id} onClick={() => toggleService(service.id)}>
                <span className="qr-service-check">{checked ? "✓" : ""}</span><strong>{service.name}</strong><span>{formatCurrency(service.price)}</span>
                <small>{service.duration} min</small>
              </button>;
            })}
        </div>
        <button type="button" className="button qr-join-button" disabled={busy || !selectedServiceIds.length || !visitName.trim()} onClick={joinQueue}>
          {busy ? "Joining the live queue…" : "Join queue"} <span aria-hidden="true">→</span>
        </button>
        <p className="qr-queue-note">Queue position and waiting time will be shown only when confirmed by the salon's scheduling service.</p>
      </section>}
      {locationsLoading && <div className="loading-inline" role="status">Loading published salon branches…</div>}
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

function CustomerWorkspace({ page, data, user, refresh, setPage, signOut, dataLoading }) {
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
  const [discovery, setDiscovery] = useState([]);
  const [discoveryServices, setDiscoveryServices] = useState([]);
  const [discoveryLoading, setDiscoveryLoading] = useState(false);
  const [discoveryError, setDiscoveryError] = useState("");
  const [discoveryHasMore, setDiscoveryHasMore] = useState(false);
  const [discoveryOffset, setDiscoveryOffset] = useState(0);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [filters, setFilters] = useState(emptyDiscoveryFilters);
  const [draftFilters, setDraftFilters] = useState(emptyDiscoveryFilters);
  const [sort, setSort] = useState("name");
  const [viewMode, setViewMode] = useState("list");
  const [mapBounds, setMapBounds] = useState(null);
  const [searchedBounds, setSearchedBounds] = useState(null);
  const [origin, setOrigin] = useState(null);
  const [selectingOrigin, setSelectingOrigin] = useState(false);
  const [locationMessage, setLocationMessage] = useState("");
  const [selectedLocationId, setSelectedLocationId] = useState(null);
  const [detailLocationId, setDetailLocationId] = useState(null);
  const [salonId, setSalonId] = useState("");
  const [branchId, setBranchId] = useState(null);
  const [serviceId, setServiceId] = useState("");
  const [selectedServiceIds, setSelectedServiceIds] = useState([]);
  const [barberId, setBarberId] = useState("");
  const [customerName, setCustomerName] = useState(user.displayName || user.name || "");
  const [nameEditorOpen, setNameEditorOpen] = useState(!user.displayName && !user.name);
  const [startAt, setStartAt] = useState("");
  const [availabilityDate, setAvailabilityDate] = useState("");
  const [availabilitySlots, setAvailabilitySlots] = useState([]);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [showAllSlots, setShowAllSlots] = useState(false);
  const [servicePickerOpen, setServicePickerOpen] = useState(false);
  const [reschedulingAppointmentId, setReschedulingAppointmentId] = useState("");
  const [mode, setMode] = useState("appointment");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [reviewVisitId, setReviewVisitId] = useState("");
  const [trackedVisitId, setTrackedVisitId] = useState(() => window.history.state?.trackedVisitId || "");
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
  const savedSalons = data.savedSalons || [];
  const savedSalonIds = new Set(savedSalons.map((salon) => salon.id));
  const reviewedVisitIds = new Set(data.reviews.map((review) => review.visitId || review.visit_id).filter(Boolean));
  const selectedSalon = salons.find((salon) => salon.id === salonId);
  useEffect(() => {
    if (page !== "book") setSuccess("");
  }, [page]);
  const salonServices = data.services.filter((service) =>
    service.salonId === salonId && service.active !== false
    && (!branchId || !service.branchId || service.branchId === branchId));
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

  const selectedServiceKey = selectedServiceIds.join(",");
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
  }, [page, mode, salonId, branchId, selectedServiceKey, availabilityDate, barberId]);

  const selectedLocation = discovery.find((item) =>
    (item.branchId || item.salonId || item.id) === selectedLocationId) || null;
  const mapCenter = origin || selectedLocation
    || discovery.find((item) => item.latitude !== null && item.latitude !== undefined
      && item.longitude !== null && item.longitude !== undefined) || null;

  function chooseSalon(id, selectedBranchId = null, serviceIds = [], preferredBarberId = "") {
    setDetailLocationId(null);
    setSalonId(id);
    setBranchId(selectedBranchId);
    setServiceId("");
    setSelectedServiceIds(serviceIds);
    setBarberId(preferredBarberId);
    setStartAt("");
    setShowAllSlots(false);
    setServicePickerOpen(false);
    setReschedulingAppointmentId("");
    const salon = salons.find((item) => item.id === id);
    setAvailabilityDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setPage("book");
  }

  async function toggleSavedSalon(salonId) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await request(`/api/me/saved-salons/${encodeURIComponent(salonId)}`, {
        method: savedSalonIds.has(salonId) ? "DELETE" : "PUT"
      });
      setSuccess(savedSalonIds.has(salonId) ? "Salon removed from Saved." : "Salon added to Saved.");
      await refresh();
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
    setBarberId("");
    setMode("appointment");
    setStartAt("");
    setShowAllSlots(false);
    setServicePickerOpen(false);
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
    setBarberId("");
    setStartAt("");
    setShowAllSlots(false);
    setServicePickerOpen(false);
    setReschedulingAppointmentId(appointment.id);
    setAvailabilityDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setMode("appointment");
    setPage("book");
  }

  function requestCurrentLocation() {
    setLocationMessage("");
    if (!navigator.geolocation) {
      setLocationMessage("Location access is unavailable in this browser. Enter an area or PIN, or select a point on the map.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setOrigin({ latitude: coords.latitude, longitude: coords.longitude });
        setSort("nearest");
        setSelectingOrigin(false);
        setLocationMessage("Using your current location. Distance is straight-line, not travel time.");
      },
      (error) => {
        const message = error.code === error.PERMISSION_DENIED
          ? "Location permission was denied. Search by area/PIN or choose a point on the map."
          : "Could not read your location. Search by area/PIN or choose a point on the map.";
        setLocationMessage(message);
      },
      { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 }
    );
  }

  function chooseMapLocation(point) {
    setOrigin(point);
    setSelectingOrigin(false);
    setLocationMessage("Manual map location selected. Distance is straight-line, not travel time.");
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

  async function submitBooking(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      if (mode === "appointment") {
        await request(reschedulingAppointmentId
          ? `/api/appointments/${reschedulingAppointmentId}/reschedule`
          : "/api/appointments", {
          method: reschedulingAppointmentId ? "PATCH" : "POST",
          body: JSON.stringify({
            customer: customerName.trim(),
            salonId,
            branchId,
            serviceId,
            serviceIds: selectedServiceIds,
            barberId: barberId || null,
            startAt
          })
        });
        setSuccess(reschedulingAppointmentId
          ? "Appointment rescheduled. The server confirmed the selected barber and time."
          : "Appointment request sent. The server confirmed the selected barber and time.");
        setReschedulingAppointmentId("");
      } else {
        await request("/api/engine/visits", {
          method: "POST",
          body: JSON.stringify({
            customer: customerName.trim(),
            salonId,
            branchId,
            serviceId,
            serviceIds: selectedServiceIds,
            preferredBarberId: barberId || null,
            channel: "walk_in"
          })
        });
        setSuccess("You're in the queue. Your visit status will update here.");
      }
      await refresh();
      setStartAt("");
    } catch (requestError) {
      setError(requestError.message);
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
      setSuccess("Appointment cancelled.");
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function markOnTheWay(visit) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await request(`/api/engine/visits/${visit.id}/on-the-way`, { method: "POST" });
      setSuccess("The salon has been notified that you're on the way. You are not marked as physically checked in.");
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
    const locationKey = (location) => location.branchId || location.salonId || location.id;
    const detailLocation = discovery.find((location) =>
      locationKey(location) === detailLocationId) || null;
    const detailBarbers = detailLocation
      ? data.barbers.filter((barber) => barber.salonId === detailLocation.salonId
        && barber.active !== false
        && (!detailLocation.branchId || !barber.branchId || barber.branchId === detailLocation.branchId))
      : [];
    const locationError = /location access is unavailable|permission was denied|could not read your location/i.test(locationMessage)
      ? locationMessage
      : "";
    const selectedLocationLabel = locationQuery.trim()
      || (origin ? "Current location" : "Choose location");
    const safeImageUrl = (location) => {
      return safeImageSource(location.imageUrl || location.coverImageUrl || location.photoUrl);
    };

    return (
      <section className={`workspace customer-explore${viewMode === "map" ? " is-map-view" : ""}`}>
        <header className="customer-explore-header">
          <button type="button" className="customer-explore-brand" onClick={() => setPage("explore")} aria-label="TrimTime Explore">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" />
              <path d="m8 7 12 11M8 17 20 6M13.5 11.5l2-2" />
            </svg>
            <span>TrimTime</span>
          </button>
          <button type="button" className="customer-location-button" onClick={() => setLocationPickerOpen(true)} aria-label={`Choose search location. Current: ${selectedLocationLabel}`}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" />
            </svg>
            <span>{selectedLocationLabel}</span>
            <svg className="customer-location-chevron" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m7 10 5 5 5-5" /></svg>
          </button>
          <div className="customer-explore-quick-actions">
            <button type="button" aria-label="Notifications" onClick={() => setPage("notifications")}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /><path d="M20 3v4M18 5h4" /></svg>
            </button>
            <button type="button" className="customer-profile-shortcut" aria-label="Profile" onClick={() => setPage("profile")}>
              {(user.displayName || user.name || "T").trim().slice(0, 1).toUpperCase() || "T"}
            </button>
          </div>
        </header>
        <div className="customer-explore-intro">
          <div className="customer-premium-pill">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="m3 8 4 3 5-7 5 7 4-3-2 12H5L3 8Z" /><path d="M5 16h14" />
            </svg>
            <span>Premium</span>
          </div>
          <h1>Your next cut, sorted.</h1>
        </div>
        <div className="customer-discovery-search">
          <label className="customer-search-field">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></svg>
            <input
              type="search"
              aria-label="Search salons, services, locality, city or PIN code"
              placeholder="Salon, service or PIN code"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button type="button" className="customer-filter-button" aria-label="Open search filters" onClick={() => { setDraftFilters(filters); setFilterSheetOpen(true); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="9" cy="6" r="2" fill="currentColor" /><circle cx="15" cy="12" r="2" fill="currentColor" /><circle cx="10" cy="18" r="2" fill="currentColor" /></svg>
          </button>
        </div>
        <div className="customer-service-chips" aria-label="Filter by service category">
            <button type="button" className={!filters.category && !filters.service ? "active" : ""} aria-pressed={!filters.category && !filters.service} onClick={() => {
              const next = { ...filters, category: "", service: "" };
              setFilters(next);
              setDraftFilters(next);
            }}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" /><path d="m14.8 9.2-2 4.1-4.1 2 2-4.1 4.1-2Z" />
              </svg>
              <span>All</span>
            </button>
            {quickFilters.map((item) => {
              const active = item.type === "category" ? filters.category === item.value : filters.service === item.value;
              const label = item.label.toLowerCase();
              return <button type="button" key={`${item.type}:${item.value}`} className={active ? "active" : ""} aria-pressed={active} onClick={() => {
                const next = { ...filters, category: item.type === "category" ? item.value : "", service: item.type === "service" ? item.value : "" };
                setFilters(next);
                setDraftFilters(next);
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
        </div>
        <Feedback error={error || discoveryError || locationError} success={success} />
        <span className="sr-only" role="status">{locationMessage}</span>
        <div className="customer-results-heading">
          <h2>{viewMode === "map" ? "Explore map" : origin ? "Near you" : locationQuery.trim() ? `Salons in ${locationQuery.trim()}` : "Explore salons"}</h2>
          <div className="customer-results-actions">
            <button type="button" className="customer-map-toggle" aria-pressed={viewMode === "map"} onClick={() => setViewMode((current) => current === "map" ? "list" : "map")}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></svg>
              {viewMode === "map" ? "List" : "Map"}
            </button>
          </div>
        </div>
        {origin && viewMode === "map" && <p className="inline-note">Distances use straight-line coordinates. Travel time and turn-by-turn routing are provided by the directions service you open.</p>}
        {viewMode === "map" && (
          <section className={`discovery-map-panel ${selectingOrigin ? "selecting-location" : ""}`}>
            <Suspense fallback={<MapViewFallback />}>
              <MapView
                locations={discovery}
                selectedId={selectedLocationId}
                center={mapCenter}
                userLocation={origin}
                onSelect={(location) => setSelectedLocationId(locationKey(location))}
                onBoundsChange={setMapBounds}
                selectable={selectingOrigin}
                onPick={chooseMapLocation}
              />
            </Suspense>
            {!selectingOrigin && (
              <button
                type="button"
                className="map-location-button"
                aria-label="Use current location"
                onClick={requestCurrentLocation}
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
              <Card className="customer-map-preview">
                {safeImageUrl(selectedLocation) && (
                  <img src={safeImageUrl(selectedLocation)} alt="" loading="lazy" />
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
                      className="customer-map-save-button"
                      aria-label={savedIds.has(selectedLocation.salonId) ? `Remove ${selectedLocation.name} from Saved` : `Save ${selectedLocation.name}`}
                      aria-pressed={savedIds.has(selectedLocation.salonId)}
                      disabled={busy}
                      onClick={() => toggleSavedSalon(selectedLocation.salonId)}
                    >
                      {savedIds.has(selectedLocation.salonId) ? "Saved" : "♡"}
                    </button>
                  </div>
                  <p className="customer-map-preview-location">
                    {[selectedLocation.locality, selectedLocation.city, selectedLocation.pinCode].filter(Boolean).join(" · ") || "Address unavailable"}
                    {selectedLocation.distanceKm !== null && selectedLocation.distanceKm !== undefined
                      ? ` · ${Number(selectedLocation.distanceKm).toFixed(1)} km`
                      : ""}
                  </p>
                  <p className="customer-map-preview-facts">
                    <span className={selectedLocation.isOpen === true ? "open" : selectedLocation.isOpen === false ? "closed" : ""}>
                      {selectedLocation.isOpen === true ? "Open" : selectedLocation.isOpen === false ? "Closed" : "Hours unavailable"}
                    </span>
                    {selectedLocation.waitMinutes !== null && selectedLocation.waitMinutes !== undefined
                      ? ` · ${Number(selectedLocation.waitMinutes) === 0 ? "No wait" : `~${selectedLocation.waitMinutes} min wait`}`
                      : ""}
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
            {!mapHasCoordinates && !discoveryLoading && (
              <p className="map-warning" role="status">No published branch coordinates match this search. Use the list, area/PIN search, or current location.</p>
            )}
          </section>
        )}
        {viewMode === "list" && (discoveryLoading && discovery.length === 0 ? (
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
                  const featuredService = location.services.find((service) =>
                    /haircut/i.test(service.name)) || location.services[0];
                  return (
                    <Card className={`salon-card discovery-card ${selectedLocationId === key ? "selected-location" : ""}`} key={key} id={`location-${key}`}>
                      <div className={`customer-salon-image ${imageUrl ? "" : "without-photo"}`}>
                        {imageUrl
                          ? <img src={imageUrl} alt="" loading="lazy" />
                          : <span aria-hidden="true">{(location.name || "T").trim().slice(0, 1).toUpperCase()}</span>}
                        <button type="button" className={`customer-save-button ${isSaved ? "saved" : ""}`} aria-label={isSaved ? `Remove ${location.name} from Saved` : `Save ${location.name}`} aria-pressed={isSaved} disabled={busy} onClick={() => toggleSavedSalon(location.salonId)}>
                          <svg aria-hidden="true" viewBox="0 0 24 24" fill={isSaved ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20.8 8.6c0 5.3-9.8 11-9.8 11S1.2 13.9 1.2 8.6A4.6 4.6 0 0 1 10 6.4a4.6 4.6 0 0 1 10.8 2.2Z" /></svg>
                        </button>
                      </div>
                      <div className="salon-card-body">
                        <div className="salon-card-title">
                          <div><h3>{location.name}</h3>{location.branchName && location.branchName !== location.name && <p className="customer-branch-name">{location.branchName}</p>}</div>
                          <span className="customer-rating">
                            {location.rating !== null && location.rating !== undefined
                              ? <><span aria-hidden="true">★</span> {Number(location.rating).toFixed(1)} <small>({location.verifiedReviewCount} reviews)</small></>
                              : <small>Not yet rated</small>}
                          </span>
                        </div>
                        <div className="customer-salon-facts">
                          {location.isOpen === true && <span className="customer-open-status">Open</span>}
                          {location.isOpen === false && <span className="customer-closed-status">Closed</span>}
                          {location.distanceKm !== null && location.distanceKm !== undefined && <span>
                            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></svg>
                            {Number(location.distanceKm).toFixed(1)} km
                          </span>}
                          {location.waitMinutes !== null && location.waitMinutes !== undefined && Number(location.waitMinutes) > 0 && <span>
                            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                            ~{location.waitMinutes} min wait
                          </span>}
                        </div>
                        <div className="customer-salon-footer">
                          {featuredService
                            ? <p>{featuredService.name} starting at <strong>{formatCurrency(featuredService.price)}</strong></p>
                            : <p>Service menu not listed</p>}
                          <button type="button" className="button customer-book-button" disabled={!location.services.length} onClick={() => chooseSalon(location.salonId, location.branchId)}>Book Now <span aria-hidden="true">→</span></button>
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
          onReset={() => { setDraftFilters(emptyDiscoveryFilters); setFilters(emptyDiscoveryFilters); setSort("name"); }}
        />}
        {detailLocation && <SalonDetailsSheet
          key={locationKey(detailLocation)}
          location={detailLocation}
          imageUrl={safeImageUrl(detailLocation)}
          barbers={detailBarbers}
          saved={savedIds.has(detailLocation.salonId)}
          busy={busy}
          directions={directionsFor(detailLocation)}
          onClose={() => setDetailLocationId(null)}
          onToggleSaved={() => toggleSavedSalon(detailLocation.salonId)}
          onContinue={(serviceIds, preferredBarberId) => {
            setDetailLocationId(null);
            chooseSalon(detailLocation.salonId, detailLocation.branchId, serviceIds, preferredBarberId);
          }}
        />}
        {locationPickerOpen && <BottomSheet title="Choose your location" onClose={() => setLocationPickerOpen(false)}>
          <div className="customer-location-picker">
            <Field
              label="Search by locality, city or PIN code"
              type="search"
              value={locationQuery}
              onChange={(event) => setLocationQuery(event.target.value)}
              placeholder="Enter an area or six-digit PIN"
            />
            <button type="button" className="button button-secondary" onClick={() => {
              setLocationPickerOpen(false);
              requestCurrentLocation();
            }}>
              Use current location
            </button>
            <button type="button" className={`button ${selectingOrigin ? "button-active" : "button-quiet"}`} onClick={() => {
              setViewMode("map");
              setSelectingOrigin((current) => !current);
              setLocationPickerOpen(false);
              setLocationMessage("Select a point on the map to set a manual location.");
            }}>{selectingOrigin ? "Cancel map pick" : "Choose a point on the map"}</button>
          </div>
        </BottomSheet>}
      </section>
    );
  }

  if (page === "saved") {
    const visibleSavedSalons = savedSalons.filter((salon) => salonIsBookable(salon));
    const locationsBySalon = new Map();
    for (const location of savedDiscovery) {
      if (!locationsBySalon.has(location.salonId || location.id)) {
        locationsBySalon.set(location.salonId || location.id, location);
      }
    }
    const hasSavedCriteria = Boolean(savedQuery.trim()) || Object.keys(emptyDiscoveryFilters)
      .some((key) => savedFilters[key] !== emptyDiscoveryFilters[key]);
    const savedCards = visibleSavedSalons
      .filter((salon) => !hasSavedCriteria || locationsBySalon.has(salon.id))
      .map((salon) => ({ salon, location: locationsBySalon.get(salon.id) || null }));
    return (
      <section className="workspace saved-workspace">
        <div className="page-intro compact-intro">
          <div><p className="eyebrow">Your shortlist</p><h1>Saved salons</h1><p>Your favorite places</p></div>
        </div>
        <Feedback error={error} success={success} />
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
        {(savedDiscoveryError || savedDiscoveryLoading) && (
          <p className={savedDiscoveryError ? "feedback feedback-error" : "loading-inline"} role={savedDiscoveryError ? "alert" : "status"}>
            {savedDiscoveryError || "Updating saved salon details…"}
          </p>
        )}
        {dataLoading ? <div className="loading-inline" role="status">Loading saved salons…</div>
          : savedDiscoveryLoading && savedDiscovery.length === 0 && !savedDiscoveryError
            ? <div className="loading-inline" role="status">Finding current salon details…</div>
          : savedCards.length ? (
            <div className="saved-salon-list">
              {savedCards.map(({ salon, location }) => {
                const imageUrl = safeImageSource(location?.imageUrl || salon.imageUrl || salon.coverImageUrl);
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
                return (
                  <Card className="saved-salon-card" key={salon.id}>
                    <div className={`saved-salon-photo${imageUrl ? "" : " without-photo"}`}>
                      {imageUrl ? <img src={imageUrl} alt="" loading="lazy" />
                        : <span aria-hidden="true">{(salon.name || "T").trim().slice(0, 1).toUpperCase()}</span>}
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
                          onClick={() => toggleSavedSalon(salon.id)}
                        >
                          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M20.8 8.6c0 5.3-9.8 11-9.8 11S1.2 13.9 1.2 8.6A4.6 4.6 0 0 1 10 6.4a4.6 4.6 0 0 1 10.8 2.2Z" />
                          </svg>
                        </button>
                      </div>
                      <div className="saved-salon-facts">
                        {location?.distanceKm != null && <span>{Number(location.distanceKm).toFixed(1)} km</span>}
                        {waitLabel && <strong>{waitLabel}</strong>}
                        {minimumPrice != null && <span>{formatCurrency(minimumPrice)}+</span>}
                        {!location?.rating && serviceCount > 0 && <span>{serviceCount} services</span>}
                        {location?.rating != null && <span>★ {Number(location.rating).toFixed(1)}</span>}
                      </div>
                      <button
                        type="button"
                        className="saved-book-button"
                        disabled={!location}
                        onClick={() => chooseSalon(salon.id, location?.branchId || null)}
                      >{location ? "View services & book" : "Salon currently unavailable"}</button>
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
          }}
        />}
      </section>
    );
  }

  if (page === "qr") {
    return (
      <QrWalkInScreen
        customerName={customerName}
        visits={data.visits}
        appointments={data.appointments}
        refresh={refresh}
        setPage={setPage}
      />
    );
  }

  if (page === "book") {
    const timeZone = selectedSalon?.timezone || "Asia/Kolkata";
    const today = dateAtTimezone(timeZone);
    const dateChoices = [0, 1, 2].map((offset) => {
      const date = dateOffset(today, offset);
      const dateValue = new Date(`${date}T12:00:00Z`);
      const dayLabel = offset === 0
        ? "Today"
        : new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone }).format(dateValue);
      return {
        date,
        label: `${dayLabel} ${new Intl.DateTimeFormat(undefined, { day: "numeric", timeZone }).format(dateValue)}`
      };
    });
    const selectedServices = salonServices.filter((service) => selectedServiceIds.includes(service.id));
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
    const slotsToShow = showAllSlots ? availabilitySlots : availabilitySlots.slice(0, 3);
    const showServiceChoices = servicePickerOpen || selectedServiceIds.length === 0;

    return (
      <section className="workspace customer-booking">
        <div className="page-intro compact-intro">
          <div><h1>Plan your visit</h1><p>{selectedSalon ? `${selectedSalon.name}${selectedSalon.address ? ` · ${selectedSalon.address}` : ""}` : "Choose a salon to see real availability."}</p></div>
          {customerName && (
            <button type="button" className="booking-name-toggle" aria-expanded={nameEditorOpen} onClick={() => setNameEditorOpen((open) => !open)}>
              {nameEditorOpen ? "Done" : "Edit"}
            </button>
          )}
        </div>
        <Card className="booking-card">
          <div className="booking-mode-switch" role="tablist" aria-label="Visit type">
            <button type="button" role="tab" aria-selected={mode === "appointment"} className={mode === "appointment" ? "selected" : ""} onClick={() => setMode("appointment")}>Appointment</button>
            <button type="button" role="tab" aria-selected={mode === "walk_in"} className={mode === "walk_in" ? "selected" : ""} onClick={() => setMode("walk_in")}>Join live queue</button>
          </div>
          <form className="stack-form" onSubmit={submitBooking}>
            {!salonId && <SalonSelect salons={salons} value={salonId} onChange={(event) => {
              const nextSalonId = event.target.value;
              const nextSalon = salons.find((item) => item.id === nextSalonId);
              setSalonId(nextSalonId);
              setBranchId(null);
              setServiceId("");
              setSelectedServiceIds([]);
              setBarberId("");
              setStartAt("");
              setAvailabilityDate(dateAtTimezone(nextSalon?.timezone || "Asia/Kolkata"));
              setReschedulingAppointmentId("");
            }} />}
            {salonId && salonServices.length === 0 && <p className="inline-note">This salon has not published services yet.</p>}
            {salonServices.length > 0 && showServiceChoices && (
              <section className="booking-section booking-services" aria-labelledby="booking-services-heading">
                <div className="booking-section-heading">
                  <h2 id="booking-services-heading">Choose services</h2>
                </div>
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
            {nameEditorOpen && <Field label="Name for this visit" autoComplete="name" value={customerName} onChange={(event) => setCustomerName(event.target.value)} required />}
            {mode === "appointment" && (
              <>
                <section className="booking-section" aria-labelledby="booking-date-heading">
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
                    <label className={`booking-date-more${!dateChoices.some((choice) => choice.date === availabilityDate) && availabilityDate ? " selected" : ""}`}>
                      More
                      <input
                        aria-label="Choose another date"
                        type="date"
                        min={today}
                        value={availabilityDate}
                        onChange={(event) => { setAvailabilityDate(event.target.value); setStartAt(""); }}
                      />
                    </label>
                  </div>
                </section>
                <section className="booking-section" aria-labelledby="booking-times-heading">
                  <div className="booking-section-heading">
                    <h2 id="booking-times-heading">Available time</h2>
                    {availabilitySlots.length > 3 && (
                      <button type="button" className="booking-text-action" aria-expanded={showAllSlots} onClick={() => setShowAllSlots((shown) => !shown)}>
                        {showAllSlots ? "Show fewer" : `All ${availabilitySlots.length}`}
                      </button>
                    )}
                  </div>
                  {availabilityLoading ? <p className="loading-inline" role="status">Checking live barber schedules…</p>
                    : availabilityError ? <p className="inline-error" role="alert">{availabilityError}</p>
                      : availabilitySlots.length ? (
                        <div className="booking-time-options" role="group" aria-label="Available appointment times">
                          {slotsToShow.map((slot) => {
                            const selected = startAt === slot.startAt;
                            const time = new Intl.DateTimeFormat(undefined, { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(slot.startAt));
                            return (
                              <button
                                type="button"
                                className={selected ? "selected" : ""}
                                key={`${slot.barberId}:${slot.startAt}`}
                                aria-pressed={selected}
                                onClick={() => { setStartAt(slot.startAt); setBarberId(slot.barberId); }}
                              >
                                {time}<small>{slot.barberName}</small>
                              </button>
                            );
                          })}
                        </div>
                      ) : selectedServiceIds.length
                        ? <p className="inline-note">No appointment slots are available for this date and service selection.</p>
                        : <p className="inline-note">Choose one or more services to check live availability.</p>}
                </section>
              </>
            )}
            {mode === "walk_in" && (
              <p className="booking-queue-note">Join the salon’s live queue. Your position and wait estimate will come from the server after enrollment.</p>
            )}
            <section className="booking-summary" aria-label="Visit summary">
              <div>
                <span>Services</span>
                <strong>{selectedServices.length ? selectedServices.map((service) => service.name).join(" + ") : "Choose services"}
                  {salonServices.length > 0 && <button type="button" className="booking-summary-edit" aria-expanded={servicePickerOpen} onClick={() => setServicePickerOpen((open) => !open)}>{servicePickerOpen ? "Done" : "Edit"}</button>}
                </strong>
              </div>
              <div>
                <span>Barber</span>
                <strong>{selectedBarber?.name || selectedBarber?.barberName || "Any available"}
                  {salonBarbers.length > 0 && <button type="button" className="booking-summary-edit" aria-expanded={servicePickerOpen} onClick={() => setServicePickerOpen((open) => !open)}>{servicePickerOpen ? "Done" : "Change"}</button>}
                </strong>
              </div>
              <div><span>Duration</span><strong>{hasCompleteDuration ? `${totalMinutes} minutes` : "Duration unavailable"}</strong></div>
              <div><span>Pay at salon</span><strong>{hasCompletePrice ? formatCurrency(totalPrice) : "Price unavailable"}</strong></div>
            </section>
            <p className="booking-policy-note">Arrival window and changes follow salon policy. Appointment times are rechecked when you book.</p>
            <div className="booking-confirm-bar">
              <button type="submit" className="booking-confirm-button" disabled={busy || !salonId || !selectedServiceIds.length || !customerName.trim() || (mode === "appointment" && !startAt)}>
                {busy ? "Submitting…" : mode === "appointment" ? (reschedulingAppointmentId ? "Confirm reschedule" : "Confirm appointment") : "Join live queue"}
                <span aria-hidden="true">→</span>
              </button>
            </div>
          </form>
          <Feedback error={error} success={success} />
        </Card>
      </section>
    );
  }

  if (page === "bookings") {
    const activeVisits = data.visits.filter((visit) =>
      activeVisitStatuses.has(visit.status) &&
      !(visit.status === "requested" && visit.appointmentId && !visit.physicalCheckedIn));
    const activeAppointmentIds = new Set(activeVisits.map((visit) => visit.appointmentId).filter(Boolean));
    const trackedVisit = data.visits.find((visit) => visit.id === trackedVisitId);
    const activeAppointments = data.appointments.filter((appointment) =>
      !["cancelled", "completed", "no_show"].includes(appointment.status) &&
      !activeAppointmentIds.has(appointment.id));
    return (
      <section className="workspace customer-bookings">
        <div className="customer-bookings-header">
          <div><p className="eyebrow">Your schedule</p><h1>My bookings</h1><p>Manage appointments and live visits</p></div>
          <div className="booking-header-actions">
            <button type="button" className="booking-qr-button" onClick={() => setPage("qr")} aria-label="Scan salon QR">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2M14 18h2M18 18h2v2h-2z" /></svg>
            </button>
            <button type="button" className="booking-new-button" onClick={() => setPage("book")} aria-label="Book a visit">+</button>
          </div>
        </div>
        <Feedback error={error} />
        <div className="booking-view-tabs" role="tablist" aria-label="Bookings">
          <button type="button" role="tab" aria-selected={bookingView === "active"} className={bookingView === "active" ? "selected" : ""} onClick={() => setBookingView("active")}>Active</button>
          <button type="button" role="tab" aria-selected={bookingView === "upcoming"} className={bookingView === "upcoming" ? "selected" : ""} onClick={() => setBookingView("upcoming")}>Upcoming</button>
        </div>
        {bookingView === "active" && <div className="booking-section">
          <h2>Live visits</h2>
          {activeVisits.length === 0 ? dataLoading ? <div className="loading-inline" role="status">Loading visits…</div> : <EmptyState title="No active visits">Your next queue or walk-in visit will appear here.</EmptyState> :
            <div className="visit-list">{activeVisits.map((visit) => {
              const salon = salons.find((item) => item.id === visit.salonId);
              return (
                <Card className="visit-card" key={visit.id}>
                  <div className="visit-card-main">
                    <div className="visit-title"><div><p className="eyebrow">{salon?.name || "Salon visit"}</p><h2><ServiceName serviceIds={visit.serviceIds} serviceId={visit.serviceId} services={data.services} /></h2></div><StatusPill status={visit.status} /></div>
                    <p className="muted">{visit.channel === "appointment" ? "Appointment" : "Walk-in"} · {formatDate(visit.appointmentAt || visit.createdAt)}</p>
                    {(visit.estimatedWaitMinutes !== undefined || visit.position !== undefined) && (
                      <div className="customer-queue-facts">
                        {visit.estimatedWaitMinutes !== undefined && <span className="wait-estimate">Estimated wait <strong>{visit.estimatedWaitMinutes} min</strong></span>}
                        {visit.position !== undefined && <span className="queue-position">Queue position <strong>{visit.position}</strong></span>}
                      </div>
                    )}
                    {visit.physicalCheckedIn === false && <p className="inline-note">You're not physically checked in yet.</p>}
                  </div>
                  <div className="button-row">
                    <button className="button button-secondary" onClick={() => openTracker(visit.id)}>Track visit</button>
                    {visit.channel === "appointment" && visit.status === "requested" &&
                      <button className="button button-secondary" disabled={busy} onClick={() => markOnTheWay(visit)}>I'm on the way</button>}
                    {visit.physicalCheckedIn === false && ["requested","on_the_way"].includes(visit.status) &&
                      <button className="button button-secondary" disabled={busy} onClick={() => checkInVisit(visit)}>I've arrived</button>}
                    <button className="button button-quiet" disabled={busy} onClick={() => cancelVisit(visit)}>Cancel visit</button>
                  </div>
                </Card>
              );
            })}</div>}
        </div>}
        <div className="booking-section">
          <h2>{bookingView === "active" ? "Upcoming" : "Upcoming appointments"}</h2>
          {activeAppointments.length === 0 ? dataLoading ? <div className="loading-inline" role="status">Loading appointments…</div> : <EmptyState title="No upcoming appointments">Request an appointment time and the salon will confirm it.</EmptyState> :
            <div className="visit-list">{activeAppointments.map((appointment) => {
              const salon = salons.find((item) => item.id === appointment.salonId);
              const linkedVisit = data.visits.find((visit) =>
                visit.appointmentId === appointment.id &&
                visit.status === "requested" &&
                !visit.physicalCheckedIn);
              return (
                <Card className="appointment-card" key={appointment.id}>
                  <div className="visit-card-main">
                    <div className="visit-title"><div><p className="eyebrow">{salon?.name || "Salon appointment"}</p><h3><ServiceName serviceIds={appointment.serviceIds} serviceId={appointment.serviceId} services={data.services} /></h3></div><StatusPill status={appointment.status} /></div>
                    <p className="muted">{formatDate(readField(appointment, "startAt", "startsAt"))}</p>
                  </div>
                  {!["cancelled", "completed", "no_show"].includes(appointment.status) &&
                    <div className="button-row">
                      {linkedVisit && <button className="button button-secondary" disabled={busy} onClick={() => markOnTheWay(linkedVisit)}>I'm on the way</button>}
                      <button className="button button-secondary" disabled={busy} onClick={() => reschedule(appointment)}>Reschedule</button>
                      <button className="button button-quiet" disabled={busy} onClick={() => cancelAppointment(appointment)}>Cancel appointment</button>
                    </div>}
                </Card>
              );
            })}</div>}
        </div>
        {data.visits.some((visit) => visit.estimatedWaitMinutes === undefined && activeVisitStatuses.has(visit.status)) &&
          <p className="privacy-note">A wait estimate is shown only when the API supplies one; this view does not calculate queue timing in the browser.</p>}
        {trackedVisit && (
          <CustomerVisitTracker
            visit={trackedVisit}
            salon={salons.find((item) => item.id === trackedVisit.salonId)}
            services={data.services}
            onClose={() => window.history.back()}
            onTheWay={() => markOnTheWay(trackedVisit)}
            onCheckIn={() => checkInVisit(trackedVisit)}
            onCancel={() => cancelVisit(trackedVisit)}
            busy={busy}
          />
        )}
      </section>
    );
  }

  if (page === "history") {
    const historicalVisits = data.visits.filter((visit) => !activeVisitStatuses.has(visit.status));
    const historicalAppointments = data.appointments.filter((appointment) =>
      ["cancelled", "completed", "no_show"].includes(appointment.status));
    const normalizeHistoryStatus = (status) => {
      if (status === "no-show") return "no_show";
      if (status === "canceled") return "cancelled";
      return status;
    };
    const visibleVisits = historicalVisits.filter((visit) => normalizeHistoryStatus(visit.status) === historyFilter);
    const visibleAppointments = historicalAppointments.filter((appointment) =>
      normalizeHistoryStatus(appointment.status) === historyFilter);
    const hasHistory = visibleVisits.length || visibleAppointments.length;
    return (
      <section className="workspace history-workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Receipts and verified reviews</p><h1>Visit history</h1></div></div>
        <Feedback error={error} success={success} />
        <div className="history-status-tabs" role="tablist" aria-label="Visit history status">
          {[
            ["completed", "Completed"],
            ["cancelled", "Cancelled"],
            ["no_show", "No-show"]
          ].map(([status, label]) => (
            <button
              type="button"
              role="tab"
              aria-selected={historyFilter === status}
              className={historyFilter === status ? "selected" : ""}
              key={status}
              onClick={() => setHistoryFilter(status)}
            >{label}</button>
          ))}
        </div>
        {dataLoading ? <div className="loading-inline" role="status">Loading visit history…</div>
          : hasHistory ? (
            <div className="visit-list">
              {visibleVisits.map((visit) => {
                const salon = salons.find((item) => item.id === visit.salonId);
                const payment = data.payments.find((item) =>
                  (item.visitId || item.visit_id) === visit.id && item.status === "paid");
                const visitDate = visit.appointmentAt || visit.completedAt || visit.createdAt;
                return (
                  <Card className="visit-card history-visit-card" key={`visit-${visit.id}`}>
                    <div className="visit-title"><div><p className="eyebrow">{salon?.name || "Salon visit"}</p><h2><ServiceName serviceIds={visit.serviceIds} serviceId={visit.serviceId} services={data.services} /></h2></div><StatusPill status={visit.status} /></div>
                    <p className="muted">{visitDate ? formatDate(visitDate) : "Date unavailable"}</p>
                    {payment && (
                      <div className="history-payment-summary">
                        <strong>{formatCurrency(payment.amount ?? payment.amountInr)}</strong>
                        <span>Paid at salon · {(payment.method || payment.paymentMethod || "recorded").toUpperCase()}</span>
                        <details className="history-receipt">
                          <summary>Receipt details</summary>
                          <p>Recorded {formatDate(payment.createdAt)}</p>
                          {payment.id && <small>Reference {payment.id}</small>}
                        </details>
                      </div>
                    )}
                    {visit.status === "completed" && (reviewedVisitIds.has(visit.id)
                      ? <p className="inline-note">Review submitted for this visit.</p>
                      : reviewVisitId === visit.id
                        ? <form className="review-form" onSubmit={submitReview}>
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
                        : <button className="button button-secondary" onClick={() => { setReviewVisitId(visit.id); setError(""); setSuccess(""); }}>Leave a review</button>)}
                    <button className="button button-secondary" disabled={!salon} onClick={() => rebook(visit)}>Book again</button>
                  </Card>
                );
              })}
              {visibleAppointments.map((appointment) => {
                const salon = salons.find((item) => item.id === appointment.salonId);
                return (
                  <Card className="appointment-card history-visit-card" key={`appointment-${appointment.id}`}>
                    <div className="visit-title"><div><p className="eyebrow">{salon?.name || "Salon appointment"}</p><h2><ServiceName serviceIds={appointment.serviceIds} serviceId={appointment.serviceId} services={data.services} /></h2></div><StatusPill status={appointment.status} /></div>
                    <p className="muted">{formatDate(readField(appointment, "startAt", "startsAt"))}</p>
                    <button className="button button-secondary" disabled={!salon} onClick={() => rebook(appointment)}>Book again</button>
                  </Card>
                );
              })}
            </div>
          ) : <EmptyState title={`No ${historyFilter === "no_show" ? "no-show" : historyFilter} visits`}>
            Visits with this status will appear here when recorded.
          </EmptyState>}
      </section>
    );
  }

  if (page === "notifications") {
    return (
      <section className="workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Updates</p><h1>Notifications</h1><p>Messages recorded by TrimTime for your account.</p></div><button className="button button-quiet" onClick={() => setPage("profile")}>Back to profile</button></div>
        {data.notifications.length === 0 ? dataLoading ? <div className="loading-inline" role="status">Loading notifications…</div> : <EmptyState title="You're all caught up">New account notifications will show here when available.</EmptyState> :
          <div className="visit-list">{data.notifications.map((notification) => (
            <Card className="notification-card" key={notification.id}>
              <span className="notification-dot" aria-hidden="true" />
              <div><h2>{notification.title || notification.type || "TrimTime update"}</h2><p>{notification.message || notification.body || "Notification details were not provided."}</p><small className="muted">{formatDate(notification.createdAt)}</small></div>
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
    return <OwnerOnboardingScreen setPage={setPage} refresh={refresh} />;
  }

  return <AccountWorkspace user={user} data={data} refresh={refresh} setPage={setPage} onSignOut={signOut} />;
}

function OwnerOnboardingScreen({ setPage, refresh }) {
  const [application, setApplication] = useState(null);
  const [applicationLoading, setApplicationLoading] = useState(true);
  const [applicationError, setApplicationError] = useState("");
  const [applicationBusy, setApplicationBusy] = useState(false);
  const [applicationFeedback, setApplicationFeedback] = useState("");
  const [pin, setPin] = useState(null);
  const [showForm, setShowForm] = useState(false);

  useEffect(() => {
    let active = true;
    request("/api/me/onboarding/application")
      .then((result) => {
        if (!active) return;
        setApplication(result);
        setShowForm(!result || result.status === "correction_requested");
        if (result?.latitude !== undefined && result?.longitude !== undefined) {
          setPin({ latitude: Number(result.latitude), longitude: Number(result.longitude) });
        }
      })
      .catch((requestError) => {
        if (active) setApplicationError(requestError.message);
      })
      .finally(() => {
        if (active) setApplicationLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function submitApplication(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!pin) {
      setApplicationError("Select the salon location on the map.");
      return;
    }
    setApplicationBusy(true);
    setApplicationError("");
    setApplicationFeedback("");
    try {
      const result = await request("/api/onboarding/applications", {
        method: "POST",
        body: JSON.stringify({
          salonName: form.get("salonName"),
          category: form.get("category"),
          address: form.get("address"),
          locality: form.get("locality"),
          city: form.get("city"),
          pinCode: form.get("pinCode"),
          businessPhone: form.get("businessPhone"),
          businessEmail: form.get("businessEmail"),
          contactName: form.get("contactName"),
          latitude: pin.latitude,
          longitude: pin.longitude,
          photoUrls: String(form.get("photoUrls") || "")
            .split(",").map((value) => value.trim()).filter(Boolean),
        }),
      });
      setApplication(result);
      setShowForm(false);
      setApplicationFeedback("Application submitted for secure verification.");
      await refresh?.();
    } catch (requestError) {
      setApplicationError(requestError.message);
    } finally {
      setApplicationBusy(false);
    }
  }

  const status = application?.status;
  const statusLabel = status === "correction_requested"
    ? "Corrections requested"
    : status === "approved"
      ? "Approved"
      : status === "rejected"
        ? "Rejected"
        : "Pending verification";

  return (
    <section className="workspace owner-onboarding-workspace">
      <div className="page-intro compact-intro">
        <div><p className="eyebrow">Salon application</p><h1>Set up your salon</h1><p>Apply for verified owner access. Approval is performed only by a Super Admin.</p></div>
        <button type="button" className="button button-quiet" onClick={() => setPage("profile")}>Back to profile</button>
      </div>
      <Feedback error={applicationError} success={applicationFeedback} />
      {applicationLoading
        ? <div className="loading-inline" role="status">Loading application…</div>
        : application && !showForm
          ? <Card className="owner-onboarding-status">
            <div><p className="eyebrow">Application status</p><h2>{statusLabel}</h2></div>
            <StatusPill status={status || "pending"} />
            <p>{application.salonName}</p>
            <small>{application.address}, {application.locality}, {application.city}</small>
            {application.reviewNotes && <p className="owner-onboarding-review">{application.reviewNotes}</p>}
            {status === "rejected" && <button type="button" className="button" onClick={() => setShowForm(true)}>Submit a new application</button>}
            {status === "approved" && <p className="privacy-note">Approval created the salon and owner membership. Sign out and sign in again to refresh your owner role.</p>}
            {status === "pending" && <p className="privacy-note">Operations unlock only after authorized approval.</p>}
          </Card>
          : <form className="owner-onboarding-form" onSubmit={submitApplication}>
            {application?.reviewNotes && <Card className="owner-onboarding-review">
              <h2>{statusLabel}</h2><p>{application.reviewNotes}</p>
            </Card>}
            <div className="owner-onboarding-tabs" aria-label="Application sections">
              <span className="selected">Business</span><span>Location</span><span>Review</span>
            </div>
            <Card>
              <div className="section-kicker">Business information</div>
              <h2>Salon details</h2>
              <Field label="Salon name" name="salonName" defaultValue={application?.salonName || ""} required />
              <SelectField label="Business category" name="category" defaultValue={application?.category || ""} required>
                <option value="">Choose category</option>
                <option value="Unisex salon">Unisex salon</option>
                <option value="Men's salon">Men's salon</option>
                <option value="Women's salon">Women's salon</option>
                <option value="Barber shop">Barber shop</option>
              </SelectField>
              <Field label="Contact name" name="contactName" defaultValue={application?.contactName || ""} required />
              <Field label="Business phone" name="businessPhone" type="tel" defaultValue={application?.businessPhone || ""} />
              <Field label="Business email" name="businessEmail" type="email" defaultValue={application?.businessEmail || ""} />
            </Card>
            <Card>
              <div className="section-kicker">Branch location</div>
              <h2>Address & map</h2>
              <Field label="Street address" name="address" defaultValue={application?.address || ""} required />
              <div className="field-grid">
                <Field label="Locality" name="locality" defaultValue={application?.locality || ""} />
                <Field label="City" name="city" defaultValue={application?.city || ""} required />
                <Field label="PIN code" name="pinCode" inputMode="numeric" defaultValue={application?.pinCode || ""} />
              </div>
              <Suspense fallback={<MapViewFallback />}>
                <MapView
                  locations={[]}
                  center={pin}
                  userLocation={pin}
                  selectable
                  onPick={setPin}
                  className="owner-onboarding-map"
                />
              </Suspense>
              <p className="map-coordinate-readout">{pin ? `${pin.latitude.toFixed(6)}, ${pin.longitude.toFixed(6)}` : "Tap the map to select the exact branch location."}</p>
              <Field label="Salon photograph URLs (comma-separated)" name="photoUrls" defaultValue={(application?.photoUrls || []).join(", ")} hint="Use HTTPS image URLs. A maximum of six photographs is supported." />
            </Card>
            <Card className="owner-onboarding-review-card">
              <div className="section-kicker">Review</div>
              <h2>Verification status</h2>
              <p>Application status: <strong>{status === "correction_requested" ? statusLabel : "Draft"}</strong>. Operations unlock only after authorized approval.</p>
              <p className="privacy-note">Your customer account cannot grant itself owner access. A Super Admin must approve this application before owner membership is created.</p>
            </Card>
            <button type="submit" className="button owner-onboarding-submit" disabled={applicationBusy || !pin}>
              {applicationBusy ? "Submitting…" : application?.status === "correction_requested" ? "Resubmit corrections" : "Submit for verification"} <span aria-hidden="true">→</span>
            </button>
          </form>}
    </section>
  );
}

function AccountWorkspace({ user, data = {}, refresh, setPage, onSignOut }) {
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
      setSupportFeedback("Your request was sent to TrimTime support.");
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

  const accountName = profile?.displayName || user.displayName || user.name || "TrimTime account";
  const initials = accountName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "T";
  const maskedPhone = user.phone ? `•••• ${user.phone.slice(-4)}` : "Phone number unavailable";
  const complaints = Array.isArray(data.complaints) ? data.complaints : [];
  const settingIcon = <span className="profile-setting-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M5 5h14v14H5z" /><path d="M8 9h8M8 13h8M8 17h5" /></svg></span>;

  if (!isCustomer) {
    return (
      <section className="workspace narrow-workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Your account</p><h1>Profile</h1><p>Verified identity and account role.</p></div></div>
        <Card className="profile-card">
          <div className="profile-avatar">{(user.phone || "T").slice(-2)}</div>
          <div><h2>{user.displayName || user.name || "TrimTime account"}</h2><p className="muted">{maskedPhone}</p><StatusPill status={user.role} /></div>
        </Card>
        {onSignOut && <button type="button" className="profile-signout-button" onClick={() => setSignOutConfirmOpen(true)}>Sign out <span aria-hidden="true">→</span></button>}
        {signOutConfirmOpen && <BottomSheet title="Sign out of TrimTime?" onClose={() => setSignOutConfirmOpen(false)}>
          <div className="profile-preference-form">
            <p className="inline-note">This ends your TrimTime session on this device.</p>
            <div className="button-row">
              <button type="button" className="button" onClick={() => { setSignOutConfirmOpen(false); onSignOut?.(); }}>Sign out</button>
              <button type="button" className="button button-quiet" onClick={() => window.history.back()}>Cancel</button>
            </div>
          </div>
        </BottomSheet>}
      </section>
    );
  }

  return (
    <section className="workspace narrow-workspace profile-workspace">
      <div className="page-intro compact-intro"><div><p className="eyebrow">Personal account</p><h1>Profile</h1></div></div>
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
          {settingIcon}
          <span><strong>Edit profile</strong><small>Name and verified contact</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => { setLocale(profile?.locale || "en"); setLanguageOpen(true); }}>
          {settingIcon}
          <span><strong>Language</strong><small>{profile?.locale === "ta" ? "Tamil" : "English"} · preferred language</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => { setNotificationPreferences(profile?.notificationPreferences || notificationPreferences); setNotificationOpen(true); }}>
          {settingIcon}
          <span><strong>Notifications</strong><small>Booking, queue and promotion preferences</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => setPrivacyOpen(true)}>
          {settingIcon}
          <span><strong>Privacy &amp; account</strong><small>Ask support about your data</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => setPage("onboarding")}>
          {settingIcon}
          <span><strong>Set up a salon</strong><small>Apply for verified owner access</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
        <button type="button" className="profile-setting-row" onClick={() => openSupport("support")}>
          {settingIcon}
          <span><strong>Help &amp; support</strong><small>Contact support and view requests</small></span>
          <span className="profile-setting-chevron" aria-hidden="true">›</span>
        </button>
      </div>
      {complaints.length > 0 && (
        <section className="profile-support-history" aria-labelledby="support-history-title">
          <h2 id="support-history-title">Support requests</h2>
          {complaints.map((complaint) => (
            <Card className="profile-support-item" key={complaint.id}>
              <span>{complaint.details || complaint.description || "Support request"}</span>
              <StatusPill status={complaint.status} />
            </Card>
          ))}
        </section>
      )}
      {onSignOut && <button type="button" className="profile-signout-button" onClick={() => setSignOutConfirmOpen(true)}>Sign out <span aria-hidden="true">→</span></button>}
      {signOutConfirmOpen && <BottomSheet title="Sign out of TrimTime?" onClose={() => setSignOutConfirmOpen(false)}>
        <div className="profile-preference-form">
          <p className="inline-note">This ends your TrimTime session on this device.</p>
          <div className="button-row">
            <button type="button" className="button" onClick={() => { setSignOutConfirmOpen(false); onSignOut?.(); }}>Sign out</button>
            <button type="button" className="button button-quiet" onClick={() => window.history.back()}>Cancel</button>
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
          <p>TrimTime retains account and visit records according to the applicable data-retention policy. Requests are reviewed by support and are not deleted automatically.</p>
          <button type="button" className="profile-setting-row" onClick={() => openSupport("privacy_request")}>
            {settingIcon}<span><strong>Request data export or review</strong><small>Ask support about your account data</small></span><span className="profile-setting-chevron" aria-hidden="true">›</span>
          </button>
          <button type="button" className="profile-setting-row profile-delete-row" onClick={() => {
            setPrivacyOpen(false);
            setDeleteConfirmed(false);
            setDeleteOpen(true);
          }}>
            {settingIcon}<span><strong>Request account deletion</strong><small>Creates a confirmed support request</small></span><span className="profile-setting-chevron" aria-hidden="true">›</span>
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
        title={supportType === "privacy_request" ? "Privacy & account support" : "Help & support"}
        onClose={() => setSupportOpen(false)}
      >
        <form className="profile-edit-form" onSubmit={submitSupport}>
          <p className="inline-note">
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

function OwnerWorkspace({ page, data, user, refresh, setPage, signOut, dataLoading }) {
  const [salonId, setSalonId] = useState("");
  const [queue, setQueue] = useState([]);
  const [ownerSnapshot, setOwnerSnapshot] = useState(null);
  const [ownerSnapshotError, setOwnerSnapshotError] = useState("");
  const [queueError, setQueueError] = useState("");
  const [queueBusy, setQueueBusy] = useState(false);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [ownerPublicToken, setOwnerPublicToken] = useState("");
  const [ownerPublicQueue, setOwnerPublicQueue] = useState(null);
  const [ownerPublicError, setOwnerPublicError] = useState("");
  const [ownerPublicLoading, setOwnerPublicLoading] = useState(false);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerReviewTab, setCustomerReviewTab] = useState("customers");
  const [appointmentView, setAppointmentView] = useState("day");
  const [calendarDate, setCalendarDate] = useState(dateAtTimezone());
  const [ownerReportTab, setOwnerReportTab] = useState("reports");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [policy, setPolicy] = useState(null);
  const [policyError, setPolicyError] = useState("");
  const [salonPin, setSalonPin] = useState(null);
  const [newSalonPin, setNewSalonPin] = useState(null);
  const [branches, setBranches] = useState([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [branchHoursDraft, setBranchHoursDraft] = useState([]);
  const [branchHoursLoading, setBranchHoursLoading] = useState(false);
  const [scheduleBarberId, setScheduleBarberId] = useState("");
  const [scheduleRows, setScheduleRows] = useState([]);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleError, setScheduleError] = useState("");
  const [visitMode, setVisitMode] = useState(null);
  const [ownerAppointmentCustomer, setOwnerAppointmentCustomer] = useState("");
  const [ownerAppointmentServiceId, setOwnerAppointmentServiceId] = useState("");
  const [ownerAppointmentBarberId, setOwnerAppointmentBarberId] = useState("");
  const [ownerAppointmentDate, setOwnerAppointmentDate] = useState(dateAtTimezone());
  const [ownerAppointmentSlots, setOwnerAppointmentSlots] = useState([]);
  const [ownerAppointmentSlot, setOwnerAppointmentSlot] = useState(null);
  const [ownerAvailabilityLoading, setOwnerAvailabilityLoading] = useState(false);
  const [ownerAvailabilityError, setOwnerAvailabilityError] = useState("");
  const queueBusyRef = useRef(false);
  const queueScopeRef = useRef("");
  const salons = data.salons || [];
  const salon = salons.find((item) => item.id === salonId);
  const selectedBranch = branches.find((item) => item.id === selectedBranchId)
    || branches.find((item) => item.id === salon?.branchId)
    || null;
  const services = data.services.filter((item) =>
    item.salonId === salonId && item.active !== false && (!salon?.branchId || item.branchId === salon.branchId));
  const barbers = data.barbers.filter((item) =>
    item.salonId === salonId && item.active !== false && (!salon?.branchId || item.branchId === salon.branchId));
  const categories = data.serviceCategories || [];
  const selectedScheduleBarberId = barbers.some((item) => item.id === scheduleBarberId)
    ? scheduleBarberId
    : barbers[0]?.id || "";

  useEffect(() => {
    if (!salonId && salons.length) setSalonId(salons[0].id);
  }, [salonId, salons]);

  useEffect(() => {
    if (page !== "owner-salons" || !salonId) {
      setBranches([]);
      setSelectedBranchId("");
      return undefined;
    }
    let active = true;
    setBranchesLoading(true);
    request(`/api/me/salons/${salonId}/branches`)
      .then((result) => {
        if (!active) return;
        const nextBranches = Array.isArray(result) ? result : [];
        setBranches(nextBranches);
        setSelectedBranchId((current) =>
          nextBranches.some((branch) => branch.id === current)
            ? current
            : nextBranches.find((branch) => branch.id === salon?.branchId)?.id || nextBranches[0]?.id || "");
      })
      .catch((requestError) => {
        if (active) {
          setBranches([]);
          setError(requestError.message);
        }
      })
      .finally(() => { if (active) setBranchesLoading(false); });
    return () => { active = false; };
  }, [page, salonId, salon?.branchId]);

  useEffect(() => {
    if (page !== "owner-salons" || !salonId || !selectedBranch) {
      setBranchHoursDraft([]);
      return undefined;
    }
    let active = true;
    setBranchHoursDraft([]);
    setBranchHoursLoading(true);
    request(`/api/me/salons/${salonId}/branches/${selectedBranch.id}/working-hours`)
      .then((result) => { if (active) setBranchHoursDraft(Array.isArray(result) ? result : []); })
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
    setOwnerAppointmentDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setCalendarDate(dateAtTimezone(salon?.timezone || "Asia/Kolkata"));
    setOwnerAppointmentSlot(null);
  }, [page, salonId, salon?.timezone]);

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
      serviceIds:ownerAppointmentServiceId,
      date:ownerAppointmentDate,
    });
    if (salon?.branchId) params.set("branchId",salon.branchId);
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
  },[page,visitMode,salonId,salon?.branchId,ownerAppointmentDate,ownerAppointmentServiceId,ownerAppointmentBarberId]);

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
  }, [page, salonId, selectedBranch?.id, selectedBranch?.latitude, selectedBranch?.longitude,
    salon?.latitude, salon?.longitude, salon?.branchLatitude, salon?.branchLongitude]);

  useEffect(() => {
    setError("");
    setSuccess("");
    setQueueError("");
  }, [page]);

  useEffect(() => {
    if (page !== "owner-qr" || !salonId) {
      setOwnerPublicToken("");
      setOwnerPublicQueue(null);
      setOwnerPublicError("");
      return undefined;
    }
    let active = true;
    setOwnerPublicLoading(true);
    setOwnerPublicError("");
    request(`/api/me/salons/${salonId}/public-token`, {
      method: "POST",
      body: JSON.stringify({ branchId: salon?.branchId || null }),
    })
      .then((result) => { if (active) setOwnerPublicToken(result.token || ""); })
      .catch((requestError) => { if (active) setOwnerPublicError(requestError.message); })
      .finally(() => { if (active) setOwnerPublicLoading(false); });
    return () => { active = false; };
  }, [page, salonId, salon?.branchId]);

  useEffect(() => {
    if (!ownerPublicToken) {
      setOwnerPublicQueue(null);
      return undefined;
    }
    let active = true;
    setOwnerPublicLoading(true);
    setOwnerPublicError("");
    request(`/api/public/queue/${encodeURIComponent(ownerPublicToken)}`)
      .then((result) => { if (active) setOwnerPublicQueue(result); })
      .catch((requestError) => { if (active) setOwnerPublicError(requestError.message); })
      .finally(() => { if (active) setOwnerPublicLoading(false); });
    return () => { active = false; };
  }, [ownerPublicToken]);

  useEffect(() => {
    if (page !== "owner-queue") setSelectedVisitId("");
  }, [page]);

  async function loadQueue() {
    if (!salonId || queueBusyRef.current) return;
    const requestScope = `${salonId}:${salon?.branchId || ""}`;
    queueBusyRef.current = true;
    setQueueBusy(true);
    setQueueError("");
    try {
      const branch = salon?.branchId ? `?branchId=${encodeURIComponent(salon.branchId)}` : "";
      const result = await request(`/api/engine/salons/${salonId}/queue${branch}`);
      if (queueScopeRef.current === requestScope) setQueue(result);
    } catch (requestError) {
      if (queueScopeRef.current === requestScope) setQueueError(requestError.message);
    } finally {
      queueBusyRef.current = false;
      setQueueBusy(false);
    }
  }

  useEffect(() => {
    if (!["owner-home", "owner-queue"].includes(page) || !salonId) {
      queueScopeRef.current = "";
      setQueue([]);
      return undefined;
    }
    queueScopeRef.current = `${salonId}:${salon?.branchId || ""}`;
    setQueue([]);
    void loadQueue();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadQueue();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [page, salonId, salon?.branchId]);

  useEffect(() => {
    if (page !== "owner-home" || !salon) {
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
        if (salon.branchId) {
          setOwnerSnapshot(locations.find((item) => item.branchId === salon.branchId) || null);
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
  }, [page, salonId, salon?.name, salon?.branchId]);

  useEffect(() => {
    if (page !== "owner-policy" || !salonId || salon?.branchId) return undefined;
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
      await action();
      setSuccess(successMessage);
      await refresh();
      if (["owner-home", "owner-queue"].includes(page)) await loadQueue();
    } catch (actionError) {
      setError(actionError.message);
    } finally {
      setBusy(false);
    }
  }

  async function createSalon(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    await runAction(async () => {
      await request("/api/salons", {
        method: "POST",
        body: JSON.stringify({
          name: form.get("name"),
          address: form.get("address"),
          locality: form.get("locality"),
          city: form.get("city"),
          pinCode: form.get("pinCode"),
          latitude: newSalonPin?.latitude ?? null,
          longitude: newSalonPin?.longitude ?? null
        })
      });
      formElement.reset();
      setNewSalonPin(null);
    }, "Salon submitted. New salons may need activation before appearing to customers.");
  }

  async function saveSalonPin() {
    if (!salon || !salonPin) return;
    await runAction(async () => {
      await request(`/api/me/salons/${salon.id}/location`, {
        method: "PATCH",
        body: JSON.stringify({
          branchId: selectedBranch?.id || salon.branchId || null,
          latitude: salonPin.latitude,
          longitude: salonPin.longitude
        })
      });
      if (selectedBranch) {
        setBranches((current) => current.map((branch) => branch.id === selectedBranch.id
          ? { ...branch, latitude: salonPin.latitude, longitude: salonPin.longitude }
          : branch));
      }
    }, "Salon map pin saved.");
  }

  async function createBranch(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    await runAction(async () => {
      const created = await request(`/api/me/salons/${salonId}/branches`, {
        method: "POST",
        body: JSON.stringify({
          name: form.get("branchName"),
          address: form.get("branchAddress"),
          locality: form.get("branchLocality"),
          city: form.get("branchCity"),
          pinCode: form.get("branchPinCode"),
          timezone: form.get("branchTimezone"),
        })
      });
      setBranches((current) => [...current.filter((branch) => branch.id !== created.id), created]);
      setSelectedBranchId(created.id);
      formElement.reset();
    }, "Branch created. Add its opening hours and map pin before publishing.");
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

  async function saveBranchHours(event) {
    event.preventDefault();
    if (!salon || !selectedBranch) return;
    await runAction(async () => {
      const saved = await request(`/api/me/salons/${salon.id}/branches/${selectedBranch.id}/working-hours`, {
        method: "PUT",
        body: JSON.stringify({ hours: branchHoursDraft })
      });
      setBranchHoursDraft(saved);
    }, "Branch opening hours saved.");
  }

  function addBranchHour() {
    setBranchHoursDraft((current) => [...current, {
      weekday: 1,
      opensAt: "09:00",
      closesAt: "18:00"
    }]);
  }

  async function createService(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    await runAction(async () => {
      await request("/api/services", {
        method: "POST",
        body: JSON.stringify({
          salonId,
          branchId: salon?.branchId || undefined,
          name: form.get("name"),
          duration: Number(form.get("duration")),
          price: Number(form.get("price")),
          categoryId: form.get("categoryId") || null
        })
      });
      formElement.reset();
    }, "Service added.");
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

  async function updateService(service,event) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    await runAction(async()=>{
      await request(`/api/services/${service.id}`,{
        method:"PATCH",
        body:JSON.stringify({
          name:String(form.get("name")).trim(),
          duration:Number(form.get("duration")),
          price:Number(form.get("price")),
          categoryId:String(form.get("categoryId")||"")||null,
        }),
      });
    },`${service.name} updated.`);
  }

  async function createBarber(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    await runAction(async () => {
      await request("/api/barbers", {
        method: "POST",
        body: JSON.stringify({
          salonId,
          branchId: salon?.branchId || undefined,
          name: form.get("name")
        })
      });
      formElement.reset();
    }, "Barber directory entry added. Login access still requires trusted account provisioning.");
  }

  async function createManualVisit(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    await runAction(async () => {
      await request("/api/engine/visits", {
        method: "POST",
        body: JSON.stringify({
          salonId,
          customer: form.get("customer"),
          channel: "walk_in",
          status: "checked_in",
          physicalCheckedIn: true,
          serviceIds: [form.get("serviceId")],
          preferredBarberId: form.get("barberId") || null
        })
      });
      formElement.reset();
      setVisitMode(null);
    }, "Walk-in visit added to the server queue.");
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
    await runAction(async () => {
      await request(`/api/engine/visits/${visit.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
    }, `Visit marked ${status.replaceAll("_", " ")}.`);
  }

  async function recordVisitPayment(event, visit) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await runAction(async () => {
      await request(`/api/engine/visits/${visit.id}/payment`, {
        method: "POST",
        body: JSON.stringify({
          amount: Number(form.get("amount")),
          method: form.get("method"),
        }),
      });
    }, "Cash/UPI payment record saved for the completed visit.");
  }

  async function checkInVisit(visit) {
    await runAction(async () => {
      await request(`/api/engine/visits/${visit.id}/check-in`, { method: "POST" });
    }, "Customer checked in.");
  }

  async function assignBarber(visit, barberId) {
    if (!barberId) return;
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

  async function createOwnerAppointment(event) {
    event.preventDefault();
    if (!ownerAppointmentSlot) return;
    await runAction(async()=>{
      await request("/api/engine/appointments",{
        method:"POST",
        body:JSON.stringify({
          salonId,branchId:salon?.branchId||null,
          customer:ownerAppointmentCustomer.trim(),
          serviceIds:[ownerAppointmentServiceId],
          barberId:ownerAppointmentBarberId||ownerAppointmentSlot.barberId,
          startAt:ownerAppointmentSlot.startAt,
        }),
      });
      setVisitMode(null);
      setOwnerAppointmentCustomer("");
      setOwnerAppointmentSlot(null);
    },"Guest appointment created in the unified visit lifecycle.");
  }

  const scopedAppointments = data.appointments.filter((item) => item.salonId === salonId);
  const scopedVisits = data.visits.filter((item) => item.salonId === salonId);
  const liveQueueIds = new Set(queue.map((visit) => visit.id));
  const inServiceVisits = scopedVisits
    .filter((visit) => ["serving", "paused"].includes(visit.status) && !liveQueueIds.has(visit.id))
    .sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt));
  const operationalVisits = [...inServiceVisits, ...queue];
  const ownerPublicQueueUrl = ownerPublicToken
    ? `${API_BASE_URL}/api/public/queue/${encodeURIComponent(ownerPublicToken)}`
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
  const calendarAppointments = scopedAppointments.filter((appointment) => {
    const startAt = readField(appointment, "startAt", "startsAt", "appointmentAt");
    return startAt && dateAtTimezone(salon?.timezone || "Asia/Kolkata", new Date(startAt)) === calendarDate;
  }).sort((left, right) => new Date(readField(left, "startAt", "startsAt", "appointmentAt"))
    - new Date(readField(right, "startAt", "startsAt", "appointmentAt")));
  const selectedVisit = operationalVisits.find((visit) => visit.id === selectedVisitId) || null;
  const dashboardTimezone = salon?.timezone || "Asia/Kolkata";
  const dashboardToday = dateAtTimezone(dashboardTimezone);
  const dashboardYesterday = dateOffset(dashboardToday, -1);
  const dashboardPayments = (data.payments || []).filter((payment) =>
    readField(payment, "salonId", "salon_id") === salonId
    && payment.status === "paid"
    && (!salon?.branchId || readField(payment, "branchId", "branch_id") === salon.branchId));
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
  const visitsToday = scopedVisits.filter((visit) => {
    const createdAt = readField(visit, "createdAt", "created_at");
    return createdAt && !Number.isNaN(new Date(createdAt).getTime())
      && dateAtTimezone(dashboardTimezone, new Date(createdAt)) === dashboardToday;
  }).length;
  const dashboardQueue = queue.filter((visit) => readField(visit, "physicalCheckedIn", "physical_checked_in") !== false
    && ["checked_in", "waiting", "assigned", "serving", "paused"].includes(visit.status));
  const checkedInQueue = dashboardQueue.filter((visit) =>
    ["checked_in", "waiting", "assigned"].includes(visit.status));
  const availableBarberCount = ownerSnapshot?.availableBarberCount;
  const revenueChange = revenueYesterday > 0
    ? Math.round(((revenueToday - revenueYesterday) / revenueYesterday) * 100)
    : null;
  const greetingHour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: dashboardTimezone,
    hour: "2-digit",
    hourCycle: "h23"
  }).format(new Date()));
  const greeting = greetingHour < 12 ? "Good morning" : greetingHour < 17 ? "Good afternoon" : "Good evening";
  const greetingName = (user?.displayName || user?.name || "").trim().split(/\s+/)[0];

  if (page === "owner-account") {
    return <AccountWorkspace user={user} data={data} refresh={refresh} setPage={setPage} onSignOut={signOut} />;
  }

  if (page === "owner-more") {
    const destinations = [
      { id: "owner-account", title: "Account", description: "Review your authenticated salon owner account." },
      { id: "owner-team", title: "Team & services", description: "Manage the salon's current barber and service directory." },
      { id: "owner-schedules", title: "Barber schedules", description: "Set recurring weekly availability used by appointment booking." },
      { id: "owner-time-away", title: "Time away", description: "Record barber breaks and unexpected unavailability." },
      { id: "owner-policy", title: "Queue policy", description: "Review the configured hybrid scheduling policy." },
      { id: "owner-salons", title: "Salons & branches", description: "View authorized locations and set their map pins." },
      { id: "owner-customers", title: "Customers & feedback", description: "Review authorized customer visit history and verified feedback." },
      { id: "owner-qr", title: "QR & public display", description: "Generate a signed branch queue token and public board." },
      { id: "owner-reports", title: "Reports", description: "Review the operational information currently available." }
    ];
    return (
      <section className="workspace">
        <div className="page-intro compact-intro">
          <div><p className="eyebrow">Salon owner</p><h1>More</h1><p>Additional setup and operational tools for your authorized salon.</p></div>
        </div>
        <div className="more-navigation-grid">
          {destinations.map((destination) => (
            <button type="button" className="more-navigation-card" key={destination.id} onClick={() => setPage(destination.id)}>
              <span className="section-kicker">Salon tools</span>
              <strong>{destination.title}</strong>
              <span>{destination.description}</span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  function appointmentForm() {
    return (
      <form className="stack-form" onSubmit={createOwnerAppointment}>
        <Field label="Customer name" value={ownerAppointmentCustomer} onChange={(event)=>setOwnerAppointmentCustomer(event.target.value)} required />
        <SelectField label="Service" value={ownerAppointmentServiceId} onChange={(event)=>setOwnerAppointmentServiceId(event.target.value)} required>
          <option value="">Choose service</option>
          {services.map((item)=><option key={item.id} value={item.id}>{item.name} · {item.durationMinutes||item.duration||30} min</option>)}
        </SelectField>
        <SelectField label="Preferred barber" value={ownerAppointmentBarberId} onChange={(event)=>setOwnerAppointmentBarberId(event.target.value)}>
          <option value="">Any available barber</option>
          {barbers.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}
        </SelectField>
        <Field label={`Appointment date (${salon?.timezone||"Asia/Kolkata"})`} type="date" min={dateAtTimezone(salon?.timezone||"Asia/Kolkata")} value={ownerAppointmentDate} onChange={(event)=>{setOwnerAppointmentDate(event.target.value);setOwnerAppointmentSlot(null);}} required />
        <div className="availability-picker">
          <h3>Available appointment times</h3>
          {ownerAvailabilityLoading?<p className="loading-inline" role="status">Checking live barber schedules…</p>
            :ownerAvailabilityError?<p className="inline-error" role="alert">{ownerAvailabilityError}</p>
              :ownerAppointmentSlots.length>0?<div className="availability-slot-list">
                {ownerAppointmentSlots.map((slot)=>{
                  const selected=ownerAppointmentSlot?.startAt===slot.startAt&&ownerAppointmentSlot?.barberId===slot.barberId;
                  const time=new Intl.DateTimeFormat(undefined,{timeZone:salon?.timezone||"Asia/Kolkata",hour:"numeric",minute:"2-digit"}).format(new Date(slot.startAt));
                  return <button type="button" className={`availability-slot ${selected?"selected":""}`} key={`${slot.barberId}:${slot.startAt}`} aria-pressed={selected} onClick={()=>setOwnerAppointmentSlot(slot)}>
                    <span>{time}</span><small>{barbers.find((barber)=>barber.id===slot.barberId)?.name||slot.barberName||"Available barber"}</small>
                  </button>;
                })}
              </div>:ownerAppointmentServiceId?<p className="inline-note">No appointment slots are available for the selected date and service.</p>
                :<p className="inline-note">Choose a service to check live availability.</p>}
        </div>
        <button type="submit" className="button" disabled={busy||!ownerAppointmentCustomer.trim()||!ownerAppointmentServiceId||!ownerAppointmentSlot}>
          {busy?"Saving…":"Create appointment"}
        </button>
        <p className="privacy-note">The selected slot is revalidated by the server before creating the appointment and linked visit.</p>
      </form>
    );
  }

  if (page === "owner-home") {
    return (
      <section className="workspace owner-dashboard">
        <div className="owner-dashboard-top">
          <SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} />
          <button type="button" className="owner-avatar" onClick={() => setPage("owner-more")} aria-label="Open salon settings">{(greetingName || "T").slice(0, 1).toUpperCase()}</button>
        </div>
        {dataLoading ? <div className="loading-inline" role="status">Loading authorized salon operations…</div> : salons.length === 0
          ? <EmptyState title="No salon memberships found">Create a salon or ask its owner to grant your account access.</EmptyState>
          : <>
            <header className="owner-dashboard-heading">
              <p className="eyebrow">Salon operations</p>
              <h1>{greetingName ? `${greeting}, ${greetingName}` : "Welcome back."}</h1>
              <p>{salon?.branchAddress || salon?.address || "Address not published"}
                {ownerSnapshot?.isOpen === true && <span className="owner-open-badge">
                  Open{ownerSnapshot.branchCount > 1 ? ` · ${ownerSnapshot.openBranchCount}/${ownerSnapshot.branchCount} branches` : ""}
                </span>}
                {ownerSnapshot?.isOpen === false && <span className="owner-closed-badge">Closed</span>}
                {!ownerSnapshot && !ownerSnapshotError && <span className="owner-status-note">Hours unavailable</span>}
                {ownerSnapshotError && <span className="owner-status-note">Status unavailable</span>}
              </p>
            </header>
            <Feedback error={queueError || ownerSnapshotError} />
            <Card className="owner-revenue-card">
              <div>
                <span className="owner-revenue-label">Revenue collected today</span>
                <strong>{formatCurrency(revenueToday)}</strong>
                <div className="owner-revenue-meta">
                  <span>{visitsToday} visits today</span>
                  {revenueChange !== null && <span>{revenueChange >= 0 ? "+" : ""}{revenueChange}% vs yesterday</span>}
                  {revenueToday === 0 && <span>Recorded payments only</span>}
                </div>
              </div>
              <div className="owner-revenue-mark" aria-hidden="true">↗</div>
            </Card>
            <div className="owner-dashboard-metrics">
              <button type="button" className="owner-dashboard-metric owner-waiting-metric" onClick={() => setPage("owner-queue")}>
                <span className="owner-metric-icon" aria-hidden="true">◎</span>
                <span><strong>{checkedInQueue.length}</strong><small>Waiting</small></span><span className="owner-metric-chevron" aria-hidden="true">›</span>
              </button>
              <button type="button" className="owner-dashboard-metric owner-barber-metric" onClick={() => setPage("owner-schedules")}>
                <span className="owner-metric-icon" aria-hidden="true">✂</span>
                <span><strong>{availableBarberCount === undefined ? "—" : `${availableBarberCount} / ${barbers.length}`}</strong><small>Barbers free</small></span><span className="owner-metric-chevron" aria-hidden="true">›</span>
              </button>
            </div>
            <div className="owner-dashboard-actions">
              <button type="button" className="owner-add-walkin" onClick={() => { setVisitMode("walk_in"); setPage("owner-queue"); }}><span aria-hidden="true">＋</span>Add walk-in</button>
              <button type="button" className="owner-booking-action" onClick={() => setPage("owner-appointments")}><span aria-hidden="true">▦</span>Appointments</button>
            </div>
            <div className="section-heading owner-live-heading">
              <div><p className="eyebrow">Live operations</p><h2>Live queue</h2></div>
              <button type="button" className="owner-view-all" onClick={() => setPage("owner-queue")}>View all <span aria-hidden="true">›</span></button>
            </div>
            {queueBusy && dashboardQueue.length === 0
              ? <div className="loading-inline" role="status">Loading the live queue…</div>
              : dashboardQueue.length === 0
                ? <EmptyState title={queueError ? "Queue unavailable" : "Queue is clear"}>{queueError || "There are no physically checked-in active visits right now."}</EmptyState>
                : <div className="owner-dashboard-queue">
                  {dashboardQueue.slice(0, 3).map((visit) => (
                    <button type="button" className="owner-dashboard-queue-row" key={visit.id} onClick={() => setPage("owner-queue")}>
                      <span className="owner-queue-position">{visit.position ?? "—"}</span>
                      <span className="owner-queue-customer"><strong>{visit.customer || visit.customerName || "Customer"}</strong><small><ServiceName serviceIds={visit.serviceIds} services={services} /></small></span>
                      {visit.estimatedWaitMinutes !== undefined && <span className="owner-queue-wait">{visit.estimatedWaitMinutes} min</span>}
                      <StatusPill status={readField(visit, "physicalCheckedIn", "physical_checked_in") ? visit.status : "on_the_way"} />
                      <span aria-hidden="true">›</span>
                    </button>
                  ))}
                </div>}
            <div className="section-heading owner-team-heading">
              <div><p className="eyebrow">Team</p><h2>Team today</h2></div>
              <button type="button" className="owner-view-all" onClick={() => setPage("owner-schedules")}>Schedules <span aria-hidden="true">›</span></button>
            </div>
            {barbers.length === 0
              ? <p className="inline-note">No active barbers are listed for this authorized salon.</p>
              : <div className="owner-team-strip">{barbers.slice(0, 5).map((barber) => (
                <button type="button" className="owner-team-member" key={barber.id} onClick={() => setPage("owner-schedules")}>
                  <span>{(barber.name || "B").trim().slice(0, 1).toUpperCase()}</span><strong>{barber.name}</strong><small>View schedule</small>
                </button>
              ))}</div>}
          </>}
      </section>
    );
  }

  if (page === "owner-salons") {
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
    return (
      <section className="workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Locations</p><h1>Your salons</h1><p>Only salons where your account has server-verified membership are shown.</p></div></div>
        <Feedback error={error} success={success} />
        {salons.length > 0 && <div className="owner-location-selector"><SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} /></div>}
        {salon && <Card className="branch-management-card">
          <div className="section-kicker">Branch management</div>
          <h2>Locations & opening hours</h2>
          {branchesLoading ? <div className="loading-inline" role="status">Loading authorized branches…</div> : branches.length > 0 ? (
            <SelectField label="Selected branch" value={selectedBranch?.id || ""} onChange={(event) => setSelectedBranchId(event.target.value)}>
              {branches.map((branch) => <option value={branch.id} key={branch.id}>{branch.name}</option>)}
            </SelectField>
          ) : <EmptyState title="No branches found">Create the first branch for this salon.</EmptyState>}
          {canCreateBranch && <form className="stack-form branch-form" onSubmit={createBranch}>
            <h3>Add a branch</h3>
            <Field label="Branch name" name="branchName" required />
            <Field label="Street address" name="branchAddress" />
            <div className="field-grid">
              <Field label="Locality" name="branchLocality" />
              <Field label="City" name="branchCity" />
              <Field label="PIN code" name="branchPinCode" inputMode="numeric" />
              <Field label="Time zone" name="branchTimezone" defaultValue="Asia/Kolkata" required />
            </div>
            <button type="submit" className="button" disabled={busy || !salonId}>{busy ? "Saving…" : "Create branch"}</button>
          </form>}
          {selectedBranch && canManageBranches && <>
            <form className="stack-form branch-form" key={`branch-${selectedBranch.id}`} onSubmit={updateBranch}>
              <h3>Edit branch details</h3>
              <Field label="Branch name" name="branchName" defaultValue={selectedBranch.name} required />
              <Field label="Street address" name="branchAddress" defaultValue={selectedBranch.address || ""} />
              <div className="field-grid">
                <Field label="Locality" name="branchLocality" defaultValue={selectedBranch.locality || ""} />
                <Field label="City" name="branchCity" defaultValue={selectedBranch.city || ""} />
                <Field label="PIN code" name="branchPinCode" defaultValue={selectedBranch.pinCode || ""} inputMode="numeric" />
              </div>
              <button type="submit" className="button button-secondary" disabled={busy}>{busy ? "Saving…" : "Save branch details"}</button>
            </form>
            <form className="stack-form branch-form" onSubmit={saveBranchHours}>
              <div><h3>Weekly opening hours</h3><p className="muted">Leave a day without a period to mark the branch closed. Split shifts are supported.</p></div>
              {branchHoursLoading ? <div className="loading-inline" role="status">Loading opening hours…</div> : <>
                {branchHoursDraft.map((period, index) => (
                  <div className="branch-hours-row" key={`${period.weekday}-${period.opensAt}-${index}`}>
                    <SelectField label="Day" value={period.weekday} onChange={(event) => setBranchHoursDraft((current) => current.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, weekday: Number(event.target.value) } : item))}>
                      {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
                        .map((day, weekday) => <option value={weekday} key={day}>{day}</option>)}
                    </SelectField>
                    <Field label="Opens" type="time" value={period.opensAt} onChange={(event) => setBranchHoursDraft((current) => current.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, opensAt: event.target.value } : item))} />
                    <Field label="Closes" type="time" value={period.closesAt} onChange={(event) => setBranchHoursDraft((current) => current.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, closesAt: event.target.value } : item))} />
                    <button type="button" className="button button-secondary" aria-label="Remove opening period" onClick={() =>
                      setBranchHoursDraft((current) => current.filter((_item, itemIndex) => itemIndex !== index))}>Remove</button>
                  </div>
                ))}
                <div className="button-row">
                  <button type="button" className="button button-secondary" onClick={addBranchHour}>Add opening period</button>
                  <button type="submit" className="button" disabled={busy}>{busy ? "Saving…" : "Save opening hours"}</button>
                </div>
              </>}
            </form>
          </>}
        </Card>}
        <div className="split-layout">
          <div className="visit-list">{dataLoading ? <div className="loading-inline" role="status">Loading salon memberships…</div> : salons.length === 0 ? <EmptyState title="No salons yet">Add a salon to start setting up your operation.</EmptyState> :
            salons.map((item) => <Card className="salon-row" key={item.id}><div><p className="eyebrow">{item.membershipRole || "Member"}</p><h2>{item.name}</h2><p className="muted">{item.branchAddress || item.address || "Address not provided"}</p></div><StatusPill status={item.status || "active"} /></Card>)}
            {salon && <Card className="owner-map-picker"><div className="section-kicker">Branch map pin</div><h2>{selectedBranch?.name || salon.branchName || salon.name}</h2><p className="muted">Choose the actual branch location. Coordinates are saved only after confirmation.</p>
              <Suspense fallback={<MapViewFallback />}>
                <MapView locations={locationRecord} center={salonPin || locationRecord[0]} userLocation={salonPin} selectable onPick={setSalonPin} />
              </Suspense>
              <p className="map-coordinate-readout">{salonPin ? `${salonPin.latitude.toFixed(6)}, ${salonPin.longitude.toFixed(6)}` : "No coordinates saved"}</p>
              <button type="button" className="button" disabled={busy || !salonPin} onClick={saveSalonPin}>Save branch pin</button>
            </Card>}
          </div>
          <Card>
            <div className="section-kicker">New location</div><h2>Add a salon</h2>
            <form className="stack-form" onSubmit={createSalon}>
              <Field label="Salon name" name="name" required />
              <Field label="Street address" name="address" placeholder="Street address" />
              <Field label="Locality" name="locality" />
              <Field label="City" name="city" />
              <Field label="PIN code" name="pinCode" inputMode="numeric" />
              <div><p className="field-hint">Optionally select the actual salon location on the map.</p>
                <Suspense fallback={<MapViewFallback />}>
                  <MapView locations={[]} center={newSalonPin} userLocation={newSalonPin} selectable onPick={setNewSalonPin} />
                </Suspense>
                <p className="map-coordinate-readout">{newSalonPin ? `${newSalonPin.latitude.toFixed(6)}, ${newSalonPin.longitude.toFixed(6)}` : "No map pin selected"}</p>
              </div>
              <button className="button" type="submit" disabled={busy}>{busy ? "Saving…" : "Submit salon"}</button>
            </form>
            <p className="inline-note">New salons may remain pending until an administrator activates them.</p>
          </Card>
        </div>
      </section>
    );
  }

  if (page === "owner-queue") {
    return (
      <section className="workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Live operations</p><h1>Queue control</h1><p>Queue decisions and estimates come from the server; changes are saved before this view refreshes.</p></div></div>
        <div className="queue-toolbar">
          <SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} />
          <span className="live-indicator"><i /> {queueBusy ? "Updating" : "Auto-refresh every 15s"}</span>
        </div>
        <Feedback error={error || queueError} success={success} />
        {salonId && <button type="button" className="button" onClick={() => { setError(""); setVisitMode("walk_in"); }}>＋ Add visit</button>}
        {salonId && visitMode && (
          <BottomSheet title="Add visit" onClose={() => setVisitMode(null)}>
            <div className="visit-mode-picker">
              <button type="button" disabled={busy} aria-pressed={visitMode === "walk_in"} onClick={() => setVisitMode("walk_in")}>Walk-in</button>
              <button type="button" disabled={busy} aria-pressed={visitMode === "appointment"} onClick={() => setVisitMode("appointment")}>Appointment</button>
            </div>
            <Feedback error={error} />
            {visitMode === "appointment" ? appointmentForm() : (
            <form className="stack-form" onSubmit={createManualVisit}>
              <p className="inline-note">Only check in guests who are already at the salon.</p>
              <Field label="Customer name" name="customer" required />
              <SelectField label="Service" name="serviceId" required><option value="">Choose service</option>{services.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField>
              <SelectField label="Preferred barber" name="barberId"><option value="">Any available</option>{barbers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField>
              <button className="button" type="submit" disabled={busy || services.length === 0}>{busy ? "Adding…" : "Add to queue"}</button>
            </form>
            )}
          </BottomSheet>
        )}
        {operationalVisits.length === 0 ? queueBusy ? <div className="loading-inline" role="status">Loading the live queue…</div> : <EmptyState title={queueError ? "Queue unavailable" : "Queue is clear"}>{queueError || "There are no active visits for this salon right now."}</EmptyState> :
          <div className="visit-list">{operationalVisits.map((visit) => (
            <Card className="queue-card" key={visit.id}>
              <div className="queue-card-header">
                <div className="queue-number">{visit.position ?? "—"}</div>
                <div className="queue-identity"><p className="eyebrow">{visit.channel || "visit"} · {formatDate(visit.createdAt)}</p><h2>{visit.customer || visit.customerName || "Customer"}</h2><p className="muted"><ServiceName serviceIds={visit.serviceIds} services={data.services} /></p></div>
                <StatusPill status={visit.status} />
              </div>
              <div className="queue-details">
                {visit.estimatedWaitMinutes !== undefined && <span>Estimated wait <strong>{visit.estimatedWaitMinutes} min</strong></span>}
                {visit.assignedBarberId && <span>Barber <strong>{barbers.find((item) => item.id === visit.assignedBarberId)?.name || "Assigned"}</strong></span>}
                {visit.physicalCheckedIn === false && <span className="warning-text">Not physically checked in</span>}
              </div>
              <div className="queue-controls">
                <button className="button button-secondary" type="button" onClick={() => setSelectedVisitId(visit.id)}>Open visit</button>
                {!visit.physicalCheckedIn && <button className="button button-secondary" disabled={busy} onClick={() => checkInVisit(visit)}>Check in</button>}
                {!visit.assignedBarberId && barbers.length > 0 &&
                  <SelectField label="Assign barber" value="" onChange={(event) => void assignBarber(visit, event.target.value)}>
                    <option value="">Choose barber</option>{barbers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </SelectField>}
                {["checked_in", "waiting", "assigned", "paused"].includes(visit.status) &&
                  <button className="button button-secondary" disabled={busy} onClick={() => updateVisit(visit, "serving")}>Start service</button>}
                {visit.status === "serving" &&
                  <button className="button" disabled={busy} onClick={() => updateVisit(visit, "completed")}>Complete visit</button>}
                {visit.status === "serving" &&
                  <button className="button button-quiet" disabled={busy} onClick={() => updateVisit(visit, "paused")}>Pause</button>}
                {["checked_in", "waiting", "assigned", "paused", "requested", "on_the_way"].includes(visit.status) &&
                  <button className="button button-quiet" disabled={busy} onClick={() => updateVisit(visit, "cancelled")}>Cancel</button>}
                {["serving", "assigned"].includes(visit.status) &&
                  <VisitAdjustments visit={visit} services={services} busy={busy} onExtend={extendVisit} onAddService={addService} />}
              </div>
            </Card>
          ))}</div>}
        {selectedVisit && (
          <VisitOperationsSheet
            visit={selectedVisit}
            services={services}
            barbers={barbers}
            busy={busy}
            onClose={() => setSelectedVisitId("")}
            onExtend={extendVisit}
            onAddService={addService}
            onComplete={() => updateVisit(selectedVisit, "completed")}
          />
        )}
      </section>
    );
  }

  if (page === "owner-appointments") {
    return (
      <section className="workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Booking requests</p><h1>Appointments</h1><p>Review and update appointments within your authorized salon.</p></div><SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} /></div>
        <Feedback error={error} success={success} />
        <div className="owner-segmented-control" role="tablist" aria-label="Appointment view">
          <button type="button" role="tab" aria-selected={appointmentView === "day"} className={appointmentView === "day" ? "selected" : ""} onClick={() => setAppointmentView("day")}>Day view</button>
          <button type="button" role="tab" aria-selected={appointmentView === "list"} className={appointmentView === "list" ? "selected" : ""} onClick={() => setAppointmentView("list")}>List view</button>
        </div>
        {appointmentView === "day" && <Card className="owner-appointment-calendar">
          <div className="owner-calendar-toolbar">
            <button type="button" aria-label="Previous day" onClick={() => setCalendarDate(dateOffset(calendarDate, -1))}>‹</button>
            <label>
              <span className="sr-only">Appointment date</span>
              <input type="date" value={calendarDate} onChange={(event) => setCalendarDate(event.target.value)} />
            </label>
            <button type="button" aria-label="Next day" onClick={() => setCalendarDate(dateOffset(calendarDate, 1))}>›</button>
          </div>
          <div className="owner-calendar-grid">
            {calendarAppointments.length === 0
              ? <EmptyState title="No appointments on this date">Choose another date or create a guest appointment below.</EmptyState>
              : calendarAppointments.map((appointment) => {
                const startAt = readField(appointment, "startAt", "startsAt", "appointmentAt");
                const time = startAt ? new Intl.DateTimeFormat(undefined, {
                  timeZone: salon?.timezone || "Asia/Kolkata",
                  hour: "numeric",
                  minute: "2-digit",
                }).format(new Date(startAt)) : "Time unavailable";
                return (
                  <button type="button" className="owner-calendar-entry" key={appointment.id} onClick={() => setAppointmentView("list")}>
                    <strong>{time}</strong>
                    <span>{appointment.customer || appointment.customerName || "Customer"}</span>
                    <small><ServiceName serviceIds={appointment.serviceIds} serviceId={appointment.serviceId} services={services} /></small>
                    <StatusPill status={appointment.status} />
                  </button>
                );
              })}
          </div>
        </Card>}
        {salonId && <Card className="owner-appointment-create">
          <div className="section-kicker">Phone or in-person booking</div><h2>Create a guest appointment</h2>
          {appointmentForm()}
        </Card>}
        {appointmentView === "list" && (scopedAppointments.length === 0 ? dataLoading ? <div className="loading-inline" role="status">Loading appointments…</div> : <EmptyState title="No appointments">New customer requests will appear here.</EmptyState> :
          <div className="visit-list">{scopedAppointments.map((appointment) => (
            <Card className="appointment-card" key={appointment.id}>
              <div className="visit-card-main"><div className="visit-title"><div><p className="eyebrow">{formatDate(readField(appointment, "startAt", "startsAt"))}</p><h2>{appointment.customer || appointment.customerName || "Customer"}</h2></div><StatusPill status={appointment.status} /></div><p className="muted"><ServiceName serviceIds={appointment.serviceIds} serviceId={appointment.serviceId} services={data.services} /></p></div>
              <div className="button-row">
                {appointment.status === "requested" && <button className="button" disabled={busy} onClick={() => updateAppointment(appointment, "confirmed")}>Confirm</button>}
                {!["cancelled", "completed", "no_show"].includes(appointment.status) && <button className="button button-quiet" disabled={busy} onClick={() => updateAppointment(appointment, "cancelled")}>Decline</button>}
              </div>
            </Card>
          ))}</div>)}
        {scopedVisits.length > 0 && <p className="privacy-note">Check-in and service progress for an appointment are managed from the live queue.</p>}
      </section>
    );
  }

  if (page === "owner-team") {
    return (
      <section className="workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">People & menu</p><h1>Team and services</h1><p>Manage records for a salon where you have owner or staff access.</p></div><SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} /></div>
        <Feedback error={error} success={success} />
        {!salonId ? <EmptyState title="Choose an authorized salon">Create or select a salon before adding services.</EmptyState> :
          <div className="split-layout">
            <Card><div className="section-kicker">Service menu</div><h2>Add a service</h2><form className="stack-form" onSubmit={createService}>
              <Field label="Service name" name="name" required />
              <SelectField label="Category" name="categoryId">
                <option value="">Uncategorized</option>
                {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </SelectField>
              <Field label="Duration in minutes" name="duration" type="number" min="1" step="1" required />
              <Field label="Price in rupees" name="price" type="number" min="0" step="1" required />
              <button className="button" type="submit" disabled={busy}>{busy ? "Saving…" : "Add service"}</button>
            </form>
            <div className="owner-category-manager">
              <h3>Manage categories</h3>
              <form className="inline-form" onSubmit={createCategory}>
                <Field label="Category name" name="name" required />
                <button type="submit" className="button button-secondary" disabled={busy}>Add category</button>
              </form>
              {categories.map((category) => (
                <details className="directory-edit-row" key={category.id}>
                  <summary><span>{category.name}<small>Service category</small></span></summary>
                  <form className="stack-form" onSubmit={(event) => updateCategory(category, event)}>
                    <Field label="Category name" name="name" defaultValue={category.name} required />
                    <button type="submit" className="button" disabled={busy}>Save category</button>
                  </form>
                </details>
              ))}
            </div>
            <div className="directory-list">{services.length ? services.map((item) => (
              <details className="directory-edit-row" key={item.id}>
                <summary><span>{item.name}<small>{item.duration || item.durationMinutes} min</small></span><strong>{formatCurrency(item.price ?? item.priceInr)}</strong></summary>
                <form className="stack-form" onSubmit={(event)=>updateService(item,event)}>
                  <Field label="Service name" name="name" defaultValue={item.name} required />
                  <SelectField label="Category" name="categoryId" defaultValue={item.categoryId || ""}>
                    <option value="">Uncategorized</option>
                    {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                  </SelectField>
                  <Field label="Duration in minutes" name="duration" type="number" min="1" step="1" defaultValue={item.duration||item.durationMinutes||30} required />
                  <Field label="Price in rupees" name="price" type="number" min="0" step="1" defaultValue={item.price??item.priceInr??0} required />
                  <button className="button" type="submit" disabled={busy}>Save service</button>
                </form>
              </details>
            )) : <p className="muted">No services in this scope yet.</p>}</div>
            </Card>
            <Card><div className="section-kicker">Barber directory</div><h2>Add a barber</h2><form className="stack-form" onSubmit={createBarber}>
              <Field label="Barber display name" name="name" required />
              <button className="button" type="submit" disabled={busy}>{busy ? "Saving…" : "Add barber"}</button>
            </form>
            <p className="inline-note">This adds a salon directory entry only. Barber sign-in requires trusted account provisioning; public users cannot assign themselves a barber role.</p>
            <div className="directory-list">{barbers.length ? barbers.map((item) => <div className="directory-row" key={item.id}><span>{item.name}<small>{item.active === false ? "Inactive" : "Active"}</small></span><StatusPill status={item.active === false ? "inactive" : "active"} /></div>) : <p className="muted">No barbers in this scope yet.</p>}</div>
            </Card>
          </div>}
      </section>
    );
  }

  if (page === "owner-time-away") {
    return (
      <section className="workspace narrow-workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Availability</p><h1>Time away</h1><p>Record barber leave or unexpected unavailability. The scheduler checks this before assignment.</p></div><SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} /></div>
        <Card><form className="stack-form" onSubmit={markUnavailable}>
          <SelectField label="Barber" name="barberId" required><option value="">Choose a barber</option>{barbers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField>
          <Field label={`Starts (${salon?.timezone || "Asia/Kolkata"})`} name="start" type="datetime-local" required />
          <Field label={`Ends (${salon?.timezone || "Asia/Kolkata"})`} name="end" type="datetime-local" required />
          <Field label="Reason" name="reason" placeholder="Leave, break, or unexpected absence" />
          <button className="button" type="submit" disabled={busy || barbers.length === 0}>{busy ? "Saving…" : "Record unavailability"}</button>
        </form></Card>
        <Feedback error={error} success={success} />
      </section>
    );
  }

  if (page === "owner-customers") {
    return (
      <section className="workspace owner-customer-workspace">
        <div className="page-intro compact-intro">
          <div><p className="eyebrow">Customers & feedback</p><h1>Customer records</h1><p>Authorized visit history and verified review records for this salon.</p></div>
          <SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} />
        </div>
        <div className="owner-segmented-control" role="tablist" aria-label="Customer records">
          <button type="button" role="tab" aria-selected={customerReviewTab === "customers"} className={customerReviewTab === "customers" ? "selected" : ""} onClick={() => setCustomerReviewTab("customers")}>Customers</button>
          <button type="button" role="tab" aria-selected={customerReviewTab === "reviews"} className={customerReviewTab === "reviews" ? "selected" : ""} onClick={() => setCustomerReviewTab("reviews")}>Verified reviews</button>
        </div>
        {customerReviewTab === "customers" ? (
          <>
            <label className="owner-search-field">
              <span className="sr-only">Search customer</span>
              <input value={customerQuery} onChange={(event) => setCustomerQuery(event.target.value)} placeholder="Search customer" />
            </label>
            {customerRecords.length === 0
              ? <EmptyState title="No authorized customer records">Visits and appointments for this salon will appear here.</EmptyState>
              : <div className="owner-customer-list">{customerRecords.map((record) => (
                <Card className="owner-customer-card" key={record.customerId}>
                  <span className="owner-customer-avatar" aria-hidden="true">{record.customer.slice(0, 1).toUpperCase()}</span>
                  <div><h2>{record.customer}</h2><p>{record.visits.length + record.appointments.length} authorized record{record.visits.length + record.appointments.length === 1 ? "" : "s"} · {record.lastAt ? `Last ${formatDate(record.lastAt)}` : "Date unavailable"}</p></div>
                  <span className="owner-customer-chevron" aria-hidden="true">›</span>
                </Card>
              ))}</div>}
            <p className="privacy-note">Guest contact details are not shown unless the authenticated API supplies them. This view does not infer customer identity from a name alone.</p>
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
    const serving = publicQueue.filter((visit) => ["serving", "paused"].includes(visit.status));
    const next = publicQueue.find((visit) => !["serving", "paused"].includes(visit.status));
    return (
      <section className="workspace owner-qr-workspace">
        <div className="page-intro compact-intro">
          <div><p className="eyebrow">QR & public display</p><h1>Salon QR & display</h1><p>{salon?.branchName || salon?.name || "Authorized branch"}</p></div>
          <SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} />
        </div>
        <Feedback error={ownerPublicError} />
        {ownerPublicLoading && <div className="loading-inline" role="status">Preparing signed public queue…</div>}
        {!ownerPublicLoading && ownerPublicQueueUrl && (
          <div className="owner-qr-card">
            <h2>Scan to join the queue</h2>
            <div className="owner-qr-code">
              <QRCodeSVG value={ownerPublicQueueUrl} size={230} level="M" marginSize={1} bgColor="#ffffff" fgColor="#111827" />
            </div>
            <p>Signed token · expires after 24 hours</p>
            <div className="owner-qr-actions">
              <button type="button" className="button button-secondary" onClick={() => window.print()}>Print poster</button>
              <button type="button" className="button button-secondary" onClick={() => navigator.clipboard?.writeText(ownerPublicQueueUrl)}>Copy branch link</button>
            </div>
          </div>
        )}
        <section className="owner-public-board">
          <div className="section-heading"><div><p className="eyebrow">Public display</p><h2>Now serving</h2></div><span className="live-indicator"><i /> Server queue</span></div>
          {publicQueue.length === 0
            ? <EmptyState title={ownerPublicError ? "Public queue unavailable" : "Queue is clear"}>{ownerPublicError || "There are no active public queue entries."}</EmptyState>
            : <>
              <div className="owner-public-serving">{serving.length
                ? serving.slice(0, 3).map((visit) => <strong key={visit.id}>{visit.reference}</strong>)
                : <span>No active service</span>}</div>
              {next && <p className="owner-public-next">Next: <strong>{next.reference}</strong> · {next.estimatedWaitMinutes} min</p>}
              <div className="owner-public-list">{publicQueue.map((visit) => (
                <div key={visit.id}><span>{visit.reference}</span><strong>{visit.customerInitial}</strong><small>{visit.status.replaceAll("_", " ")}</small></div>
              ))}</div>
            </>}
        </section>
        <button type="button" className="button owner-open-board" disabled={!ownerPublicQueueUrl} onClick={() => window.open(ownerPublicQueueUrl, "_blank", "noopener,noreferrer")}>Open public queue data <span aria-hidden="true">→</span></button>
      </section>
    );
  }

  if (page === "owner-schedules") {
    const weekdayNames=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
    return (
      <section className="workspace narrow-workspace">
        <div className="page-intro compact-intro">
          <div><p className="eyebrow">Recurring availability</p><h1>Barber schedules</h1><p>Appointment slots are generated only within these published working periods.</p></div>
          <SalonSelect salons={salons} value={salonId} onChange={(event)=>{setSalonId(event.target.value);setScheduleBarberId("");}} />
        </div>
        <Feedback error={error||scheduleError} success={success} />
        <Card>
          <div className="stack-form">
            <SelectField label="Barber" value={selectedScheduleBarberId} onChange={(event)=>setScheduleBarberId(event.target.value)}>
              <option value="">Choose a barber</option>
              {barbers.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}
            </SelectField>
            {scheduleLoading ? <div className="loading-inline" role="status">Loading barber schedule…</div>
              : !selectedScheduleBarberId ? <EmptyState title="No active barbers">Add a barber before setting weekly availability.</EmptyState>
                : scheduleRows.length===0 ? <p className="inline-note">No appointment hours are configured. Customers will not see bookable slots.</p>
                  : <div className="schedule-period-list">
                    {scheduleRows.map((period,index)=>(
                      <div className="schedule-period-row" key={`${period.weekday}-${index}`}>
                        <SelectField label="Day" value={period.weekday} onChange={(event)=>setScheduleRows((rows)=>rows.map((row,rowIndex)=>rowIndex===index?{...row,weekday:Number(event.target.value)}:row))}>
                          {weekdayNames.map((day,weekday)=><option key={day} value={weekday}>{day}</option>)}
                        </SelectField>
                        <Field label="Opens" type="time" value={period.startsAt} onChange={(event)=>setScheduleRows((rows)=>rows.map((row,rowIndex)=>rowIndex===index?{...row,startsAt:event.target.value}:row))} required />
                        <Field label="Closes" type="time" value={period.endsAt} onChange={(event)=>setScheduleRows((rows)=>rows.map((row,rowIndex)=>rowIndex===index?{...row,endsAt:event.target.value}:row))} required />
                        <button type="button" className="button button-quiet" aria-label={`Remove ${weekdayNames[period.weekday]} schedule`} onClick={()=>setScheduleRows((rows)=>rows.filter((_row,rowIndex)=>rowIndex!==index))}>Remove</button>
                      </div>
                    ))}
                  </div>}
            <div className="button-row">
              <button type="button" className="button button-secondary" disabled={!selectedScheduleBarberId||scheduleLoading} onClick={()=>setScheduleRows((rows)=>[...rows,{weekday:1,startsAt:"09:00",endsAt:"17:00"}])}>Add shift</button>
              <button type="button" className="button" disabled={busy||!selectedScheduleBarberId||scheduleLoading} onClick={saveBarberSchedule}>{busy?"Saving…":"Save weekly schedule"}</button>
            </div>
            <p className="privacy-note">Schedule changes that would leave a future appointment outside working hours are rejected; resolve those bookings first.</p>
          </div>
        </Card>
      </section>
    );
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
              <Field label="Early-arrival grace (minutes)" name="graceMinutes" type="number" min="0" value={policy.graceMinutes} onChange={(event) => setPolicy({ ...policy, graceMinutes: event.target.value })} required />
              <Field label="Late-arrival window (minutes)" name="lateMinutes" type="number" min="0" value={policy.lateMinutes} onChange={(event) => setPolicy({ ...policy, lateMinutes: event.target.value })} required />
              <Field label="Appointment priority window (minutes)" name="appointmentPriorityMinutes" type="number" min="0" value={policy.appointmentPriorityMinutes} onChange={(event) => setPolicy({ ...policy, appointmentPriorityMinutes: event.target.value })} required />
              <button className="button" type="submit" disabled={busy}>{busy ? "Saving…" : "Save scheduling policy"}</button>
            </form><Feedback error={error} success={success} /></Card>}
      </section>
    );
  }

  if (page === "owner-reports") {
    const completedVisits = scopedVisits
      .filter((visit) => visit.status === "completed")
      .sort((left, right) => new Date(right.updatedAt || right.createdAt) - new Date(left.updatedAt || left.createdAt));
    const scopedPayments = (data.payments || []).filter((payment) =>
      readField(payment, "salonId", "salon_id") === salonId
      && (!salon?.branchId || readField(payment, "branchId", "branch_id") === salon.branchId));
    const paymentsByVisit = new Map((data.payments || [])
      .filter((payment) => payment.visitId || payment.visit_id)
      .map((payment) => [payment.visitId || payment.visit_id, payment]));
    const reportTotal = scopedPayments
      .filter((payment) => payment.status === "paid")
      .reduce((total, payment) => total + Number(payment.amount ?? payment.amountInr ?? 0), 0);
    const noShows = scopedVisits.filter((visit) => visit.status === "no_show").length;
    const averageWait = scopedVisits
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
    return (
      <section className="workspace">
        <div className="page-intro compact-intro">
          <div><p className="eyebrow">Finance</p><h1>Reports & payments</h1><p>Recorded salon transactions only. This workspace does not initiate provider payments or claim platform subscription billing.</p></div>
          <SalonSelect salons={salons} value={salonId} onChange={(event) => setSalonId(event.target.value)} />
        </div>
        <Feedback error={error} success={success} />
        <div className="owner-segmented-control owner-report-tabs" role="tablist" aria-label="Finance views">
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
              <Card><span>No-show</span><strong>{scopedVisits.length ? `${Math.round(noShows / scopedVisits.length * 100)}%` : "Unavailable"}</strong><small>{noShows} no-show records</small></Card>
            </div>
            <Card className="owner-method-report">
              <h2>Recorded payment methods</h2>
              {paymentMethods.map((item) => (
                <div key={item.method}><span>{item.method.toUpperCase()}</span><strong>{formatCurrency(item.total)}</strong><small>{item.count} entries</small></div>
              ))}
            </Card>
            <p className="privacy-note">Recorded salon receipts are not platform subscription payments. Provider-backed payment processing and refunds remain unavailable.</p>
          </>
        ) : ownerReportTab === "transactions" ? (
          dataLoading ? <div className="loading-inline" role="status">Loading completed visits and payment records…</div>
            : completedVisits.length === 0 ? <EmptyState title="No completed visits">Completed visits eligible for payment recording will appear here.</EmptyState>
              : <div className="visit-list">{completedVisits.map((visit) => {
                const payment = paymentsByVisit.get(visit.id);
                return (
                  <Card className="payment-card" key={visit.id}>
                    <div className="visit-title">
                      <div><p className="eyebrow">{formatDate(visit.updatedAt || visit.createdAt)}</p><h2>{visit.customer || visit.customerName || "Guest customer"}</h2></div>
                      <StatusPill status={payment?.status || "unpaid"} />
                    </div>
                    <p className="muted"><ServiceName serviceIds={visit.serviceIds} serviceId={visit.serviceId} services={services} /></p>
                    {payment ? <p className="inline-note">Recorded {formatCurrency(payment.amount ?? payment.amountInr)} by {(payment.method || payment.paymentMethod || "provider").toUpperCase()} · {formatDate(payment.createdAt)}</p>
                      : <form className="inline-form payment-record-form" onSubmit={(event) => void recordVisitPayment(event, visit)}>
                          <Field label="Amount received (₹)" name="amount" type="number" min="0.01" max="9999999999.99" step="0.01" required />
                          <SelectField label="Payment method" name="method" required>
                            <option value="cash">Cash</option>
                            <option value="upi">UPI transfer confirmed in person</option>
                          </SelectField>
                          <button className="button" type="submit" disabled={busy}>{busy ? "Saving…" : "Record payment"}</button>
                        </form>}
                  </Card>
                );
              })}</div>
        ) : ownerSubscriptions.length === 0
          ? <EmptyState title="No recorded plan">The API has not returned a salon subscription record.</EmptyState>
          : <div className="owner-plan-list">{ownerSubscriptions.map((subscription) => (
            <Card className="owner-plan-card" key={subscription.id}>
              <p className="eyebrow">Recorded plan</p>
              <h2>{subscription.plan || subscription.planName || "Plan unavailable"}</h2>
              <StatusPill status={subscription.status || "recorded"} />
              <p>{subscription.expiresAt ? `Recorded expiry ${formatDate(subscription.expiresAt)}` : "No expiry was returned."}</p>
            </Card>
          ))}</div>}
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

function ServiceTimer({ visit, services }) {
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
  const selectedServices = services.filter((service) => serviceIds.includes(service.id));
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

function VisitOperationsSheet({ visit, services, barbers, busy, onClose, onExtend, onAddService, onComplete }) {
  const serviceIds = visit.serviceIds || (visit.serviceId ? [visit.serviceId] : []);
  const selectedServices = services.filter((service) => serviceIds.includes(service.id));
  const totalPrice = selectedServices.reduce((total, service) =>
    total + Number(service.price ?? service.priceInr ?? 0), 0);
  const assignedBarber = barbers.find((barber) => barber.id === visit.assignedBarberId);
  const startedAt = readField(visit, "startedAt", "started_at");
  const title = visit.position ? `Visit ${visit.position}` : "Visit details";

  return (
    <BottomSheet title={title} className="visit-operation-sheet" onClose={onClose}>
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
          <p className="visit-operation-warning">Recheck protected appointment windows before extending or adding services.</p>
        </section>
        <dl className="visit-operation-totals">
          <div><dt>Current total</dt><dd>{totalPrice > 0 ? formatCurrency(totalPrice) : "Price not listed"}</dd></div>
          <div><dt>Payment</dt><dd>Due at salon</dd></div>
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
    return (
      <section className="workspace barber-schedule-workspace">
        <div className="page-intro compact-intro"><div><p className="eyebrow">Personal schedule</p><h1>Availability & profile</h1><p>Published schedule and self-recorded time away for your authenticated barber account.</p></div></div>
        <Feedback error={error || scheduleError} success={success} />
        <Card className="barber-profile-card">
          <span className="barber-profile-avatar" aria-hidden="true">{(barber?.name || user?.displayName || "B").slice(0, 1).toUpperCase()}</span>
          <div><p className="eyebrow">Barber profile</p><h2>{barber?.name || user?.displayName || "Barber"}</h2><p>{barber?.salonId ? "Authenticated salon assignment" : "Salon assignment unavailable"}</p></div>
        </Card>
        <Card>
          <div className="section-kicker">Published weekly schedule</div><h2>Your recurring hours</h2>
          {scheduleLoading ? <div className="loading-inline" role="status">Loading your schedule…</div>
            : scheduleRows.length === 0 ? <EmptyState title="No schedule published">The salon has not published recurring hours for this barber.</EmptyState>
              : <div className="barber-schedule-list">{scheduleRows.map((period, index) => (
                <div key={`${period.weekday}-${index}`}><strong>{weekdayNames[Number(period.weekday)]}</strong><span>{period.startsAt || period.start} – {period.endsAt || period.end}</span></div>
              ))}</div>}
        </Card>
        <Card>
          <div className="section-kicker">Availability</div><h2>Record break or leave</h2>
          <form className="stack-form" onSubmit={markUnavailable}>
            <Field label="Starts" name="start" type="datetime-local" required />
            <Field label="Ends" name="end" type="datetime-local" required />
            <Field label="Reason" name="reason" placeholder="Break, leave or unexpected absence" />
            <button type="submit" className="button" disabled={busyId === "availability" || !barberId}>{busyId === "availability" ? "Saving…" : "Record time away"}</button>
          </form>
          <p className="privacy-note">This is a server-recorded availability change. It does not alter existing assigned work automatically.</p>
        </Card>
        <button type="button" className="profile-signout-button" onClick={() => setSignOutConfirmOpen(true)}>Sign out <span aria-hidden="true">→</span></button>
        {signOutConfirmOpen && <BottomSheet title="Sign out of TrimTime?" onClose={() => setSignOutConfirmOpen(false)}>
          <div className="profile-preference-form">
            <p className="inline-note">This ends your barber session on this device.</p>
            <div className="button-row">
              <button type="button" className="button" onClick={() => { setSignOutConfirmOpen(false); signOut?.(); }}>Sign out</button>
              <button type="button" className="button button-quiet" onClick={() => window.history.back()}>Cancel</button>
            </div>
          </div>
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
        {selectedVisit && <VisitOperationsSheet visit={selectedVisit} services={services} barbers={barber ? [barber] : []} busy={busyId === selectedVisit.id} onClose={() => setSelectedVisitId("")} onExtend={extendVisit} onAddService={addService} onComplete={() => updateVisit(selectedVisit, "completed")} />}
      </section>
    );
  }

  return (
    <section className="workspace barber-workboard">
      <div className="page-intro"><div><p className="eyebrow">Barber workboard</p><h1>Good to see you{user?.displayName ? `, ${user.displayName.split(" ")[0]}` : ""}.</h1><p>Only visits and appointments assigned to your authenticated barber account are shown.</p></div><div className="intro-mark" aria-hidden="true">TT</div></div>
      <Feedback error={error} success={success} />
      <div className="barber-workboard-metrics">
        <Card><span>Assigned visits</span><strong>{visits.length}</strong><small>Active server records</small></Card>
        <Card><span>In service</span><strong>{activeVisits.filter((visit) => visit.status === "serving").length}</strong><small>Authoritative status</small></Card>
        <Card><span>Upcoming</span><strong>{upcomingAppointments.length}</strong><small>Assigned appointments</small></Card>
      </div>
      <div className="section-heading"><div><p className="eyebrow">Today</p><h2>Assigned work</h2></div><button type="button" className="owner-view-all" onClick={() => setPage("barber-service")}>My service <span aria-hidden="true">›</span></button></div>
      {visits.length === 0
        ? dataLoading ? <div className="loading-inline" role="status">Loading your workboard…</div> : <EmptyState title="No assigned visits">When a visit is assigned to you, it will appear here.</EmptyState>
        : <div className="visit-list">{visits.map((visit) => (
          <Card className="queue-card" key={visit.id}>
            <div className="queue-card-header"><div className="queue-number">{visit.position ?? "—"}</div><div className="queue-identity"><p className="eyebrow">{visit.channel || "visit"} · {formatDate(visit.createdAt)}</p><h2>{visit.customer || visit.customerName || "Customer"}</h2><p className="muted"><ServiceName serviceIds={visit.serviceIds} services={data.services} /></p></div><StatusPill status={visit.status} /></div>
            <div className="queue-controls">
              {!visit.physicalCheckedIn && <button type="button" className="button button-secondary" disabled={busyId === visit.id} onClick={() => checkIn(visit)}>Check in</button>}
              {["checked_in", "waiting", "assigned", "paused"].includes(visit.status) && <button type="button" className="button" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "serving")}>Start service</button>}
              {visit.status === "serving" && <button type="button" className="button" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "completed")}>Complete visit</button>}
              {visit.status === "serving" && <button type="button" className="button button-quiet" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "paused")}>Pause</button>}
              {visit.status === "paused" && <button type="button" className="button button-secondary" disabled={busyId === visit.id} onClick={() => updateVisit(visit, "serving")}>Resume service</button>}
              <button type="button" className="button button-secondary" onClick={() => setSelectedVisitId(visit.id)}>Open service</button>
            </div>
          </Card>
        ))}</div>}
      <div className="section-heading"><div><p className="eyebrow">Appointments</p><h2>Upcoming</h2></div></div>
      {upcomingAppointments.length === 0
        ? <EmptyState title="No upcoming appointments">Assigned appointments will appear here.</EmptyState>
        : <div className="visit-list">{upcomingAppointments.slice(0, 5).map((appointment) => (
          <Card className="appointment-card" key={appointment.id}>
            <div className="visit-card-main"><div className="visit-title"><div><p className="eyebrow">{formatDate(readField(appointment, "startAt", "startsAt"))}</p><h2>{appointment.customer || appointment.customerName || "Customer"}</h2></div><StatusPill status={appointment.status} /></div><p className="muted"><ServiceName serviceIds={appointment.serviceIds} serviceId={appointment.serviceId} services={data.services} /></p></div>
          </Card>
        ))}</div>}
      {selectedVisit && <VisitOperationsSheet visit={selectedVisit} services={services} barbers={barber ? [barber] : []} busy={busyId === selectedVisit.id} onClose={() => setSelectedVisitId("")} onExtend={extendVisit} onAddService={addService} onComplete={() => updateVisit(selectedVisit, "completed")} />}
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
    setTab(page === "admin-settings" ? "audit" : "all");
    setQuery("");
  }, [page]);

  async function runAction(action, successMessage) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await action();
      setSuccess(successMessage);
      await refresh();
      return true;
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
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
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Salons & verification", "Review server-recorded salon status and apply authorized verification decisions.")}
        <Feedback error={error} success={success} />
        <div className="admin-segmented">{["all", "pending", "active", "restricted"].map((status) =>
          <button type="button" className={tab === status ? "selected" : ""} key={status} onClick={() => setTab(status)}>{status === "all" ? "All" : status}</button>)}</div>
        {search("Search salon")}
        {applications.length > 0 && (
          <section className="admin-applications">
            <div className="section-heading"><div><p className="eyebrow">Owner applications</p><h2>Pending verification</h2></div></div>
            {applications.filter((application) => ["pending", "correction_requested"].includes(application.status))
              .map((application) => (
                <Card className="admin-record-row admin-application-card" key={application.id}>
                  <div><h2>{application.salonName}</h2><p>{application.address}, {application.city} · {application.category}</p><small>{application.businessPhone || application.businessEmail || "Contact unavailable"}</small></div>
                  <StatusPill status={application.status} />
                  <div className="admin-row-actions">
                    <button type="button" className="button" disabled={busy} onClick={() => updateApplicationStatus(application, "approved")}>Approve</button>
                    <button type="button" className="button button-quiet" disabled={busy} onClick={() => openApplicationReview(application, "correction_requested")}>Request correction</button>
                    <button type="button" className="button button-quiet" disabled={busy} onClick={() => openApplicationReview(application, "rejected")}>Reject</button>
                  </div>
                </Card>
              ))}
          </section>
        )}
        {filtered.length === 0 ? <EmptyState title="No salons match">No server-recorded salon matches this filter.</EmptyState>
          : <div className="admin-table">{filtered.map((salon) => (
            <Card className="admin-record-row" key={salon.id}>
              <div><h2>{salon.name}</h2><p>{salon.address || salon.locality || salon.city || "Location unavailable"}</p></div>
              <StatusPill status={salon.status || "pending"} />
              <div className="admin-row-actions">
                {salon.status !== "active" && <button type="button" className="button" disabled={busy} onClick={() => updateSalonStatus(salon, "active")}>Approve</button>}
                {salon.status !== "restricted" && <button type="button" className="button button-quiet" disabled={busy} onClick={() => updateSalonStatus(salon, "restricted")}>Restrict</button>}
              </div>
            </Card>
          ))}</div>}
      </section>
    );
  }

  if (page === "admin-people") {
    const filtered = users.filter((user) => matches(user.phone || user.role)
      && (tab === "all" || user.role === tab));
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "People & access", "Review authenticated accounts and server-recorded memberships.")}
        <Feedback error={error} success={success} />
        <div className="admin-segmented">{["all", "customer", "owner", "barber", "staff", "super_admin"].map((role) =>
          <button type="button" className={tab === role ? "selected" : ""} key={role} onClick={() => setTab(role)}>{role === "all" ? "All" : role}</button>)}</div>
        {search("Search account")}
        {filtered.length === 0 ? <EmptyState title="No accounts match">No server-recorded account matches this filter.</EmptyState>
          : <div className="admin-table">{filtered.map((user) => (
            <Card className="admin-record-row" key={user.id}>
              <div><h2>{user.phone || "Phone unavailable"}</h2><p>{user.role} · {memberships.filter((member) => member.userId === user.id).length} membership records</p></div>
              <StatusPill status={user.status || "active"} />
              {user.role !== "super_admin" && <button type="button" className="button button-quiet" disabled={busy} onClick={() => updateUserStatus(user, user.status === "suspended" ? "active" : "suspended")}>{user.status === "suspended" ? "Restore" : "Suspend"}</button>}
            </Card>
          ))}</div>}
      </section>
    );
  }

  if (page === "admin-operations") {
    const filteredVisits = visits.filter((visit) => matches(visit.id || visit.customer || visit.customerName));
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Bookings & queue monitoring", "Read-only platform operations from server records.")}
        <div className="admin-segmented">{["all", "appointments", "queue", "exceptions"].map((value) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value} onClick={() => setTab(value)}>{value}</button>)}</div>
        {search("Search operation")}
        {tab === "appointments" ? (
          <div className="admin-table">{appointments.filter((item) => matches(item.id || item.customer)).map((appointment) => (
            <Card className="admin-record-row" key={appointment.id}><div><h2>{appointment.customer || appointment.customerName || "Customer"}</h2><p>{formatDate(readField(appointment, "startAt", "startsAt"))}</p></div><StatusPill status={appointment.status} /></Card>
          ))}</div>
        ) : (
          <div className="admin-table">{filteredVisits.map((visit) => (
            <Card className="admin-record-row" key={visit.id}><div><h2>{visit.customer || visit.customerName || "Customer"}</h2><p>{visit.salonId} · {visit.channel || "visit"}</p></div><StatusPill status={visit.status} /></Card>
          ))}</div>
        )}
      </section>
    );
  }

  if (page === "admin-billing") {
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Subscriptions & payments", "Recorded platform subscriptions and salon payment records.")}
        <div className="admin-segmented">{["subscriptions", "payments", "rules"].map((value) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value} onClick={() => setTab(value)}>{value}</button>)}</div>
        {tab === "payments" ? (
          <div className="admin-table">{payments.map((payment) => (
            <Card className="admin-record-row" key={payment.id}><div><h2>{formatCurrency(payment.amount ?? payment.amountInr)}</h2><p>{payment.salonId || "Salon unavailable"} · {(payment.method || payment.paymentMethod || "recorded").toUpperCase()}</p></div><StatusPill status={payment.status || "recorded"} /></Card>
          ))}</div>
        ) : tab === "rules" ? <Card className="admin-rule-card"><h2>Recorded plan rules</h2><p>Subscription billing and provider reconciliation are not configured in this local API. No plan rules are inferred.</p></Card>
          : <div className="admin-table">{subscriptions.map((subscription) => (
            <Card className="admin-record-row" key={subscription.id}><div><h2>{subscription.plan || subscription.planName || "Plan unavailable"}</h2><p>{subscription.salonId || "Salon unavailable"}</p></div><StatusPill status={subscription.status || "recorded"} /></Card>
          ))}</div>}
      </section>
    );
  }

  if (page === "admin-support") {
    const visibleComplaints = complaints.filter((complaint) => matches(complaint.details || complaint.description || complaint.subject));
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Support & review moderation", "Resolve server-recorded complaints and moderation flags.")}
        <Feedback error={error} success={success} />
        <div className="admin-segmented">{["complaints", "reviews"].map((value) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value} onClick={() => setTab(value)}>{value}</button>)}</div>
        {search("Search support records")}
        {tab === "reviews" ? (
          <div className="admin-table">{reviews.filter((review) => matches(review.comment || review.details)).map((review) => (
            <Card className="admin-record-row" key={review.id}><div><h2>{review.rating ? `${review.rating}/5` : "Rating unavailable"}</h2><p>{review.comment || review.details || "No comment recorded"}</p></div><StatusPill status={review.verified ? "verified" : "unverified"} /><button type="button" className="button button-quiet" disabled={busy} onClick={() => updateReviewVerification(review, !review.verified)}>{review.verified ? "Remove verification" : "Verify review"}</button></Card>
          ))}</div>
        ) : <div className="admin-table">{visibleComplaints.map((complaint) => (
          <Card className="admin-record-row" key={complaint.id}><div><h2>{complaint.subject || complaint.type || "Support case"}</h2><p>{complaint.details || complaint.description || "No details recorded"}</p></div><StatusPill status={complaint.status || "open"} /><button type="button" className="button button-quiet" disabled={busy} onClick={() => updateComplaintStatus(complaint, complaint.status === "closed" ? "open" : "closed")}>{complaint.status === "closed" ? "Reopen" : "Close case"}</button></Card>
        ))}</div>}
      </section>
    );
  }

  if (page === "admin-communications") {
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Alerts & announcements", "Create server-recorded notification drafts and review existing notices.")}
        <Feedback error={error} success={success} />
        <Card className="admin-compose-card">
          <h2>Create notification draft</h2>
          <form className="stack-form" onSubmit={createNotification}>
            <Field label="Title" name="title" required />
            <Field label="Details" name="details" required />
            <SelectField label="Audience" name="audience" required>
              <option value="admin">Admin</option><option value="owners">Owners</option><option value="barbers">Barbers</option><option value="customers">Customers</option>
            </SelectField>
            <button type="submit" className="button" disabled={busy}>{busy ? "Saving…" : "Create draft"}</button>
          </form>
        </Card>
        <div className="admin-table">{notifications.map((notification) => (
          <Card className="admin-record-row" key={notification.id}><div><h2>{notification.title || "Notification"}</h2><p>{notification.details || notification.message || "No details"}</p></div><StatusPill status={notification.status || "draft"} /></Card>
        ))}</div>
      </section>
    );
  }

  if (page === "admin-settings") {
    const settings = admin.settings || {};
    return (
      <section className="workspace admin-workspace">
        {header("Platform administration", "Audit, settings & admin account", "Server-reported configuration and audit evidence.")}
        <div className="admin-segmented">{["audit", "preferences", "security"].map((value) =>
          <button type="button" className={tab === value ? "selected" : ""} key={value} onClick={() => setTab(value)}>{value}</button>)}</div>
        {tab !== "preferences" && tab !== "security" ? (
          <div className="admin-table">{auditLogs.map((entry) => (
            <Card className="admin-record-row" key={entry.id}><div><h2>{entry.action || entry.event || "Audit event"}</h2><p>{entry.resourceType || entry.resource_type || "resource"} · {formatDate(entry.at || entry.createdAt)}</p></div><StatusPill status="success" /></Card>
          ))}</div>
        ) : tab === "preferences" ? (
          <Card className="admin-rule-card"><h2>Runtime settings</h2><p>Storage: {settings.storage || "Unavailable"}</p><p>Development auth: {settings.developmentAuth ? "Enabled" : "Disabled"}</p><p>OTP delivery URL: {settings.otpDeliveryConfigured ? "Configured" : "Not configured"}</p></Card>
        ) : <Card className="admin-rule-card"><h2>Account security</h2><p>Session and OTP controls remain server-authoritative. No password or MFA setting is fabricated.</p></Card>}
        {tab === "security" && <button type="button" className="profile-signout-button" onClick={() => setSignOutConfirmOpen(true)}>Sign out <span aria-hidden="true">→</span></button>}
        {signOutConfirmOpen && <BottomSheet title="Sign out of TrimTime?" onClose={() => setSignOutConfirmOpen(false)}>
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
  const pendingSalons = salons.filter((salon) => (salon.status || "pending") === "pending").length;
  const customerCount = users.filter((user) => user.role === "customer").length;
  const chartValues = [1, 2, 3, 4, 5, 6, 7].map((offset) => {
    const date = dateOffset(dateAtTimezone(), -offset);
    return visits.filter((visit) => visit.createdAt && dateAtTimezone("Asia/Kolkata", new Date(visit.createdAt)) === date).length;
  }).reverse();
  return (
    <section className="workspace admin-workspace admin-overview">
      {header("Platform administration", "Platform overview & health", "Protected server counts and operational records.")}
      <div className="admin-overview-grid">
        <Card className="admin-primary-metric"><span>Total salons</span><strong>{salons.length}</strong><small>{pendingSalons} pending verification</small></Card>
        <Card><span>Customers</span><strong>{customerCount}</strong><small>Registered customer accounts</small></Card>
        <Card><span>Active visits</span><strong>{activeVisits}</strong><small>Authoritative lifecycle records</small></Card>
        <Card><span>Open complaints</span><strong>{complaints.filter((item) => !["closed", "resolved"].includes(item.status)).length}</strong><small>Server records</small></Card>
      </div>
      <Card className="admin-chart-card">
        <h2>Visits by day</h2>
        <div className="admin-chart">{chartValues.map((value, index) => <div key={index}><span style={{ height: `${Math.max(8, value * 18)}px` }} /><small>{["M","T","W","T","F","S","S"][index]}</small></div>)}</div>
      </Card>
      <Card className="admin-health-card"><h2>Platform health</h2><div><span>API</span><strong>Operational</strong></div><div><span>Database</span><strong>{admin.settings?.storage || "Unavailable"}</strong></div><div><span>OTP delivery</span><strong>{admin.settings?.otpDeliveryConfigured ? "Configured" : "Not configured"}</strong></div></Card>
      <button type="button" className="button admin-view-exceptions" onClick={() => setPage("admin-operations")}>View operations <span aria-hidden="true">→</span></button>
    </section>
  );
}

export { AccountWorkspace, AdminWorkspace, BarberWorkspace, CustomerWorkspace, OwnerWorkspace };
