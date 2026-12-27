import test from "node:test";
import assert from "node:assert/strict";
import {
  forwardGeocode,
  getRouteEstimate,
  readDeviceLocation,
  reverseGeocode
} from "../../web/src/components/location.js";
import {
  clearCustomerLocation,
  loadCustomerLocation,
  saveCustomerLocation,
} from "../../web/src/components/customerLocation.js";
import {
  assertUniqueGeocodedLocations,
  distanceKm,
  lookupAddress,
  lookupCoordinates,
  nearbyQueryPoints
} from "../seed-demo-salons.js";

test("device geolocation returns validated real coordinates and accuracy", async () => {
  let receivedOptions;
  const geolocation = {
    getCurrentPosition(success, _failure, options) {
      receivedOptions = options;
      success({ coords: { latitude: 13.0827, longitude: 80.2707, accuracy: 18 } });
    }
  };
  assert.deepEqual(await readDeviceLocation(geolocation), {
    latitude: 13.0827, longitude: 80.2707, accuracy: 18
  });
  assert.deepEqual(receivedOptions, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
});

test("device geolocation exposes permission denial, timeout, and invalid positions", async () => {
  for (const code of [1, 3]) {
    await assert.rejects(readDeviceLocation({
      getCurrentPosition(_success, failure) { failure({ code }); }
    }), error => error.code === code);
  }
  await assert.rejects(readDeviceLocation({
    getCurrentPosition(success) {
      success({ coords: { latitude: 91, longitude: 80, accuracy: 10 } });
    }
  }), /invalid location coordinates/);
  await assert.rejects(readDeviceLocation(null), /unavailable/);
});

test("Geoapify reverse geocoding returns only provider-supplied address fields", async () => {
  let requested;
  const location = await reverseGeocode(
    { latitude: 13.0827, longitude: 80.2707 },
    "test-key",
    new AbortController().signal,
    async (url, options) => {
      requested = { url: new URL(url), options };
      return Response.json({ results: [{
        lat: 13.0827, lon: 80.2707, formatted: "Verified Road, Chennai, India",
        address_line1: "Verified Road", suburb: "Egmore", city: "Chennai",
        state: "Tamil Nadu", postcode: "600008", country: "India"
      }] });
    }
  );
  assert.equal(requested.url.searchParams.get("format"), "json");
  assert.equal(requested.url.origin, "https://api.geoapify.com");
  assert.equal(requested.url.pathname, "/v1/geocode/reverse");
  assert.equal(requested.url.searchParams.get("lat"), "13.0827");
  assert.equal(requested.url.searchParams.get("lon"), "80.2707");
  assert.equal(requested.url.searchParams.get("apiKey"), "test-key");
  assert.equal(requested.options.signal.aborted, false);
  assert.deepEqual(location, {
    address: "Verified Road", locality: "Egmore", city: "Chennai",
    district: null, state: "Tamil Nadu", pinCode: "600008", country: "India",
    formatted: "Verified Road, Chennai, India", latitude: 13.0827, longitude: 80.2707
  });
});

test("customer location prefill is user-scoped and preserves exact coordinates and verified address", () => {
  const previousStorage = globalThis.localStorage;
  const records = new Map();
  globalThis.localStorage = {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key),
  };
  try {
    const selected = {
      latitude: 13.082712345678,
      longitude: 80.270798765432,
      accuracy: 18,
      address: "Verified Road",
      formatted: "Verified Road, Egmore, Chennai, 600008",
      locality: "Egmore",
      city: "Chennai",
      pinCode: "600008",
      ignoredProviderField: "not stored",
    };
    saveCustomerLocation("customer-a", selected);
    assert.deepEqual(loadCustomerLocation("customer-a"), {
      latitude: selected.latitude,
      longitude: selected.longitude,
      accuracy: 18,
      address: selected.address,
      formatted: selected.formatted,
      locality: selected.locality,
      city: selected.city,
      pinCode: selected.pinCode,
    });
    assert.equal(loadCustomerLocation("customer-b"), null);
    assert.equal(records.size, 1);
    saveCustomerLocation("customer-a", { latitude: 91, longitude: 0 });
    assert.equal(loadCustomerLocation("customer-a").latitude, selected.latitude);
    clearCustomerLocation("customer-a");
    assert.equal(loadCustomerLocation("customer-a"), null);
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
  }
});

test("Geoapify forward geocoding resolves Indian search text to verified coordinates", async () => {
  let requested;
  const place = await forwardGeocode(
    "600008",
    "test-key",
    new AbortController().signal,
    async (url, options) => {
      requested = { url: new URL(url), options };
      return Response.json({ results: [{
        lat: 13.0827, lon: 80.2707, country_code: "in",
        formatted: "Egmore, Chennai, Tamil Nadu, India",
        suburb: "Egmore", city: "Chennai", state: "Tamil Nadu", postcode: "600008"
      }] });
    }
  );
  assert.equal(requested.url.pathname, "/v1/geocode/search");
  assert.equal(requested.url.searchParams.get("format"), "json");
  assert.equal(requested.url.searchParams.get("text"), "600008");
  assert.equal(requested.url.searchParams.get("filter"), "countrycode:in");
  assert.equal(requested.url.searchParams.get("apiKey"), "test-key");
  assert.equal(requested.options.signal.aborted, false);
  assert.deepEqual(place, {
    address: null, locality: "Egmore", city: "Chennai", district: null,
    state: "Tamil Nadu", pinCode: "600008", country: null,
    formatted: "Egmore, Chennai, Tamil Nadu, India",
    latitude: 13.0827, longitude: 80.2707
  });
  assert.equal((await forwardGeocode("Chennai", "", undefined)), null);
  await assert.rejects(forwardGeocode("  ", "key"), /Enter an area/);
  await assert.rejects(forwardGeocode("unknown", "key", undefined, async () =>
    Response.json({ results: [] })), /No mapped location/);
});

