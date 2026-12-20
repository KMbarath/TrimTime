import React from "react";

export function Field({ label, hint, children, ...props }) {
  const generatedId = React.useId();
  const id = props.id || generatedId;
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      {children || <input id={id} {...props} />}
      {hint && <small className="field-hint">{hint}</small>}
    </label>
  );
}

export function SelectField({ label, children, ...props }) {
  const generatedId = React.useId();
  const id = props.id || generatedId;
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      <select id={id} {...props}>{children}</select>
    </label>
  );
}

export function Card({ className = "", children, ...props }) {
  return <section className={`card ${className}`.trim()} {...props}>{children}</section>;
}

export function EmptyState({ title, children }) {
  return (
    <div className="empty-state">
      <span className="empty-mark" aria-hidden="true">T</span>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

export function StatusPill({ status }) {
  const value = String(status || "unknown").toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  return <span className={`status-pill status-${value}`}>{String(status || "Unknown").replaceAll("_", " ")}</span>;
}

export function Feedback({ error, success }) {
  if (!error && !success) return null;
  return (
    <p className={`feedback ${error ? "feedback-error" : "feedback-success"}`} role={error ? "alert" : "status"}>
      {error || success}
    </p>
  );
}

export function triggerHaptic() {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    navigator.vibrate(8);
  }
}

export function formatDate(value, options = {}) {
  if (!value) return "Not scheduled";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    ...options
  }).format(date);
}

export function formatCurrency(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "Price not listed";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0
  }).format(amount);
}

export function readField(record, ...keys) {
  for (const key of keys) {
    if (record?.[key] !== undefined && record?.[key] !== null) return record[key];
  }
  return undefined;
}

export function describeError(error) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}
