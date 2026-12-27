function validPoint(point) {
  return point && Number.isFinite(Number(point.latitude)) && Number(point.latitude) >= -90
    && Number(point.latitude) <= 90 && Number.isFinite(Number(point.longitude))
    && Number(point.longitude) >= -180 && Number(point.longitude) <= 180;
}

function locationKey(userId) {
  return `trimtime.customer-location.${userId}`;
}

export function saveCustomerLocation(userId, location) {
  if (!userId || !validPoint(location)) return;
  const saved = {
    latitude: Number(location.latitude),
    longitude: Number(location.longitude),
    accuracy: location.accuracy != null && Number.isFinite(Number(location.accuracy))
      ? Number(location.accuracy) : null,
    address: typeof location.address === "string" ? location.address : "",
    formatted: typeof location.formatted === "string" ? location.formatted : "",
    locality: typeof location.locality === "string" ? location.locality : "",
    city: typeof location.city === "string" ? location.city : "",
    pinCode: typeof location.pinCode === "string" ? location.pinCode : "",
  };
  try { globalThis.localStorage?.setItem(locationKey(userId), JSON.stringify(saved)); }
  catch { /* Location prefill is optional when browser storage is unavailable. */ }
}

export function loadCustomerLocation(userId) {
  if (!userId) return null;
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(locationKey(userId)) || "null");
    if (!validPoint(saved)) return null;
    return {
      latitude: Number(saved.latitude),
      longitude: Number(saved.longitude),
      accuracy: saved.accuracy != null && Number.isFinite(Number(saved.accuracy))
        ? Number(saved.accuracy) : null,
      address: typeof saved.address === "string" ? saved.address : "",
      formatted: typeof saved.formatted === "string" ? saved.formatted : "",
      locality: typeof saved.locality === "string" ? saved.locality : "",
      city: typeof saved.city === "string" ? saved.city : "",
      pinCode: typeof saved.pinCode === "string" ? saved.pinCode : "",
    };
  } catch {
    return null;
  }
}

export function clearCustomerLocation(userId) {
  if (!userId) return;
  try { globalThis.localStorage?.removeItem(locationKey(userId)); }
  catch { /* Location prefill is optional when browser storage is unavailable. */ }
}
