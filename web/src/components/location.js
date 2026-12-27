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

const routeCache = new Map();

function providerFailure(label, status) {
  if (status === 401 || status === 403) {
    return new Error(`${label} was rejected. Check Geoapify key restrictions and allowed website origins.`);
  }
  if (status === 429) return new Error(`${label} reached its rate limit or usage quota. Try again later.`);
  if (status >= 500) return new Error(`${label} is unavailable right now. Try again later.`);
  return new Error(`${label} is unavailable. Enter the location manually or select it on the map.`);
}

async function requestGeoapify(url, options, label, fetchImplementation) {
  let response;
  try {
    response = await fetchImplementation(url, options);
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    throw new Error(`${label} could not reach Geoapify. Check your connection or key restrictions.`);
  }
  if (!response.ok) throw providerFailure(label, response.status);
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} returned an unreadable response. Enter the location manually or select it on the map.`);
  }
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
    format: "json",
    apiKey
  });
  const body = await requestGeoapify(
    `https://api.geoapify.com/v1/geocode/reverse?${query}`,
    signal ? { signal } : undefined,
    "Address lookup",
    fetchImplementation,
  );
  const result = body.results?.[0];
  if (!result) throw new Error("No address was returned for this location.");
  return geoapifyPlace(result);
}

export async function forwardGeocode(query, apiKey, signal, fetchImplementation = fetch) {
  const search = String(query || "").trim();
  if (!search) throw new Error("Enter an area, city, or PIN code.");
  if (!apiKey) return null;
  const params = new URLSearchParams({ text: search, format: "json", filter: "countrycode:in", limit: "1", apiKey });
  const body = await requestGeoapify(
    `https://api.geoapify.com/v1/geocode/search?${params}`,
    signal ? { signal } : undefined,
    "Location search",
    fetchImplementation,
  );
  const result = body.results?.[0];
  if (!result) throw new Error("No mapped location was found for this search.");
  return geoapifyPlace(result);
}

export function formatLocationLabel(location) {
  if (!location) return "";
  return [location.locality, location.city, location.pinCode].filter(Boolean).join(" · ")
    || location.formatted
    || "";
}

export async function getRouteEstimate(origin, destination, apiKey, signal, fetchImplementation = fetch) {
  if (!validPoint(origin) || !validPoint(destination)) throw new Error("Valid origin and destination coordinates are required.");
  if (!apiKey) return null;
  const cacheKey = [origin.latitude, origin.longitude, destination.latitude, destination.longitude]
    .map((value) => Number(value).toFixed(4)).join(",");
  if (routeCache.has(cacheKey)) return routeCache.get(cacheKey);
  const params = new URLSearchParams({
    waypoints: `${origin.latitude},${origin.longitude}|${destination.latitude},${destination.longitude}`,
    mode: "drive",
    apiKey
  });
  const body = await requestGeoapify(
    `https://api.geoapify.com/v1/routing?${params}`,
    signal ? { signal } : undefined,
    "Road route lookup",
    fetchImplementation,
  );
  const route = body.features?.[0]?.properties;
  const distanceMeters = Number(route?.distance);
  const durationSeconds = Number(route?.time);
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0
    || !Number.isFinite(durationSeconds) || durationSeconds < 0) {
    throw new Error("No road route was returned for these locations.");
  }
  const estimate = { distanceKm: distanceMeters / 1000, durationMinutes: Math.ceil(durationSeconds / 60) };
  if (routeCache.size >= 100) routeCache.delete(routeCache.keys().next().value);
  routeCache.set(cacheKey, estimate);
  return estimate;
}
