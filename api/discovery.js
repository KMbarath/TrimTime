import { visitDuration } from "./scheduling.js";

const EARTH_RADIUS_KM = 6371.0088;

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

function optionalNumber(value, name, { min = -Infinity, max = Infinity } = {}) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) invalid(`${name} is invalid`);
  return number;
}

export function validateCoordinates(latitude, longitude) {
  const hasLatitude = latitude !== undefined && latitude !== null && latitude !== "";
  const hasLongitude = longitude !== undefined && longitude !== null && longitude !== "";
  if (!hasLatitude && !hasLongitude) return null;
  if (hasLatitude !== hasLongitude) invalid("latitude and longitude must be provided together");
  return {
    latitude: optionalNumber(latitude, "latitude", { min: -90, max: 90 }),
    longitude: optionalNumber(longitude, "longitude", { min: -180, max: 180 })
  };
}

function optionalBoolean(value, name) {
  if (value === undefined || value === null || value === "") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  invalid(`${name} must be true or false`);
}

export function normalizeDiscoveryFilters(query = {}) {
  const coordinates = validateCoordinates(query.latitude, query.longitude);
  const minimumPrice = optionalNumber(query.minPrice, "minPrice", { min: 0 });
  const maximumPrice = optionalNumber(query.maxPrice, "maxPrice", { min: 0 });
  if (minimumPrice !== null && maximumPrice !== null && minimumPrice > maximumPrice) {
    invalid("minPrice cannot exceed maxPrice");
  }
  const minimumRating = optionalNumber(query.minRating, "minRating", { min: 1, max: 5 });
  const radiusKm = optionalNumber(query.radiusKm, "radiusKm", { min: 0, max: 50 });
  if (radiusKm !== null && !coordinates) invalid("latitude and longitude are required for radiusKm");

  let bounds = null;
  if (query.bounds) {
    const values = String(query.bounds).split(",").map((value) => Number(value));
    if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) {
      invalid("bounds must be west,south,east,north");
    }
    const [west, south, east, north] = values;
    if (west < -180 || west > 180 || east < -180 || east > 180
      || south < -90 || south > 90 || north < -90 || north > 90 || south > north) {
      invalid("bounds are outside the valid coordinate range");
    }
    bounds = { west, south, east, north };
  }

  const sort = query.sort || (coordinates ? "nearest" : "name");
  if (!["nearest", "rating", "price", "wait", "name"].includes(sort)) {
    invalid("sort must be nearest, rating, price, wait, or name");
  }
  const limit = optionalNumber(query.limit, "limit", { min: 1, max: 100 }) ?? 40;
  const offset = optionalNumber(query.offset, "offset", { min: 0, max: 100000 }) ?? 0;

  return {
    query: String(query.q || "").trim().slice(0, 120).toLowerCase(),
    location: String(query.location || "").trim().slice(0, 120).toLowerCase(),
    service: String(query.service || "").trim().slice(0, 100).toLowerCase(),
    category: String(query.category || "").trim().slice(0, 100).toLowerCase(),
    minimumPrice,
    maximumPrice,
    minimumRating,
    openNow: optionalBoolean(query.openNow, "openNow"),
    available: optionalBoolean(query.available, "available"),
    appointmentAvailable: optionalBoolean(query.appointmentAvailable, "appointmentAvailable"),
    maximumWait: optionalNumber(query.maxWait, "maxWait", { min: 0, max: 1440 }),
    coordinates,
    radiusKm,
    bounds,
    sort,
    limit,
    offset
  };
}

