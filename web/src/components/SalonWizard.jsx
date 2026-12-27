import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import BottomSheet from "./BottomSheet.jsx";
import { forwardGeocode, readDeviceLocation, reverseGeocode } from "./location.js";
import { loadCustomerLocation } from "./customerLocation.js";

const MapView = lazy(() => import("./MapView.jsx"));
const key = import.meta.env.VITE_GEOAPIFY_API_KEY || import.meta.env.VITE_GEOAPIFY_KEY || "";

async function lookup(kind, params, signal) {
  return kind === "reverse"
    ? reverseGeocode({ latitude: Number(params.latitude), longitude: Number(params.longitude) }, key, signal)
    : forwardGeocode(params.text, key, signal);
}

export default function SalonWizard({ application, user, submit, busy }) {
  const draftKey = `trimtime.owner-draft.${user?.id || "anonymous"}`;
  const [initialLocation] = useState(() => {
    let draft = {};
    try { draft = JSON.parse(localStorage.getItem(draftKey) || "{}"); } catch {}
    const savedCustomerLocation = loadCustomerLocation(user?.id);
    const applicationHasLocation = Boolean(application?.address
      || (application?.latitude != null && application?.longitude != null));
    const draftHasLocation = Boolean(draft.address
      || (draft.latitude != null && draft.longitude != null));
    const useCustomerLocation = Boolean(savedCustomerLocation
      && !applicationHasLocation && !draftHasLocation);
    return {
      fromCustomer: useCustomerLocation,
      point: useCustomerLocation ? {
        latitude: savedCustomerLocation.latitude,
        longitude: savedCustomerLocation.longitude,
      } : null,
      data: {
      name: application?.salonName || application?.name || "",
      address: application?.address || (useCustomerLocation
        ? savedCustomerLocation.formatted || savedCustomerLocation.address : ""),
      locality: application?.locality || (useCustomerLocation ? savedCustomerLocation.locality : ""),
      city: application?.city || (useCustomerLocation ? savedCustomerLocation.city : ""),
      pinCode: application?.pinCode || (useCustomerLocation ? savedCustomerLocation.pinCode : ""),
      latitude: application?.latitude == null
        ? useCustomerLocation ? savedCustomerLocation.latitude : null
        : Number(application.latitude),
      longitude: application?.longitude == null
        ? useCustomerLocation ? savedCustomerLocation.longitude : null
        : Number(application.longitude),
      ...draft,
      }
    };
  });
  const [data, setData] = useState(initialLocation.data);
  const [pin, setPin] = useState(() => data.latitude != null && data.longitude != null
    ? { latitude: data.latitude, longitude: data.longitude }
    : initialLocation.point);
  const [search, setSearch] = useState("");
  const [busyLocation, setBusyLocation] = useState(false);
  const [picker, setPicker] = useState(null);
  const [locationMessage, setLocationMessage] = useState(() => initialLocation.fromCustomer
    ? "Your saved customer location is prefilled. Confirm or change it before creating the salon."
    : "");
  const job = useRef(null);

  useEffect(() => () => job.current?.abort(), []);

  useEffect(() => {
    if (data.address.trim() || !pin || !key) return undefined;
    const controller = new AbortController();
    job.current = controller;
    setBusyLocation(true);
    lookup("reverse", pin, controller.signal)
      .then(place => {
        if (controller.signal.aborted || !place) return;
        setData(current => current.address.trim() ? current : {
          ...current,
          address: place.formatted || place.address || "",
          locality: place.locality || "",
          city: place.city || "",
          pinCode: place.pinCode || "",
        });
        setLocationMessage("Your saved customer coordinates are prefilled. Check the address and confirm or change it.");
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setLocationMessage(`${error instanceof Error ? error.message : "Address lookup unavailable."} Enter the address manually.`);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusyLocation(false);
      });
    return () => controller.abort();
  }, [data.address, pin?.latitude, pin?.longitude]);

  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({
        name: data.name,
        address: data.address,
        locality: data.locality,
        city: data.city,
        pinCode: data.pinCode,
        latitude: pin?.latitude ?? null,
        longitude: pin?.longitude ?? null,
      }));
    } catch {}
  }, [data, draftKey, pin]);

  const validName = data.name.trim().length >= 2;
  const validAddress = data.address.trim().length >= 4;
  const owner = application?.profileName || user.displayName || user.name;
  const canCreate = validName && validAddress && pin && user.phone && !busy && !busyLocation;

  function closePicker() {
    job.current?.abort();
    setBusyLocation(false);
    setPicker(null);
    setSearch("");
  }

  function applyPoint(point, place) {
    setPin(point);
    setData(current => ({
      ...current,
      address: place?.formatted || place?.address || "",
      city: place?.city || "", locality: place?.locality || "", pinCode: place?.pinCode || ""
    }));
    setLocationMessage(place?.address || place?.formatted
      ? "Location selected. Check the shop address below."
      : "Pin saved. Enter your shop address below.");
  }

  async function locate(kind, selection) {
    job.current?.abort();
    const controller = new AbortController();
    job.current = controller;
    const { signal } = controller;
    const gps = kind === "gps";
    const tell = message => gps ? setLocationMessage(message)
      : setPicker(current => current && { ...current, message });
    setBusyLocation(true);
    tell("");
    let point;
    let timer;
    try {
      if (gps && !window.isSecureContext) {
        tell("Location needs HTTPS or localhost. Choose Change Location to place a pin.");
        return;
      }
      if (gps) point = await readDeviceLocation(navigator.geolocation);
      else if (kind === "pin") point = selection;
      if (signal.aborted) return;
      if (point && !gps) setPicker({ point, place: null, message: "" });
      timer = setTimeout(() => {
        if (signal.aborted) return;
        controller.abort();
        setBusyLocation(false);
        if (gps) applyPoint(point, null);
        else tell("Lookup timed out. Tap the map and enter the address on the setup page.");
      }, 8000);
      const place = key ? await lookup(kind === "search" ? "search" : "reverse",
        point || { text: search }, signal) : null;
      if (signal.aborted) return;
      if (!point && !place) {
        tell("Search unavailable. Tap your shop on the map.");
        return;
      }
      if (gps) applyPoint(point, place);
      else setPicker({
        point: point || { latitude: place.latitude, longitude: place.longitude },
        place, message: place?.formatted || place?.address || "Pin selected. Enter the address after choosing this location."
      });
    } catch (error) {
      if (signal.aborted) return;
      if (gps && point) applyPoint(point, null);
      else if (gps) tell((error.code === 1 ? "Location permission denied." :
        error.code === 3 ? "Location timed out." : "Device location unavailable.") + " Tap Change Location to select your shop.");
      else tell(point ? "Pin selected. Enter the address on the setup page." : "Couldn’t find that address. Try again or tap the map.");
    } finally {
      clearTimeout(timer);
      if (!signal.aborted) setBusyLocation(false);
    }
  }

  function editAddress(event) {
    job.current?.abort();
    setBusyLocation(false);
    setData({ ...data, address: event.target.value, city: "", locality: "", pinCode: "" });
    setLocationMessage("");
  }

  return (
    <form className="card stack-form salon-wizard" onSubmit={event => {
      event.preventDefault();
      if (canCreate && !picker) submit({ ...data, name: data.name.trim(), address: data.address.trim(), ...pin });
    }}>
      <label className="field">Salon name
        <input required minLength={2} maxLength={120} value={data.name}
          onChange={event => setData({ ...data, name: event.target.value })} />
      </label>
      <div className="setup-identity">
        <div><small>Owner or manager</small><strong>{owner || "Update name in Profile"}</strong></div>
        <div><small>Verified mobile</small><strong>{user.phone}</strong></div>
      </div>
      <button type="button" className="button setup-gps" disabled={busy || busyLocation}
        onClick={() => locate("gps")}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 0v4m0 16v4M0 12h4m16 0h4"/>
        </svg>
        {busyLocation && !picker ? "Finding your shop…" : "Use Current Location"}
      </button>
      <div className="setup-address">
        <label htmlFor="shop-address">Shop address</label>
        <button type="button" disabled={busy || busyLocation} onClick={() => setPicker({ point: pin, message: "" })}>
          Change Location
        </button>
      </div>
      <textarea id="shop-address" required minLength={4} maxLength={300} rows={2} value={data.address}
        disabled={busy || busyLocation} onChange={editAddress} placeholder="Street, locality, city and PIN" />
      <small role="status">{locationMessage || (!pin ? "Use GPS or choose a point on the map." :
        validAddress ? "Location selected" : "Enter a complete address for this pin.")}</small>
      <button type="submit" disabled={!canCreate} className="button setup-create">
        {busy ? "Creating your salon…" : "Create My Salon"}
      </button>
      {picker && <BottomSheet title="Choose shop location" className="setup-picker" onClose={closePicker}>
        <div className="setup-picker-body">
          <div className="button-row">
            <input type="search" aria-label="Search address" placeholder="Search address" value={search}
              onChange={event => setSearch(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (search.trim() && !busyLocation) void locate("search");
                }
              }} />
            <button type="button" className="button" disabled={!search.trim() || busyLocation}
              onClick={() => locate("search")}>Search</button>
          </div>
          <Suspense fallback={<p>Loading map…</p>}>
            <MapView locations={[]} center={picker.point} userLocation={picker.point}
              selectable onPick={point => locate("pin", point)} />
          </Suspense>
          <small role="status">{busyLocation ? "Finding address…" : picker.message}</small>
          <button type="button" className="button setup-create" disabled={!picker.point || busyLocation}
            onClick={() => {
              if (picker.point !== pin) applyPoint(picker.point, picker.place);
              window.history.back();
            }}>Use This Location</button>
        </div>
      </BottomSheet>}
    </form>
  );
}
