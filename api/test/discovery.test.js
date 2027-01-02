import test from "node:test";
import assert from "node:assert/strict";
import {
  buildJsonDiscoveryLocations,
  distanceInKilometers,
  normalizeDiscoveryFilters,
  pageDiscoveryLocations,
  validateCoordinates
} from "../discovery.js";

test("coordinates and discovery filters reject invalid or incomplete inputs", () => {
  assert.deepEqual(validateCoordinates("12.9", "77.6"), { latitude: 12.9, longitude: 77.6 });
  assert.equal(validateCoordinates(null, ""), null);
  assert.throws(() => validateCoordinates("12.9", null), /provided together/);
  assert.throws(() => validateCoordinates("91", "77.6"), /latitude is invalid/);
  assert.throws(() => normalizeDiscoveryFilters({ radiusKm: "10" }), /required for radiusKm/);
  for (const radiusKm of ["1", "3", "5", "10", "20", "50"]) {
    assert.equal(normalizeDiscoveryFilters({ latitude: "13", longitude: "80", radiusKm }).radiusKm, Number(radiusKm));
  }
  assert.throws(() => normalizeDiscoveryFilters({ latitude: "13", longitude: "80", radiusKm: "50.1" }), /radiusKm is invalid/);
  assert.throws(() => normalizeDiscoveryFilters({ bounds: "1,2,3" }), /west,south,east,north/);
  assert.throws(() => normalizeDiscoveryFilters({ minPrice: "500", maxPrice: "200" }), /cannot exceed/);
});

test("radius discovery returns actual straight-line distances in nearest-first order", () => {
  const locations = [
    { id: "far", latitude: 0, longitude: 0.3, services: [] },
    { id: "near", latitude: 0, longitude: 0.1, services: [] },
    { id: "outside", latitude: 0, longitude: 0.6, services: [] }
  ];
  const filters = normalizeDiscoveryFilters({
    latitude: "0", longitude: "0", radiusKm: "50", sort: "nearest"
  });
  const result = pageDiscoveryLocations(locations, filters);

  assert.deepEqual(result.items.map((item) => item.id), ["near", "far"]);
  assert.ok(Math.abs(result.items[0].distanceKm - 11.1195) < 0.01);
  assert.ok(Math.abs(result.items[1].distanceKm - 33.3585) < 0.01);
  assert.deepEqual(pageDiscoveryLocations(locations, normalizeDiscoveryFilters({
    latitude: "0", longitude: "0", radiusKm: "1"
  })).items, []);
});

test("discovery filters combine text, service, price, rating, availability and viewport", () => {
  const locations = [
    {
      id: "branch-near", name: "Blue Studio", locality: "Koramangala", city: "Bengaluru",
      pinCode: "560034", latitude: 12.935, longitude: 77.625, rating: 4.8, isOpen: true,
      availableBarberCount: 2, waitMinutes: 10, minimumPrice: 300,
      services: [{ name: "Haircut", categoryName: "Hair", price: 300 }]
    },
    {
      id: "branch-far", name: "Blue Studio", locality: "Whitefield", city: "Bengaluru",
      pinCode: "560066", latitude: 12.969, longitude: 77.75, rating: 4.9, isOpen: true,
      availableBarberCount: 1, waitMinutes: 20, minimumPrice: 450,
      services: [{ name: "Haircut", categoryName: "Hair", price: 450 }]
    },
    {
      id: "branch-no-rating", name: "Other Studio", locality: "Koramangala", city: "Bengaluru",
      pinCode: "560034", latitude: 12.936, longitude: 77.626, rating: null, isOpen: true,
      availableBarberCount: 1, waitMinutes: null, minimumPrice: null, services: []
    }
  ];
  const filters = normalizeDiscoveryFilters({
    q: "haircut", location: "koramangala", minPrice: "200", maxPrice: "400",
    minRating: "4", available: "true", maxWait: "15", latitude: "12.93",
    longitude: "77.62", radiusKm: "5", bounds: "77.60,12.90,77.66,12.98",
    sort: "nearest", limit: "1"
  });
  const result = pageDiscoveryLocations(locations, filters);
  assert.equal(result.total, 1);
  assert.equal(result.items[0].id, "branch-near");
  assert.equal(result.items[0].distanceKm < 2, true);
  assert.equal(result.hasMore, false);
  assert.deepEqual(result.facets.services, [
    { name: "Haircut", categoryName: "Hair", maximumPrice: 450 }
  ]);
});

test("discovery query matches salon name, locality, city, PIN code and service", () => {
  const locations = [{
    id: "anna-nagar",
    name: "Studio 18",
    locality: "Anna Nagar",
    city: "Chennai",
    pinCode: "600040",
    services: [{ name: "Beard trim", categoryName: "Beard" }]
  }];

  for (const q of ["Studio 18", "Anna Nagar", "Chennai", "600040", "Beard trim"]) {
    assert.equal(pageDiscoveryLocations(locations, normalizeDiscoveryFilters({ q })).items[0]?.id,
      "anna-nagar", `expected query "${q}" to match`);
  }
});

