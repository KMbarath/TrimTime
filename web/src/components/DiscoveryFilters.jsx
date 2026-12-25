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
const distanceOptions = ["", "1", "3", "5", "10", "20", "50"];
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

function RatingWaitChoices({ value, onChange }) {
  const choices = [
    { label: "Any rating", pressed: !value.minRating, patch: { minRating: "" } },
    { label: "4+ stars", pressed: value.minRating === "4", patch: { minRating: "4" } },
    { label: "<15 min", pressed: value.maxWait === "15", patch: { maxWait: "15" } }
  ];

  return (
    <fieldset className="filter-choice-group">
      <legend>Rating &amp; wait</legend>
      <div className="filter-choice-list filter-rating-wait-list" role="group" aria-label="Rating and wait">
        {choices.map(({ label, pressed, patch }) => (
          <button
            type="button"
            className={`filter-choice${pressed ? " selected" : ""}`}
            aria-pressed={pressed}
            key={label}
            onClick={() => {
              triggerHaptic();
              onChange(patch);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export default function DiscoveryFilters({ value, services, sort, locationAvailable, onChange, onApply, onClose, onReset }) {
  const [selectedSort, setSelectedSort] = useState(sort);
  const allCategories = [...new Set(services.map((service) => service.categoryName).filter(Boolean))];
  const featuredCategories = ["Haircut", "Beard", "Unisex"];
  const categories = [
    ...featuredCategories.filter((category) => allCategories.includes(category)),
    ...allCategories.filter((category) => !featuredCategories.includes(category)).sort()
  ];
  const serviceNames = [...new Set(services.map((service) => service.name).filter(Boolean))].sort();
  const prices = services.reduce((availablePrices, service) => {
    const price = Number(service.maximumPrice ?? service.price ?? service.priceInr);
    if (Number.isFinite(price) && price >= 0) availablePrices.push(price);
    return availablePrices;
  }, []);
  const priceCeiling = Math.max(0, ...prices);
  const update = (patch) => onChange({ ...value, ...patch });
  const reset = () => {
    triggerHaptic();
    setSelectedSort("name");
    onReset();
  };

  return (
    <BottomSheet
      title="Filters"
      className="discovery-filter-sheet"
      onClose={onClose}
      headerAction={<button type="button" className="filter-reset-button" onClick={reset}>Reset</button>}
    >
      <p className="filter-sheet-subtitle">Refine nearby salons</p>
      <form className="discovery-filter-form" onSubmit={(event) => {
        event.preventDefault();
        triggerHaptic();
        onApply(value, selectedSort);
      }}>
        <ChoiceChips
          label="Service"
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

        {priceCeiling > 0 ? (
          <PriceRangeSlider
            value={value}
            maximum={priceCeiling}
            onChange={(range) => onChange(range)}
          />
        ) : (
          <fieldset className="price-range-control">
            <legend>Price range</legend>
            <p className="filter-choice-hint">Price values are unavailable for range filtering.</p>
          </fieldset>
        )}

        <RatingWaitChoices value={value} onChange={update} />

        <div className="filter-switch-list">
          <FilterSwitch checked={value.openNow} onChange={(openNow) => update({ openNow })}>
            Open now
          </FilterSwitch>
          <FilterSwitch checked={value.available} onChange={(available) => update({ available })}>
            Available barber
          </FilterSwitch>
          <FilterSwitch
            checked={value.appointmentAvailable}
            ariaLabel="Appointment available today"
            onChange={(appointmentAvailable) => update({ appointmentAvailable })}
          >
            Appointment available
          </FilterSwitch>
        </div>

        <details className="filter-advanced-options">
          <summary>More options</summary>
          <div className="filter-advanced-content">
            <ChoiceChips
              label="Additional rating"
              value={value.minRating}
              options={[
                ["", "Any rating"],
                ["3", "3+", "3 stars and above"],
                ["4.5", "4.5+", "4.5 stars and above"]
              ]}
              onSelect={(minRating) => update({ minRating })}
            />
            <ChoiceChips
              label="Maximum wait"
              value={value.maxWait}
              options={[
                ["", "Any wait"],
                ["30", "30 min", "Maximum estimated wait of 30 minutes"],
                ["60", "60 min", "Maximum estimated wait of 60 minutes"]
              ]}
              onSelect={(maxWait) => update({ maxWait })}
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
            <ChoiceChips
              label="Sort by"
              value={selectedSort}
              options={sortOptions}
              onSelect={setSelectedSort}
            />
          </div>
        </details>

        <div className="filter-actions">
          <button type="submit" className="filter-apply-button">
            Apply filters <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}
