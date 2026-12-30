import React from "react";
import { createPortal } from "react-dom";

const FeedbackContext = React.createContext(null);

export function FeedbackProvider({ children }) {
  const [toast, setToast] = React.useState(null);
  const toastRef = React.useRef(null);
  const timer = React.useRef(null);
  const nextId = React.useRef(0);
  const suppressUntil = React.useRef(0);

  const dismiss = React.useCallback(() => {
    const currentToast = toastRef.current;
    window.clearTimeout(timer.current);
    toastRef.current = null;
    timer.current = null;
    setToast(null);
    currentToast?.onDismiss?.();
  }, []);

  const notify = React.useCallback((message, type, onDismiss, action) => {
    if (!message || Date.now() < suppressUntil.current) return;
    const currentToast = toastRef.current;
    if (currentToast?.message === message && currentToast.type === type) {
      if (onDismiss) currentToast.onDismiss = onDismiss;
      currentToast.action = action;
      return;
    }

    window.clearTimeout(timer.current);
    const nextToast = { id: ++nextId.current, message, type, onDismiss, action };
    toastRef.current = nextToast;
    setToast(nextToast);
    timer.current = window.setTimeout(() => {
      if (toastRef.current?.id !== nextToast.id) return;
      toastRef.current = null;
      timer.current = null;
      setToast(null);
      nextToast.onDismiss?.();
    }, 7000);
  }, []);

  React.useEffect(() => () => window.clearTimeout(timer.current), []);
  React.useEffect(() => {
    const handlePageChange = () => {
      suppressUntil.current = Date.now() + 300;
      const currentToast = toastRef.current;
      window.clearTimeout(timer.current);
      toastRef.current = null;
      timer.current = null;
      setToast(null);
      currentToast?.onDismiss?.();
    };
    window.addEventListener("trimtime:page-changed", handlePageChange);
    return () => window.removeEventListener("trimtime:page-changed", handlePageChange);
  }, []);
  const portalTarget = typeof document === "undefined"
    ? null
    : document.querySelector("dialog[open]") || document.body;

  return (
    <FeedbackContext.Provider value={notify}>
      {children}
      {toast && portalTarget && createPortal(
        <div className={`feedback-toast feedback-toast-${toast.type}`} role={toast.type === "error" ? "alert" : "status"}>
          <span className="feedback-toast-icon" aria-hidden="true">{toast.type === "error" ? "!" : "✓"}</span>
          <p>{toast.message}</p>
          {toast.action && <button
            type="button"
            className="feedback-toast-action"
            onClick={() => {
              const action = toast.action;
              dismiss();
              action.onClick();
            }}
          >{toast.action.label}</button>}
          <button type="button" aria-label="Dismiss notification" onClick={dismiss}>×</button>
        </div>,
        portalTarget,
      )}
    </FeedbackContext.Provider>
  );
}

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
      <span className="empty-mark" aria-hidden="true">✂</span>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

export function StatusPill({ status }) {
  const value = String(status || "unknown").toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  return <span className={`status-pill status-${value}`}>{String(status || "Unknown").replaceAll("_", " ")}</span>;
}

export function Feedback({ error, success, onDismiss, action }) {
  const notify = React.useContext(FeedbackContext);
  const message = error || success;
  const type = error ? "error" : "success";
  const onDismissRef = React.useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const actionRef = React.useRef(action);
  actionRef.current = action;

  React.useEffect(() => {
    if (message && notify) {
      notify(message, type, () => onDismissRef.current?.(), action
        ? { label: action.label, onClick: () => actionRef.current?.onClick?.() }
        : null);
    }
  }, [message, notify, type]);

  return null;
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
    ...options,
    hour12: true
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