test("appointment-availability filter includes only locations with a real same-day slot", () => {
  const locations = [
    { id: "available", name: "Available", appointmentAvailable: true, services: [] },
    { id: "unavailable", name: "Unavailable", appointmentAvailable: false, services: [] },
    { id: "not-calculated", name: "Not calculated", services: [] }
  ];
  const filters = normalizeDiscoveryFilters({ appointmentAvailable: "true" });

  assert.equal(filters.appointmentAvailable, true);
  assert.deepEqual(pageDiscoveryLocations(locations, filters).items.map((item) => item.id), ["available"]);
  assert.deepEqual(
    pageDiscoveryLocations(locations, normalizeDiscoveryFilters({ appointmentAvailable: "false" }))
      .items.map((item) => item.id),
    ["unavailable"],
  );
  assert.deepEqual(
    pageDiscoveryLocations(locations, normalizeDiscoveryFilters({}))
      .items.map((item) => item.id).sort(),
    ["available", "not-calculated", "unavailable"],
  );
  assert.throws(() => normalizeDiscoveryFilters({ appointmentAvailable: "yes" }), /must be true or false/);
});

test("discovery sorting keeps missing values after known prices", () => {
  const locations = [
    { id: "unknown", name: "Unknown", minimumPrice: null, services: [] },
    { id: "priced", name: "Priced", minimumPrice: 250, services: [] }
  ];
  const result = pageDiscoveryLocations(locations, normalizeDiscoveryFilters({ sort: "price" }));
  assert.deepEqual(result.items.map((item) => item.id), ["priced", "unknown"]);
});

test("JSON discovery uses branch coordinates, published hours and live barber schedules", () => {
  const at = new Date("2026-03-30T06:30:00.000Z");
  const data = {
    salons: [{
      id: "salon",
      name: "TrimTime",
      description: "Quality cuts and grooming.",
      status: "active",
      timezone: "Asia/Kolkata",
      imageUrl: "https://images.pexels.com/salon.jpg",
    }],
    branches: [{
      id: "branch", salonId: "salon", name: "Koramangala", latitude: 12.935,
      longitude: 77.625, city: "Bengaluru", pinCode: "560034",
    }],
    services: [{ id: "cut", salonId: "salon", name: "Haircut", categoryId: "hair", price: 300, duration: 30 }],
    serviceCategories: [{ id: "hair", name: "Hair" }],
    salonWorkingHours: [
      { salonId: "salon", weekday: 1, opensAt: "09:00", closesAt: "18:00" },
      { salonId: "salon", branchId: "branch", weekday: 1, opensAt: "13:00", closesAt: "18:00" }
    ],
    barbers: [{
      id: "barber", salonId: "salon", branchId: "branch", active: true,
      schedules: [{ weekday: 1, startsAt: "09:00", endsAt: "18:00" }]
    }],
    visits: [{ id: "visit", salonId: "salon", branchId: "branch", status: "waiting", serviceId: "cut" }]
  };
  const [location] = buildJsonDiscoveryLocations(data, at);
  assert.equal(location.id, "branch");
  assert.equal(location.description, "Quality cuts and grooming.");
  assert.equal(location.isOpen, false);
  assert.equal(location.availableBarberCount, 1);
  assert.equal(location.waitMinutes, 30);
  assert.equal(location.waitEstimateUpdatedAt, null);
  assert.equal(location.services[0].categoryName, "Hair");
  assert.equal(location.imageUrl, "https://images.pexels.com/salon.jpg");
  assert.ok(distanceInKilometers({ latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 }) > 100);
  data.salonWorkingHours = [data.salonWorkingHours[0]];
  assert.equal(buildJsonDiscoveryLocations(data, at)[0].isOpen, true);
});

test("JSON discovery returns the latest queue update time for each branch", () => {
  const data = {
    salons: [{ id: "salon", name: "TrimTime", status: "active" }],
    branches: [
      { id: "branch-one", salonId: "salon" },
      { id: "branch-two", salonId: "salon" }
    ],
    visits: [
      { salonId: "salon", branchId: "branch-one", status: "waiting", updatedAt: "2026-12-24T10:00:00.000Z" },
      { salonId: "salon", branchId: "branch-one", status: "completed", updatedAt: "2026-12-24T10:05:00.000Z" },
      { salonId: "salon", branchId: "branch-two", status: "waiting", updatedAt: "2026-12-24T10:10:00.000Z" }
    ]
  };
  const locations = buildJsonDiscoveryLocations(data);

  assert.equal(locations.find((location) => location.branchId === "branch-one").waitEstimateUpdatedAt,
    "2026-12-24T10:05:00.000Z");
  assert.equal(locations.find((location) => location.branchId === "branch-two").waitEstimateUpdatedAt,
    "2026-12-24T10:10:00.000Z");
});
