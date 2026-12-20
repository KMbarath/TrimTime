import React, { useState } from "react";
import BottomSheet from "./BottomSheet.jsx";
import { formatCurrency, triggerHaptic } from "./ui.jsx";

const tabs = [
  ["services", "Services"],
  ["barbers", "Barbers"],
  ["reviews", "Reviews"]
];

export default function SalonDetailsSheet({
  location,
  imageUrl,
  barbers,
  saved,
  busy,
  directions,
  onClose,
  onToggleSaved,
  onContinue
}) {
  const [activeTab, setActiveTab] = useState("services");
  const [selectedIds, setSelectedIds] = useState(() => location.services[0]?.id ? [location.services[0].id] : []);
  const [barberId, setBarberId] = useState("");
  const selectedServices = location.services.filter((service) => selectedIds.includes(service.id));
  const preferredBarber = barbers.find((barber) => barber.id === barberId);
  const totalPrice = selectedServices.reduce((sum, service) => sum + Math.max(0, Number(service.price) || 0), 0);
  const totalMinutes = selectedServices.reduce((sum, service) => sum + Math.max(0, Number(service.duration) || 0), 0);

  function toggleService(serviceId) {
    triggerHaptic();
    setSelectedIds((current) => current.includes(serviceId)
      ? current.filter((id) => id !== serviceId)
      : [...current, serviceId]);
  }

  return (
    <BottomSheet
      title="TrimTime"
      className="salon-detail-sheet"
      onClose={onClose}
      headerLeadingAction={
        <button type="button" className="salon-detail-back" aria-label="Back to salons" onClick={onClose}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="m15 18-6-6 6-6M9 12h11" />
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
      <div className="salon-detail-hero">
        {imageUrl
          ? <img src={imageUrl} alt="" />
          : <div className="salon-detail-hero-fallback" aria-hidden="true">TrimTime</div>}
      </div>
      <div className="salon-detail-content">
        <div className="salon-detail-summary">
          <h2>{location.name}</h2>
          <p>
            <span className="salon-detail-rating">
              {location.rating !== null && location.rating !== undefined
                ? `★ ${Number(location.rating).toFixed(1)} (${location.verifiedReviewCount} reviews)`
                : "Not yet rated"}
            </span>
            <span>{[location.locality, location.distanceKm !== null && location.distanceKm !== undefined
              ? `${Number(location.distanceKm).toFixed(1)} km`
              : null].filter(Boolean).join(" · ")}</span>
          </p>
          <div className="salon-detail-facts">
            <span className={location.isOpen === true ? "open" : location.isOpen === false ? "closed" : ""}>
              {location.isOpen === true ? "Open" : location.isOpen === false ? "Closed" : "Hours unavailable"}
            </span>
            {location.waitMinutes !== null && location.waitMinutes !== undefined && (
              <span>{Number(location.waitMinutes) === 0 ? "No wait" : `~${location.waitMinutes} min wait`}</span>
            )}
            <a href={directions} target="_blank" rel="noreferrer">Directions</a>
          </div>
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
                  <span className="salon-detail-service-icon" aria-hidden="true">✂</span>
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
      </div>
    </BottomSheet>
  );
}
