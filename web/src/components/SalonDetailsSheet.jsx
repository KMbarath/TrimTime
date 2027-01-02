import { PhotoStrip } from "./Photos.jsx";
import React, { useEffect, useState } from "react";
import BottomSheet from "./BottomSheet.jsx";
import { formatCurrency, triggerHaptic } from "./ui.jsx";
import { getRouteEstimate } from "./location.js";

const geoapifyKey = import.meta.env.VITE_GEOAPIFY_API_KEY || import.meta.env.VITE_GEOAPIFY_KEY || "";

const tabs = [
  ["services", "Services"],
  ["barbers", "Barbers"],
  ["reviews", "Reviews"]
];

function ServiceIcon({ service }) {
  const label = `${service.categoryName || ""} ${service.name}`.toLowerCase();
  if (label.includes("beard") || label.includes("shav") || label.includes("trim")) {
    return <svg aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4">
      <path d="M12 14c2-3 5-4 12-4s10 1 12 4v12c0 8-5 13-12 13S12 34 12 26V14Z" />
      <path d="M17 25c2 2 4 3 7 3s5-1 7-3M19 32h.01M29 32h.01M17 18c2-1 4-1 6 0M25 18c2-1 4-1 6 0" />
    </svg>;
  }
  if (label.includes("wash") || label.includes("spa") || label.includes("condition")) {
    return <svg aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4">
      <path d="M24 5S12 19 12 28a12 12 0 0 0 24 0C36 19 24 5 24 5Z" />
      <path d="M19 30c.5 3 2 4 5 5" />
    </svg>;
  }
  return <svg aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4">
    <circle cx="12" cy="12" r="5" /><circle cx="12" cy="36" r="5" />
    <path d="m16 15 22 21M16 33 38 12" />
  </svg>;
}