export function distanceInKilometers(first, second) {
  if (!first || !second) return null;
  const lat1 = Number(first.latitude);
  const lon1 = Number(first.longitude);
  const lat2 = Number(second.latitude);
  const lon2 = Number(second.longitude);
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
  const radians = (degrees) => degrees * Math.PI / 180;
  const deltaLatitude = radians(lat2 - lat1);
  const deltaLongitude = radians(lon2 - lon1);
  const haversine = Math.sin(deltaLatitude / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(deltaLongitude / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function text(value) {
  return String(value || "").toLowerCase();
}

function hasMatchingService(location, filters) {
  const services = Array.isArray(location.services) ? location.services : [];
  if (filters.service && !services.some((service) =>
    text(service.name).includes(filters.service) || text(service.categoryName).includes(filters.service))) return false;
  if (filters.category && !services.some((service) => text(service.categoryName).includes(filters.category))) return false;
  if (filters.minimumPrice !== null || filters.maximumPrice !== null) {
    const matchingPrice = services.some((service) => {
      const price = Number(service.price);
      return Number.isFinite(price)
        && (filters.minimumPrice === null || price >= filters.minimumPrice)
        && (filters.maximumPrice === null || price <= filters.maximumPrice);
    });
    if (!matchingPrice) return false;
  }
  return true;
}

function compareNullable(left, right, direction = 1) {
  if (left === null || left === undefined || left === "") return right === null || right === undefined || right === "" ? 0 : 1;
  if (right === null || right === undefined || right === "") return -1;
  const first = Number(left);
  const second = Number(right);
  const firstValid = Number.isFinite(first);
  const secondValid = Number.isFinite(second);
  if (!firstValid && !secondValid) return 0;
  if (!firstValid) return 1;
  if (!secondValid) return -1;
  return (first - second) * direction;
}

export function pageDiscoveryLocations(locations, filters) {
  const matches = [];
  const serviceFacets = new Map();
  for (const location of locations) {
    for (const service of location.services || []) {
      if (service.name) {
        const key = `${text(service.categoryName)}\u0000${text(service.name)}`;
        const facet = serviceFacets.get(key) || { name: service.name, categoryName: service.categoryName || null };
        const rawPrice = service.price ?? service.priceInr;
        const price = Number(rawPrice);
        if (rawPrice !== "" && Number.isFinite(price) && price >= 0) {
          facet.maximumPrice = Math.max(facet.maximumPrice ?? price, price);
        }
        serviceFacets.set(key, facet);
      }
    }
    const storedDistance = Number(location.distanceKm);
    const hasStoredDistance = location.distanceKm !== null && location.distanceKm !== undefined
      && location.distanceKm !== "";
    const distanceKm = filters.coordinates && hasStoredDistance && Number.isFinite(storedDistance) && storedDistance >= 0
      ? storedDistance
      : distanceInKilometers(filters.coordinates, location);
    if (filters.query) {
      const searchable = [
        location.name,
        location.branchName,
        location.address,
        location.locality,
        location.city,
        location.pinCode,
        ...(location.services || []).flatMap((service) => [service.name, service.categoryName])
      ].map(text).join(" ");
      if (!searchable.includes(filters.query)) continue;
    }
    if (filters.location) {
      const locationText = [location.address, location.locality, location.city, location.pinCode].map(text).join(" ");
      if (!locationText.includes(filters.location)) continue;
    }
    if (!hasMatchingService(location, filters)) continue;
    if (filters.minimumRating !== null
      && (location.rating === null || location.rating === undefined || Number(location.rating) < filters.minimumRating)) continue;
    if (filters.openNow === true && location.isOpen !== true) continue;
    if (filters.openNow === false && location.isOpen !== false) continue;
    if (filters.available === true && Number(location.availableBarberCount || 0) < 1) continue;
    if (filters.available === false && Number(location.availableBarberCount || 0) > 0) continue;
    if (filters.appointmentAvailable !== null
      && location.appointmentAvailable !== filters.appointmentAvailable) continue;
    if (filters.maximumWait !== null
      && (location.waitMinutes === null || location.waitMinutes === undefined || Number(location.waitMinutes) > filters.maximumWait)) continue;
    if (filters.radiusKm !== null && (distanceKm === null || distanceKm > filters.radiusKm)) continue;
    if (filters.bounds) {
      const latitude = Number(location.latitude);
      const longitude = Number(location.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
      const { west, south, east, north } = filters.bounds;
      const insideLongitude = west <= east
        ? longitude >= west && longitude <= east
        : longitude >= west || longitude <= east;
      if (!insideLongitude || latitude < south || latitude > north) continue;
    }
    matches.push({ ...location, distanceKm });
  }

  matches.sort((left, right) => {
    if (filters.sort === "nearest") return compareNullable(left.distanceKm, right.distanceKm);
    if (filters.sort === "rating") return compareNullable(left.rating, right.rating, -1);
    if (filters.sort === "price") return compareNullable(left.minimumPrice, right.minimumPrice);
    if (filters.sort === "wait") return compareNullable(left.waitMinutes, right.waitMinutes);
    return text(left.name || left.branchName).localeCompare(text(right.name || right.branchName));
  });

  return {
    items: matches.slice(filters.offset, filters.offset + filters.limit),
    total: matches.length,
    limit: filters.limit,
    offset: filters.offset,
    hasMore: filters.offset + filters.limit < matches.length,
    facets: { services: [...serviceFacets.values()] }
  };
}

function localClock(date, timeZone) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || "Asia/Kolkata",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(date).filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]));
    const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return {
      weekday: weekdays.indexOf(parts.weekday),
      time: `${parts.hour}:${parts.minute}:00`
    };
  } catch {
    return null;
  }
}

