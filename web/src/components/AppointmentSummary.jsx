import React from "react";

export function checkoutPrice(value) {
  return "₹" + Number(value).toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 });
}

const paths = {
  person: "M5 21a7 7 0 0 1 14 0M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  edit: "M4 20l1-5L17 3l4 4L9 19zM14 6l4 4",
  cut: "M8 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M8 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M7 8l14 11M7 16L21 5",
  wallet: "M20 8H5a2 2 0 0 1 0-4h13v4M3 6v12q0 2 2 2h15V8M21 12h-6v4h6z",
  phone: "M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2M11 18h2",
  card: "M3 5h18v14H3zM3 10h18M7 15h3"
};

export function CheckoutIcon({ name }) {
  return <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function PaymentChoice({ value, selected, onChange, disabled, icon, title, children }) {
  return <label>
    <CheckoutIcon name={icon} />
    <span><strong>{title}</strong><small>{children}</small></span>
    <input type="radio" name="booking-payment" value={value} checked={selected === value}
      disabled={disabled} onChange={() => onChange(value)} />
  </label>;
}

export default function AppointmentSummary({ customer, editName, services, total, barber, minutes, editServices }) {
  return <section className="checkout-details" aria-label="Visit summary">
    <button type="button" onClick={editName} aria-label="Edit customer name"><CheckoutIcon name="person"/><span>{customer || "Name for this visit"}</span><CheckoutIcon name="edit"/></button>
    <div><CheckoutIcon name="cut"/><span>{services}</span><strong>{total == null ? "—" : checkoutPrice(total)}</strong></div>
    <div><CheckoutIcon name="person"/><span>Barber: {barber}</span>{minutes ? minutes + " min" : "—"}</div>
    {editServices && <button type="button" className="booking-text-action" onClick={editServices}>Edit services or barber</button>}
  </section>;
}
