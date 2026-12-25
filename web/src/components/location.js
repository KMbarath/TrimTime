function validPoint(point) {
  return point && Number.isFinite(Number(point.latitude)) && Number(point.latitude) >= -90
    && Number(point.latitude) <= 90 && Number.isFinite(Number(point.longitude))
    && Number(point.longitude) >= -180 && Number(point.longitude) <= 180;
}

function geoapifyPlace(result) {
  if (!result || !validPoint({ latitude: result.lat, longitude: result.lon })) {
    throw new Error("No mapped address was returned for this search.");
  }
  return {
    address: result.address_line1 || result.street || null,
    locality: result.suburb || result.neighbourhood || result.quarter || null,
    city: result.city || result.town || result.village || null,
    district: result.county || result.district || null,
    state: result.state || null,
    pinCode: result.postcode || null,
    country: result.country || null,
    formatted: result.formatted || null,
    latitude: Number(result.lat),
    longitude: Number(result.lon)
  };
}

export function readDeviceLocation(geolocation, options = {}) {
  if (!geolocation?.getCurrentPosition) {
    return Promise.reject(new Error("Device location is unavailable."));
  }
  return new Promise((resolve, reject) => {
    try {
      geolocation.getCurrentPosition(({ coords }) => {
        const point = {
          latitude: Number(coords?.latitude),
          longitude: Number(coords?.longitude),
          accuracy: coords?.accuracy !== null && coords?.accuracy !== undefined
            && Number.isFinite(Number(coords.accuracy)) && Number(coords.accuracy) >= 0
            ? Number(coords.accuracy)
            : null
        };
        if (!validPoint(point)) {
          reject(new Error("The device returned invalid location coordinates."));
          return;
        }
        resolve(point);
      }, reject, {
        enableHighAccuracy: options.enableHighAccuracy ?? true,
        maximumAge: options.maximumAge ?? 0,
        timeout: options.timeout ?? 10000
      });
    } catch (error) {
      reject(error);
    }
  });
}

export async function reverseGeocode(point, apiKey, signal, fetchImplementation = fetch) {
  if (!validPoint(point)) throw new Error("A valid location is required for reverse geocoding.");
  if (!apiKey) return null;
  const query = new URLSearchParams({
    lat: String(point.latitude),
    lon: String(point.longitude),
    apiKey
  });
  const response = await fetchImplementation(
    `https://api.geoapify.com/v1/geocode/reverse?${query}`,
    signal ? { signal } : undefined
  );
  if (!response.ok) throw new Error("Address lookup is unavailable.");
  const result = (await response.json()).results?.[0];
  if (!result) throw new Error("No address was returned for this location.");
  return geoapifyPlace(result);
}

export async function forwardGeocode(query, apiKey, signal, fetchImplementation = fetch) {
  const search = String(query || "").trim();
  if (!search) throw new Error("Enter an area, city, or PIN code.");
  if (!apiKey) return null;
  const params = new URLSearchParams({ text: search, filter: "countrycode:in", limit: "1", apiKey });
  const response = await fetchImplementation(
    `https://api.geoapify.com/v1/geocode/search?${params}`,
    signal ? { signal } : undefined
  );
  if (!response.ok) throw new Error("Location search is unavailable.");
  const result = (await response.json()).results?.[0];
  if (!result) throw new Error("No mapped location was found for this search.");
  return geoapifyPlace(result);
}

export function formatLocationLabel(location) {
  if (!location) return "";
  return [location.locality, location.city, location.pinCode].filter(Boolean).join(" · ")
    || location.formatted
    || "";
}