function withinHours(period, clock) {
  const start = String(period.startsAt || period.opensAt || period.starts_at || period.opens_at || "");
  const end = String(period.endsAt || period.closesAt || period.ends_at || period.closes_at || "");
  return start && end && start <= clock.time && end > clock.time;
}

function salonIsOpen(data, salon, branch, at) {
  const clock = localClock(at, branch?.timezone || salon.timezone);
  if (!clock || clock.weekday < 0) return null;
  const hours = data.salonWorkingHours || data.workingHours || [];
  const salonHours = hours.filter((period) =>
    (period.salonId || period.salon_id) === salon.id);
  const branchHoursConfigured = Boolean(branch && salonHours.some((period) =>
    (period.branchId || period.branch_id) === branch.id));
  const applicableHours = branchHoursConfigured
    ? salonHours.filter((period) => (period.branchId || period.branch_id) === branch.id)
    : salonHours.filter((period) => !(period.branchId || period.branch_id));
  const candidates = applicableHours.filter((period) => Number(period.weekday) === clock.weekday);
  if (!candidates.length) return null;
  return candidates.some((period) => withinHours(period, clock));
}

function barberIsAvailable(data, barber, branch, at) {
  if (barber.active === false) return false;
  const barberId = barber.id;
  const schedules = [
    ...(barber.schedules || []),
    ...(data.barberSchedules || data.schedules || []).filter((item) => item.barberId === barberId)
  ];
  const clock = localClock(at, branch?.timezone || barber.timezone);
  if (!clock || !schedules.some((schedule) =>
    Number(schedule.weekday) === clock.weekday && withinHours(schedule, clock))) return false;

  const periods = [
    ...(barber.breaks || []),
    ...(barber.leaves || []),
    ...(barber.unavailability || []),
    ...(data.barberBreaks || []).filter((period) => period.barberId === barberId),
    ...(data.barberLeaves || []).filter((period) => period.barberId === barberId)
  ];
  const timestamp = at.getTime();
  if (periods.some((period) =>
    timestamp >= new Date(period.start || period.startsAt || period.starts_at).getTime()
    && timestamp < new Date(period.end || period.endsAt || period.ends_at).getTime())) return false;

  return !(data.visits || []).some((visit) =>
    (visit.assignedBarberId || visit.assigned_barber_id) === barberId
    && ["assigned", "serving", "paused"].includes(visit.status));
}

function estimatedWait(data, salonId, branchId, at) {
  const queue = (data.visits || []).filter((visit) =>
    (visit.salonId || visit.salon_id) === salonId
    && (visit.branchId || visit.branch_id || null) === (branchId || null)
    && ["checked_in", "waiting", "assigned", "serving", "paused"].includes(visit.status));
  if (!queue.length) return 0;
  const minutes = queue.reduce((total, visit) => {
    const duration = visitDuration(data, visit);
    if (!["serving", "paused"].includes(visit.status)) return total + duration;
    const startedAt = visit.startedAt || visit.started_at;
    if (!startedAt) return total + duration;
    return total + Math.max(0, duration - (at.getTime() - new Date(startedAt).getTime()) / 60000);
  }, 0);
  const activeBarbers = (data.barbers || []).filter((barber) =>
    barber.salonId === salonId && barber.active !== false
    && (!branchId || !barber.branchId || barber.branchId === branchId)).length;
  return activeBarbers ? Math.ceil(minutes / activeBarbers) : null;
}

