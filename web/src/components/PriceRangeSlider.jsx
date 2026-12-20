import React from "react";
import { formatCurrency } from "./ui.jsx";

function boundedValue(value, fallback, maximum) {
  if (value === "" || value === null || value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(maximum, Math.max(0, parsed)) : fallback;
}

export default function PriceRangeSlider({ value, maximum, onChange }) {
  const upperBound = Math.max(1, maximum);
  const step = Math.max(1, Math.ceil(upperBound / 100));
  const minimum = boundedValue(value.minPrice, 0, upperBound);
  const maximumSelected = Math.max(minimum, boundedValue(value.maxPrice, upperBound, upperBound));
  const lowPercent = (minimum / upperBound) * 100;
  const highPercent = (maximumSelected / upperBound) * 100;
  const updateMinimum = (next) => {
    const minPrice = Math.min(Number(next), maximumSelected);
    onChange({
      ...value,
      minPrice: minPrice === 0 ? "" : String(minPrice),
      maxPrice: maximumSelected >= upperBound ? "" : String(maximumSelected)
    });
  };
  const updateMaximum = (next) => {
    const maxPrice = Math.max(Number(next), minimum);
    onChange({
      ...value,
      minPrice: minimum === 0 ? "" : String(minimum),
      maxPrice: maxPrice >= upperBound ? "" : String(maxPrice)
    });
  };
  const summary = minimum === 0 && maximumSelected === upperBound
    ? "Any price"
    : `${minimum ? formatCurrency(minimum) : "₹0"} – ${maximumSelected === upperBound ? "Any" : formatCurrency(maximumSelected)}`;

  return (
    <fieldset className="price-range-control">
      <legend>Price range</legend>
      <div className="price-range-surface">
        <div className="price-range-summary" aria-live="polite">{summary}</div>
        <div className="price-range-track" style={{ "--range-start": `${lowPercent}%`, "--range-end": `${highPercent}%` }}>
          <input
            aria-label="Minimum price"
            type="range"
            min="0"
            max={upperBound}
            step={step}
            value={minimum}
            onChange={(event) => updateMinimum(event.target.value)}
          />
          <input
            aria-label="Maximum price"
            type="range"
            min="0"
            max={upperBound}
            step={step}
            value={maximumSelected}
            onChange={(event) => updateMaximum(event.target.value)}
          />
        </div>
      </div>
      <div className="price-range-bounds" aria-hidden="true">
        <span>₹0</span>
        <span>{formatCurrency(upperBound)}</span>
      </div>
    </fieldset>
  );
}
