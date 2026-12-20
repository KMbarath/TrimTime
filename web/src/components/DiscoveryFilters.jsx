import React, { useState } from "react";
import BottomSheet from "./BottomSheet.jsx";
import PriceRangeSlider from "./PriceRangeSlider.jsx";
import { triggerHaptic } from "./ui.jsx";

export const emptyDiscoveryFilters = {
  service: "",
  category: "",
  minPrice: "",
  maxPrice: "",
  minRating: "",
  radiusKm: "",
  maxWait: "",
  openNow: false,
  available: false,
  appointmentAvailable: false
};

const sortOptions = [
  ["name", "Recommended"],
  ["nearest", "Nearest"],
  ["rating", "Top rated"],
  ["price", "Lowest price"],
  ["wait", "Shortest wait"]
];
const distanceOptions = ["", "1", "3", "5", "10"];
function ChoiceChips({ label, options, value, onSelect, className = "", disabledValues = [], hint = "" }) {
  return (
    <fieldset className={`filter-choice-group ${className}`.trim()}>
      <legend>{label}</legend>
      {hint && <p className="filter-choice-hint">{hint}</p>}
      <div className="filter-choice-list" role="group" aria-label={label}>
        {options.map(([optionValue, optionLabel, accessibleLabel]) => (
          <button
            type="button"
            className={`filter-choice${String(value) === String(optionValue) ? " selected" : ""}`}
            aria-pressed={String(value) === String(optionValue)}
            aria-label={accessibleLabel || optionLabel}
            disabled={disabledValues.includes(optionValue)}
            key={optionValue || "any"}
            onClick={() => {
              triggerHaptic();
              onSelect(optionValue);
            }}
          >
            {optionLabel}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function FilterSwitch({ checked, onChange, children, ariaLabel }) {
  return (
    <label className="filter-switch">
      <span>{children}</span>
      <input
        type="checkbox"
        checked={checked}
        aria-label={ariaLabel}
        onChange={(event) => {
          triggerHaptic();
          onChange(event.target.checked);
        }}
      />
      <span className="filter-switch-track" aria-hidden="true"><span /></span>
    </label>
  );
}

export default function DiscoveryFilters({ value, services, sort, locationAvailable, onChange, onApply, onClose, onReset }) {
  const [selectedSort, setSelectedSort] = useState(sort);
  const [moreOpen, setMoreOpen] = useState(false);
  const categories = [...new Set(services.map((service) => service.categoryName).filter(Boolean))].sort();
  const serviceNames = [...new Set(services.map((service) => service.name).filter(Boolean))].sort();
  const highestPrice = services.reduce((maximum, service) => {
    const price = Number(service.price ?? service.priceInr);
    return Number.isFinite(price) && price >= 0 ? Math.max(maximum, price) : maximum;
  }, 0);
  const priceCeiling = Math.max(500, Math.ceil(highestPrice / 500) * 500);
  const update = (patch) => onChange({ ...value, ...patch });
  const reset = () => {
    triggerHaptic();
    setSelectedSort("name");
    setMoreOpen(false);
    onReset();
  };

  return (
    <BottomSheet
      title="Filters"
      className="discovery-filter-sheet"
      onClose={onClose}
      headerAction={
        <div className="filter-header-actions">
          <button
            type="button"
            className="filter-more-button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            More
          </button>
          <button type="button" className="filter-reset-button" onClick={reset}>Reset</button>
        </div>
      }
    >
      <p className="filter-sheet-subtitle">Refine nearby salons</p>
      <form className="discovery-filter-form" onSubmit={(event) => {
        event.preventDefault();
        triggerHaptic();
        onApply(value, selectedSort);
      }}>
        <ChoiceChips
          label="Service category"
          value={value.category}
          options={[["", "All"], ...categories.map((category) => [category, category])]}
          onSelect={(category) => update({ category, service: "" })}
        />

        <ChoiceChips
          label="Distance"
          value={value.radiusKm}
          options={distanceOptions.map((distance) => [distance, distance ? `${distance} km` : "Any"])}
          disabledValues={locationAvailable ? [] : distanceOptions.filter(Boolean)}
          hint={!locationAvailable ? "Choose a location to use distance filters." : ""}
          onSelect={(radiusKm) => update({ radiusKm })}
        />

        <PriceRangeSlider
          value={value}
          maximum={priceCeiling}
          onChange={(range) => onChange(range)}
        />

        <div className="filter-rating-wait">
          <ChoiceChips
            label="Rating"
            className="filter-compact-choice"
            value={value.minRating}
            options={[
              ["", "Any"],
              ["3", "3+", "3 stars and above"],
              ["4", "4+", "4 stars and above"],
              ["4.5", "4.5+", "4.5 stars and above"]
            ]}
            onSelect={(minRating) => update({ minRating })}
          />
          <ChoiceChips
            label="Wait"
            className="filter-compact-choice"
            value={value.maxWait}
            options={[
              ["", "Any"],
              ["15", "15m", "Maximum estimated wait of 15 minutes"],
              ["30", "30m", "Maximum estimated wait of 30 minutes"],
              ["60", "60m", "Maximum estimated wait of 60 minutes"]
            ]}
            onSelect={(maxWait) => update({ maxWait })}
          />
        </div>

        {moreOpen && (
          <div className="filter-advanced-content">
            <FilterSwitch
              checked={value.appointmentAvailable}
              ariaLabel="Appointment available today"
              onChange={(appointmentAvailable) => update({ appointmentAvailable })}
            >
              Appointment available today
            </FilterSwitch>
            <ChoiceChips
              label="Sort by"
              value={selectedSort}
              options={sortOptions}
              onSelect={setSelectedSort}
            />
            {serviceNames.length > 0 && (
              <ChoiceChips
                label="Specific service"
                className="filter-service-group"
                value={value.service}
                options={[["", "Any service"], ...serviceNames.map((service) => [service, service])]}
                onSelect={(service) => update({ service, category: "" })}
              />
            )}
          </div>
        )}

        <div className="filter-switch-list">
          <FilterSwitch checked={value.openNow} onChange={(openNow) => update({ openNow })}>
            Open now
          </FilterSwitch>
          <FilterSwitch checked={value.available} onChange={(available) => update({ available })}>
            Available barber
          </FilterSwitch>
        </div>

        <div className="filter-actions">
          <button type="submit" className="filter-apply-button">
            Apply filters <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}