function latestVisitUpdate(data, salonId, branchId) {
  let latest = null;
  for (const visit of data.visits || []) {
    if ((visit.salonId || visit.salon_id) !== salonId
      || (visit.branchId || visit.branch_id || null) !== (branchId || null)) continue;
    const updatedAt = visit.updatedAt || visit.updated_at || visit.createdAt || visit.created_at;
    const timestamp = updatedAt ? new Date(updatedAt) : null;
    if (timestamp && Number.isFinite(timestamp.getTime())
      && (!latest || timestamp > latest)) latest = timestamp;
  }
  return latest?.toISOString() || null;
}

export function buildJsonDiscoveryLocations(data, at = new Date()) {
  const categories = data.serviceCategories || data.categories || [];
  const locations = [];
  for (const salon of data.salons || []) {
    if (salon.status && salon.status !== "active") continue;
    const salonBranches = (data.branches || data.salonBranches || [])
      .filter((branch) => branch.salonId === salon.id);
    const candidates = salonBranches.length ? salonBranches : [null];
    for (const branch of candidates) {
      const branchId = branch?.id || null;
      const services = (data.services || [])
        .filter((service) => service.salonId === salon.id && service.active !== false
          && (!service.branchId || service.branchId === branchId))
        .map((service) => ({
          id: service.id,
          name: service.name,
          price: Number(service.price ?? service.priceInr ?? service.price_inr),
          duration: Number(service.duration ?? service.durationMinutes ?? service.duration_minutes),
          categoryName: categories.find((category) =>
            category.id === (service.categoryId || service.category_id))?.name || null
        }));
      const branchReviews = (data.reviews || []).filter((review) =>
        review.verified === true && review.salonId === salon.id
        && (!branchId || !review.branchId || review.branchId === branchId));
      const rating = branchReviews.length
        ? branchReviews.reduce((sum, review) => sum + Number(review.rating), 0) / branchReviews.length
        : null;
      const barbers = (data.barbers || []).filter((barber) =>
        barber.salonId === salon.id && barber.active !== false
        && (!branchId || !barber.branchId || barber.branchId === branchId));
      const waitMinutes = estimatedWait(data, salon.id, branchId, at);
      locations.push({
        photoIds:(data.salonPhotos||[]).filter(x=>x.salonId===salon.id&&(!x.branchId||x.branchId===branchId)).sort((a,b)=>Number(!!b.branchId)-Number(!!a.branchId)).map(x=>x.id),
        id: branchId || salon.id,
        salonId: salon.id,
        branchId,
        name: salon.name,
        description: salon.description || "",
        branchName: branch?.name || salon.name,
        address: branch?.address || salon.address || "",
        locality: branch?.locality || salon.locality || "",
        city: branch?.city || salon.city || "",
        pinCode: branch?.pinCode || salon.pinCode || "",
        timezone: branch?.timezone || salon.timezone || "Asia/Kolkata",
        latitude: branch?.latitude ?? salon.latitude ?? null,
        longitude: branch?.longitude ?? salon.longitude ?? null,
        imageUrl: branch?.imageUrl ?? branch?.image_url
          ?? salon.imageUrl ?? salon.image_url ?? null,
        services,
        minimumPrice: services.length ? Math.min(...services.map((service) => service.price)) : null,
        maximumPrice: services.length ? Math.max(...services.map((service) => service.price)) : null,
        rating,
        verifiedReviewCount: branchReviews.length,
        isOpen: salonIsOpen(data, salon, branch, at),
        availableBarberCount: barbers.filter((barber) => barberIsAvailable(data, barber, branch, at)).length,
        waitMinutes,
        waitEstimateUpdatedAt: latestVisitUpdate(data, salon.id, branchId)
      });
    }
  }
  return locations;
}