test("reverse geocoding is skipped without configuration and fails explicitly when unavailable", async () => {
  let calls = 0;
  assert.equal(await reverseGeocode({ latitude: 0, longitude: 0 }, "", undefined, async () => calls++), null);
  assert.equal(calls, 0);
  await assert.rejects(reverseGeocode({ latitude: 91, longitude: 0 }, "key"), /valid location/);
  await assert.rejects(reverseGeocode({ latitude: 0, longitude: 0 }, "key", undefined, async () =>
    new Response(null, { status: 503 })), /Address lookup is unavailable/);
  await assert.rejects(reverseGeocode({ latitude: 0, longitude: 0 }, "key", undefined, async () =>
    new Response(null, { status: 403 })), /check.*key restrictions/i);
  await assert.rejects(reverseGeocode({ latitude: 0, longitude: 0 }, "key", undefined, async () =>
    new Response(null, { status: 429 })), /quota|rate limit/i);
});

test("Geoapify routing returns road distance and travel-time estimates and caches requests", async () => {
  let calls = 0;
  const fetchImplementation = async (url, options) => {
    calls += 1;
    const request = new URL(url);
    assert.equal(request.pathname, "/v1/routing");
    assert.equal(request.searchParams.get("waypoints"), "13.0827,80.2707|13.09,80.28");
    assert.equal(request.searchParams.get("mode"), "drive");
    assert.equal(request.searchParams.get("apiKey"), "test-key");
    assert.equal(options.signal.aborted, false);
    return Response.json({ features: [{ properties: { distance: 5250, time: 611 } }] });
  };
  const origin = { latitude: 13.0827, longitude: 80.2707 };
  const destination = { latitude: 13.09, longitude: 80.28 };
  const signal = new AbortController().signal;
  assert.deepEqual(await getRouteEstimate(origin, destination, "test-key", signal, fetchImplementation), {
    distanceKm: 5.25, durationMinutes: 11
  });
  assert.deepEqual(await getRouteEstimate(origin, destination, "test-key", undefined, fetchImplementation), {
    distanceKm: 5.25, durationMinutes: 11
  });
  assert.equal(calls, 1);
  assert.equal(await getRouteEstimate(origin, destination, "", undefined, fetchImplementation), null);
  await assert.rejects(getRouteEstimate({ latitude: 91, longitude: 0 }, destination, "key"), /Valid origin/);
  await assert.rejects(getRouteEstimate(
    { latitude: 0, longitude: 0 }, { latitude: 1, longitude: 1 }, "key", undefined,
    async () => new Response(null, { status: 503 })
  ), /Road route lookup is unavailable/);
});

test("demo seeding uses provider-sourced locations and deterministic radius-bounded query points", async () => {
  const place = {
    lat: 13.0827, lon: 80.2707, country_code: "in", formatted: "Verified Road, Chennai, India",
    city: "Chennai", suburb: "Egmore", address_line1: "Verified Road", postcode: "600008"
  };
  const forward = await lookupAddress("Egmore, Chennai, India", "key", async (url) => {
    const request = new URL(url);
    assert.equal(request.searchParams.get("text"), "Egmore, Chennai, India");
    return Response.json({ results: [place] });
  });
  assert.equal(forward.latitude, place.lat);
  assert.equal(forward.longitude, place.lon);
  assert.equal(forward.formatted, place.formatted);
  const reverse = await lookupCoordinates(
    { latitude: 13.0827, longitude: 80.2707 },
    "key",
    async () => Response.json({ results: [place] })
  );
  assert.equal(reverse.city, "Chennai");
  assert.throws(() => assertUniqueGeocodedLocations([
    { location: forward }, { location: { ...forward } }
  ]), /duplicate coordinates/);

  const center = { latitude: 13.0827, longitude: 80.2707 };
  const points = nearbyQueryPoints(center, 20, 20);
  assert.deepEqual(points, nearbyQueryPoints(center, 20, 20));
  assert.equal(points.length, 20);
  assert.ok(points.every((point) => distanceKm(center, point) <= 20.01));
  assert.throws(() => nearbyQueryPoints(center, 51, 2), /no more than 50/);
  assert.throws(() => nearbyQueryPoints(center, 5, 0), /between 1 and 50/);
  await assert.rejects(lookupAddress("Unknown", "key", async () => Response.json({ results: [] })),
    /no verified location/);
  await assert.rejects(lookupAddress("Unknown", "key", async () => Response.json({
    results: [{ ...place, country_code: "us" }]
  })), /verified Indian address/);
});