export default function SalonDetailsSheet({
  location,
  imageUrl,
  barbers,
  saved,
  busy,
  directions,
  origin,
  onClose,
  onToggleSaved,
  onContinue
}) {
  const [activeTab, setActiveTab] = useState("services");
  const [routeEstimate, setRouteEstimate] = useState(null);
  const [routeError, setRouteError] = useState("");
  const [selectedIds, setSelectedIds] = useState(() => location.services[0]?.id ? [location.services[0].id] : []);
  const [barberId, setBarberId] = useState("");
  const selectedServices = location.services.filter((service) => selectedIds.includes(service.id));
  const preferredBarber = barbers.find((barber) => barber.id === barberId);
  const totalPrice = selectedServices.reduce((sum, service) => sum + Math.max(0, Number(service.price) || 0), 0);
  const totalMinutes = selectedServices.reduce((sum, service) => sum + Math.max(0, Number(service.duration) || 0), 0);

  useEffect(() => {
    const destination = { latitude: Number(location.latitude), longitude: Number(location.longitude) };
    if (!origin || !geoapifyKey || !Number.isFinite(destination.latitude) || !Number.isFinite(destination.longitude)) {
      setRouteEstimate(null);
      setRouteError("");
      return undefined;
    }
    const controller = new AbortController();
    setRouteEstimate(null);
    setRouteError("");
    getRouteEstimate(origin, destination, geoapifyKey, controller.signal)
      .then((estimate) => { if (!controller.signal.aborted) setRouteEstimate(estimate); })
      .catch(() => {
        if (!controller.signal.aborted) setRouteError("Road distance and ETA are temporarily unavailable.");
      });
    return () => controller.abort();
  }, [origin?.latitude, origin?.longitude, location.latitude, location.longitude]);

  function toggleService(serviceId) {
    triggerHaptic();
    setSelectedIds((current) => current.includes(serviceId)
      ? current.filter((id) => id !== serviceId)
      : [...current, serviceId]);
  }

  return (
    <BottomSheet
      title="BYS"
      className="salon-detail-sheet"
      onClose={onClose}
      headerLeadingAction={
        <button type="button" className="salon-detail-back" aria-label="Back to salon results" onClick={() => window.history.back()}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
        </button>
      }
      headerAction={
        <button
          type="button"
          className={`salon-detail-save${saved ? " saved" : ""}`}
          aria-label={saved ? `Remove ${location.name} from Saved` : `Save ${location.name}`}
          aria-pressed={saved}
          disabled={busy}
          onClick={onToggleSaved}
        >
          <span aria-hidden="true">{saved ? "♥" : "♡"}</span>
        </button>
      }
    >
      <div className="salon-detail-scroll">
        <PhotoStrip location={location} imageUrl={imageUrl}/>
        <div className="salon-detail-content">
        <div className="salon-detail-summary">
          <h2>{location.name}</h2>
          {location.description && <p className="salon-detail-description">{location.description}</p>}
          <p>
            <span className="salon-detail-rating">
              {location.rating !== null && location.rating !== undefined
                ? <><span className="salon-detail-rating-star" aria-hidden="true">★</span> {Number(location.rating).toFixed(1)} ({location.verifiedReviewCount} reviews)</>
                : "Not yet rated"}
            </span>
            <span className="salon-detail-address">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" />
              </svg>
              {[location.locality || location.address, location.distanceKm !== null && location.distanceKm !== undefined
                ? `${Number(location.distanceKm).toFixed(1)} km`
                : null].filter(Boolean).join(" · ") || "Address unavailable"}
            </span>
          </p>
          <div className="salon-detail-facts">
            <span className={location.isOpen === true ? "open" : location.isOpen === false ? "closed" : ""}>
              {location.isOpen === true ? "Open" : location.isOpen === false ? "Closed" : "Hours unverified"}
            </span>
            {location.waitMinutes !== null && location.waitMinutes !== undefined && (
              <span>{Number(location.waitMinutes) === 0 ? "No wait" : `~${location.waitMinutes} min wait`}</span>
            )}
            <a href={directions} target="_blank" rel="noreferrer">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m4 4 16-1-5 18-4-8-7-4Z" /><path d="m11 13 5-5" />
              </svg>
              Directions
            </a>
          </div>
          {routeEstimate && <p className="salon-route-estimate" role="status">
            Road route: {routeEstimate.distanceKm.toFixed(1)} km · about {routeEstimate.durationMinutes} min
          </p>}
          {routeError && <p className="salon-route-estimate" role="status">{routeError}</p>}
        </div>

        <nav className="salon-detail-tabs" aria-label="Salon details">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={activeTab === id}
              className={activeTab === id ? "active" : ""}
              onClick={() => {
                triggerHaptic();
                setActiveTab(id);
              }}
            >
              {label}
            </button>
          ))}
        </nav>

        {activeTab === "services" && (
          <div className="salon-detail-list" aria-label="Available services">
            {location.services.map((service) => {
              const selected = selectedIds.includes(service.id);
              const price = Math.max(0, Number(service.price) || 0);
              const duration = Math.max(0, Number(service.duration) || 0);
              return (
                <button
                  type="button"
                  className={`salon-detail-service${selected ? " selected" : ""}`}
                  key={service.id}
                  aria-pressed={selected}
                  onClick={() => toggleService(service.id)}
                >
                  <span className="salon-detail-service-icon"><ServiceIcon service={service} /></span>
                  <span className="salon-detail-service-copy">
                    <strong>{service.name}</strong>
                    <span>{formatCurrency(price)} · {duration} min</span>
                  </span>
                  <span className="salon-detail-service-state" aria-hidden="true">{selected ? "✓" : "+"}</span>
                </button>
              );
            })}
            {!location.services.length && <p className="muted">No active services are listed for this branch.</p>}
            <details className="salon-detail-preference">
              <summary>
                <span>Preferred barber</span>
                <strong>{preferredBarber?.name || "Any available"}</strong>
              </summary>
              <div className="salon-detail-preference-options">
                <button
                  type="button"
                  className={barberId === "" ? "selected" : ""}
                  aria-pressed={barberId === ""}
                  onClick={() => {
                    triggerHaptic();
                    setBarberId("");
                  }}
                >
                  Any available barber
                </button>
                {barbers.map((barber) => (
                  <button
                    type="button"
                    className={barberId === barber.id ? "selected" : ""}
                    aria-pressed={barberId === barber.id}
                    key={barber.id}
                    onClick={() => {
                      triggerHaptic();
                      setBarberId(barber.id);
                    }}
                  >
                    {barber.name}
                  </button>
                ))}
                {!barbers.length && <p className="muted">No barber profiles are published for this branch.</p>}
              </div>
            </details>
          </div>
        )}

        {activeTab === "barbers" && (
          <div className="salon-detail-list">
            <p className="salon-detail-helper">Preference only; live availability is checked when you choose a time.</p>
            <button
              type="button"
              className={`salon-detail-service${barberId === "" ? " selected" : ""}`}
              aria-pressed={barberId === ""}
              onClick={() => setBarberId("")}
            >
              <span className="salon-detail-service-copy">
                <strong>Any available barber</strong>
                <span>We'll match your services to an available barber.</span>
              </span>
              <span className="salon-detail-service-state" aria-hidden="true">{barberId === "" ? "✓" : "+"}</span>
            </button>
            {barbers.map((barber) => (
              <button
                type="button"
                className={`salon-detail-service${barberId === barber.id ? " selected" : ""}`}
                key={barber.id}
                aria-pressed={barberId === barber.id}
                onClick={() => setBarberId(barber.id)}
              >
                <span className="salon-detail-service-copy">
                  <strong>{barber.name}</strong>
                  <span>Preferred barber</span>
                </span>
                <span className="salon-detail-service-state" aria-hidden="true">{barberId === barber.id ? "✓" : "+"}</span>
              </button>
            ))}
            {!barbers.length && <p className="muted">No barber profiles are published for this branch.</p>}
          </div>
        )}

        {activeTab === "reviews" && (
          <div className="salon-detail-reviews">
            <strong>
              {location.rating !== null && location.rating !== undefined
                ? `★ ${Number(location.rating).toFixed(1)}`
                : "No verified rating yet"}
            </strong>
            <span>{Number(location.verifiedReviewCount || 0)} verified reviews</span>
            <p>Ratings are based on verified completed visits.</p>
          </div>
        )}

        </div>
      </div>
      <div className="salon-detail-sticky-footer">
        <div>
          <span>{selectedServices.length} {selectedServices.length === 1 ? "service" : "services"} · {totalMinutes} min</span>
          <strong>{formatCurrency(totalPrice)}</strong>
        </div>
        <button
          type="button"
          className="button"
          disabled={!selectedServices.length}
          onClick={() => onContinue(selectedIds, barberId)}
        >
          Continue <span aria-hidden="true">→</span>
        </button>
      </div>
    </BottomSheet>
  );
}
