import React, { useEffect, useRef, useState } from "react";

export default function BottomSheet({ title, onClose, headerLeadingAction, headerAction, className = "", children }) {
  const dialogRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const closeTimerRef = useRef(null);
  const pointerStartRef = useRef(null);
  const swipedRef = useRef(false);
  const closingRef = useRef(false);
  const sheetIdRef = useRef(`trimtime-sheet-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`}`);
  const [closing, setClosing] = useState(false);
  onCloseRef.current = onClose;

  function requestClose() {
    const dialog = dialogRef.current;
    if (!dialog?.open || closingRef.current) return;
    if (window.history.state?.trimtimeSheet === sheetIdRef.current) {
      window.history.back();
      return;
    }
    closingRef.current = true;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      dialog.close();
      return;
    }
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      if (dialog.open) dialog.close();
    }, 260);
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    const close = () => onCloseRef.current?.();
    const handlePopState = (event) => {
      if (event.state?.trimtimeSheet === sheetIdRef.current) {
        if (!dialog.open) dialog.showModal();
        return;
      }
      if (dialog.open) {
        closingRef.current = true;
        dialog.close();
      }
    };
    window.history.pushState({ ...window.history.state, trimtimeSheet: sheetIdRef.current }, "", window.location.href);
    dialog.showModal();
    dialog.addEventListener("close", close);
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.clearTimeout(closeTimerRef.current);
      dialog.removeEventListener("close", close);
      window.removeEventListener("popstate", handlePopState);
      if (dialog.open) dialog.close();
    };
  }, []);

  function handlePointerDown(event) {
    if (!event.isPrimary) return;
    pointerStartRef.current = { y: event.clientY, time: performance.now() };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handlePointerUp(event) {
    const start = pointerStartRef.current;
    pointerStartRef.current = null;
    if (!start) return;
    const distance = event.clientY - start.y;
    const elapsed = Math.max(1, performance.now() - start.time);
    if (distance > 72 || (distance > 28 && distance / elapsed > 0.55)) {
      swipedRef.current = true;
      window.setTimeout(() => { swipedRef.current = false; }, 600);
      requestClose();
    }
  }

  function handleAnimationEnd(event) {
    if (event.target !== dialogRef.current || event.animationName !== "sheet-exit") return;
    window.clearTimeout(closeTimerRef.current);
    if (dialogRef.current.open) dialogRef.current.close();
  }

  return (
    <dialog
      className={`bottom-sheet${className ? ` ${className}` : ""}${closing ? " is-closing" : ""}`}
      ref={dialogRef}
      aria-labelledby="bottom-sheet-title"
      onAnimationEnd={handleAnimationEnd}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) requestClose();
      }}
    >
      <header className="bottom-sheet-header">
        <button
          type="button"
          className="bottom-sheet-grabber"
          aria-label="Dismiss sheet"
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => { pointerStartRef.current = null; }}
          onClick={(event) => {
            if (swipedRef.current) {
              swipedRef.current = false;
              event.preventDefault();
              return;
            }
            requestClose();
          }}
        >
          <span aria-hidden="true" />
        </button>
        <div className={`bottom-sheet-title-row${headerLeadingAction ? " has-leading-action" : ""}`}>
          {headerLeadingAction}
          <h2 id="bottom-sheet-title">{title}</h2>
          {headerAction || (
            <button type="button" className="bottom-sheet-close" onClick={requestClose} aria-label="Close sheet">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          )}
        </div>
      </header>
      {children}
    </dialog>
  );
}
