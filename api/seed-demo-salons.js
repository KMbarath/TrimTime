import crypto from "node:crypto";
import pg from "pg";
import { pathToFileURL } from "node:url";
import { assertDisposableTestDatabase } from "./config.js";

const CHENNAI_AREAS = [
  ["Mount Road / Anna Salai", "Chennai"],
  ["Thousand Lights", "Chennai"],
  ["Teynampet", "Chennai"],
  ["Nungambakkam", "Chennai"],
  ["T. Nagar", "Chennai"],
  ["Egmore", "Chennai"],
  ["Triplicane", "Chennai"],
  ["Mylapore", "Chennai"],
  ["Royapettah", "Chennai"],
  ["Kodambakkam", "Chennai"],
  ["Vadapalani", "Chennai"],
  ["Anna Nagar", "Chennai"],
  ["Velachery", "Chennai"],
  ["Adyar", "Chennai"],
  ["Guindy", "Chennai"],
  ["Porur", "Chennai"],
  ["Tambaram", "Chennai"],
  ["Villupuram", "Villupuram"],
  ["Cuddalore", "Cuddalore"],
  ["Vadalur", "Vadalur"]
];
const DEMO_SERVICES = [
  { name: "Demo Haircut", duration: 30, price: 250, category: "Hair" },
  { name: "Demo Beard Trim", duration: 20, price: 150, category: "Beard" },
  { name: "Demo Hair Wash", duration: 25, price: 180, category: "Hair" }
];
const GEOCODE_ORIGIN = "https://api.geoapify.com/v1/geocode/";
const uuid = (key) => {
  const bytes = crypto.createHash("sha256").update(`trimtime-demo:${key}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

function validCoordinates(latitude, longitude) {
  return Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
}

export function distanceKm(first, second) {
  const radians = (value) => value * Math.PI / 180;
  const dLat = radians(second.latitude - first.latitude);
  const dLon = radians(second.longitude - first.longitude);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(first.latitude)) * Math.cos(radians(second.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function providerPlace(result) {
  if (!result || !validCoordinates(Number(result.lat), Number(result.lon))
    || result.country_code !== "in" || !result.formatted) {
    throw new Error("Geoapify did not return a verified Indian address and valid coordinates.");
  }
  const city = result.city || result.town || result.village;
  if (!city) throw new Error("Geoapify result has no city or town; refusing to invent address data.");
  return {
    latitude: Number(result.lat),
    longitude: Number(result.lon),
    address: result.address_line1 || result.street || result.formatted,
    locality: result.suburb || result.neighbourhood || result.quarter || null,
    city,
    district: result.county || result.district || null,
    state: result.state || null,
    pinCode: result.postcode || null,
    country: result.country || "India",
    formatted: result.formatted
  };
}

export async function lookupAddress(query, apiKey, fetchImplementation = fetch) {
  const params = new URLSearchParams({
    text: query,
    filter: "countrycode:in",
    limit: "1",
    apiKey
  });
  const response = await fetchImplementation(`${GEOCODE_ORIGIN}search?${params}`, {
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`Geoapify lookup failed with HTTP ${response.status}.`);
  const result = (await response.json()).results?.[0];
  if (!result) throw new Error(`Geoapify returned no verified location for "${query}".`);
  return providerPlace(result);
}

export async function lookupCoordinates(point, apiKey, fetchImplementation = fetch) {
  const params = new URLSearchParams({
    lat: String(point.latitude),
    lon: String(point.longitude),
    apiKey
  });
  const response = await fetchImplementation(`${GEOCODE_ORIGIN}reverse?${params}`, {
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`Geoapify reverse lookup failed with HTTP ${response.status}.`);
  const result = (await response.json()).results?.[0];
  if (!result) throw new Error("Geoapify returned no address for a nearby demo location.");
  return providerPlace(result);
}

export function nearbyQueryPoints(center, radiusKm, count) {
  if (!validCoordinates(center.latitude, center.longitude)) throw new Error("Center coordinates are invalid.");
  if (!Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > 50) throw new Error("Radius must be above 0 and no more than 50 km.");
  if (!Number.isSafeInteger(count) || count < 1 || count > 50) throw new Error("Demo salon count must be between 1 and 50.");
  const angle = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: count }, (_unused, index) => {
    const distance = radiusKm * Math.sqrt((index + 0.5) / count);
    const bearing = angle * index;
    const latitude = center.latitude + distance * Math.cos(bearing) / 110.574;
    const longitudeScale = 111.32 * Math.max(Math.abs(Math.cos(center.latitude * Math.PI / 180)), 0.01);
    const longitude = center.longitude + distance * Math.sin(bearing) / longitudeScale;
    return { latitude, longitude };
  });
}

export function assertUniqueGeocodedLocations(items) {
  const coordinates = new Set();
  for (const { location } of items) {
    const key = `${location.latitude.toFixed(6)},${location.longitude.toFixed(6)}`;
    if (coordinates.has(key)) {
      throw new Error("Geoapify returned duplicate coordinates; refusing to create overlapping demo salons.");
    }
    coordinates.add(key);
  }
}

function parseOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const [key, inline] = argv[index].split("=", 2);
    if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${argv[index]}`);
    const normalized = key.slice(2);
    if (inline !== undefined) options[normalized] = inline;
    else if (["chennai", "nearby", "list", "reset-bookings", "remove"].includes(normalized)) options[normalized] = true;
    else {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${key} requires a value.`);
      options[normalized] = value;
      index += 1;
    }
  }
  return options;
}

function database() {
  if (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test") {
    throw new Error("Demo data commands require NODE_ENV=development or test.");
  }
  if (process.env.TRIMTIME_STORAGE !== "postgres") {
    throw new Error("Demo data commands require TRIMTIME_STORAGE=postgres.");
  }
  const databaseUrl = process.env.DATABASE_URL;
  assertDisposableTestDatabase(databaseUrl);
  return new pg.Pool({ connectionString: databaseUrl });
}

async function ensureSchema(client) {
  await client.query("SELECT demo_test_id FROM salons LIMIT 0");
  await client.query("SELECT demo_test_id FROM users LIMIT 0");
}

async function categoryId(client, name) {
  let result = await client.query("SELECT id FROM service_categories WHERE lower(name)=lower($1) ORDER BY id LIMIT 1", [name]);
  if (!result.rowCount) {
    result = await client.query("INSERT INTO service_categories(name) VALUES($1) RETURNING id", [name]);
  }
  return result.rows[0].id;
}

async function seedOne(pool, item) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["trimtime-demo-salon-seed"]);
    await ensureSchema(client);
    const salonId = uuid(`${item.testId}:salon`);
    const branchId = uuid(`${item.testId}:branch`);
    const barberId = uuid(`${item.testId}:barber`);
    const userId = uuid(`${item.testId}:barber-user`);
    const email = `demo-${crypto.createHash("sha256").update(item.testId).digest("hex").slice(0, 20)}@example.invalid`;
    const name = `Demo Salon — Testing Only · ${item.locality || item.city}`;
    const branchName = `Demo branch · ${item.locality || item.city}`;
    const location = item.location;

    await client.query(
      `INSERT INTO users(id,email,role,status,demo_test_id)
       VALUES($1,$2,'barber','active',$3)
       ON CONFLICT(demo_test_id) WHERE demo_test_id IS NOT NULL
       DO UPDATE SET email=EXCLUDED.email,role='barber',status='active'`,
      [userId, email, `${item.testId}:barber-user`]
    );
    await client.query(
      `INSERT INTO user_profiles(user_id,display_name,metadata)
       VALUES($1,$2,$3)
       ON CONFLICT(user_id) DO UPDATE SET display_name=EXCLUDED.display_name,metadata=EXCLUDED.metadata`,
      [userId, `Demo Barber · ${item.locality || item.city}`, { demoTestId: item.testId }]
    );
    await client.query(
      `INSERT INTO salons(id,name,address,timezone,status,latitude,longitude,locality,city,pin_code,demo_test_id)
       VALUES($1,$2,$3,'Asia/Kolkata','active',$4,$5,$6,$7,$8,$9)
       ON CONFLICT(demo_test_id) WHERE demo_test_id IS NOT NULL
       DO UPDATE SET name=EXCLUDED.name,address=EXCLUDED.address,latitude=EXCLUDED.latitude,
         longitude=EXCLUDED.longitude,locality=EXCLUDED.locality,city=EXCLUDED.city,
         pin_code=EXCLUDED.pin_code,status='active'`,
      [salonId, name, location.address, location.latitude, location.longitude,
        location.locality, location.city, location.pinCode, item.testId]
    );
    await client.query(
      `INSERT INTO salon_branches(id,salon_id,name,address,timezone,latitude,longitude,locality,city,pin_code)
       VALUES($1,$2,$3,$4,'Asia/Kolkata',$5,$6,$7,$8,$9)
       ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,address=EXCLUDED.address,
         latitude=EXCLUDED.latitude,longitude=EXCLUDED.longitude,locality=EXCLUDED.locality,
         city=EXCLUDED.city,pin_code=EXCLUDED.pin_code`,
      [branchId, salonId, branchName, location.address, location.latitude,
        location.longitude, location.locality, location.city, location.pinCode]
    );
    await client.query(
      `INSERT INTO salon_members(salon_id,user_id,role,branch_id)
       VALUES($1,$2,'barber',$3)
       ON CONFLICT(salon_id,user_id) DO UPDATE SET role='barber',branch_id=EXCLUDED.branch_id`,
      [salonId, userId, branchId]
    );
    await client.query(
      `INSERT INTO barbers(id,salon_id,branch_id,user_id,name,active)
       VALUES($1,$2,$3,$4,$5,true)
       ON CONFLICT(id) DO UPDATE SET branch_id=EXCLUDED.branch_id,user_id=EXCLUDED.user_id,
         name=EXCLUDED.name,active=true`,
      [barberId, salonId, branchId, userId, `Demo Barber · ${location.locality || location.city}`]
    );

    const serviceIds = [];
    for (const service of DEMO_SERVICES) {
      const serviceId = uuid(`${item.testId}:service:${service.name}`);
      const category = await categoryId(client, service.category);
      await client.query(
        `INSERT INTO services(id,salon_id,branch_id,category_id,name,duration_minutes,price_inr,active)
         VALUES($1,$2,$3,$4,$5,$6,$7,true)
         ON CONFLICT(id) DO UPDATE SET branch_id=EXCLUDED.branch_id,category_id=EXCLUDED.category_id,
           name=EXCLUDED.name,duration_minutes=EXCLUDED.duration_minutes,price_inr=EXCLUDED.price_inr,active=true`,
        [serviceId, salonId, branchId, category, service.name, service.duration, service.price]
      );
      await client.query("INSERT INTO barber_services(barber_id,service_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [barberId, serviceId]);
      serviceIds.push(serviceId);
    }

    for (let weekday = 0; weekday <= 6; weekday += 1) {
      const scheduleId = uuid(`${item.testId}:barber-schedule:${weekday}`);
      const hoursId = uuid(`${item.testId}:salon-hours:${weekday}`);
      await client.query(
        `INSERT INTO barber_schedules(id,barber_id,weekday,starts_at,ends_at)
         VALUES($1,$2,$3,'09:00','21:00')
         ON CONFLICT(id) DO UPDATE SET starts_at='09:00',ends_at='21:00'`,
        [scheduleId, barberId, weekday]
      );
      await client.query(
        `INSERT INTO salon_working_hours(id,salon_id,weekday,opens_at,closes_at,branch_id,source_json)
         VALUES($1,$2,$3,'09:00','21:00',$4,'{"source":"isolated-demo-seed"}')
         ON CONFLICT(id) DO UPDATE SET opens_at='09:00',closes_at='21:00',branch_id=EXCLUDED.branch_id`,
        [hoursId, salonId, weekday, branchId]
      );
    }
    await client.query("COMMIT");
    return { id: salonId, branchId, barberId, testId: item.testId, name, address: location.formatted };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function requireIds(options) {
  const ids = String(options.ids || "").split(",").map((id) => id.trim()).filter(Boolean);
  if (!ids.length || ids.some((id) => !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))) {
    throw new Error("Supply explicit demo salon UUIDs with --ids id[,id].");
  }
  return [...new Set(ids)];
}

async function modifyDemoBookings(pool, ids) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const matched = await client.query(
      "SELECT id FROM salons WHERE id=ANY($1::uuid[]) AND demo_test_id IS NOT NULL FOR UPDATE",
      [ids]
    );
    if (matched.rowCount !== ids.length) throw new Error("Every supplied ID must identify an existing demo salon.");
    await client.query("DELETE FROM visits WHERE salon_id=ANY($1::uuid[])", [ids]);
    await client.query("DELETE FROM appointments WHERE salon_id=ANY($1::uuid[])", [ids]);
    await client.query("COMMIT");
    return matched.rows.map((row) => row.id);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function removeDemoSalons(pool, ids) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const matched = await client.query(
      "SELECT id,demo_test_id FROM salons WHERE id=ANY($1::uuid[]) AND demo_test_id IS NOT NULL FOR UPDATE",
      [ids]
    );
    if (matched.rowCount !== ids.length) throw new Error("Every supplied ID must identify an existing demo salon.");
    const demoUserIds = matched.rows.map((row) => uuid(`${row.demo_test_id}:barber-user`));
    await client.query("DELETE FROM salons WHERE id=ANY($1::uuid[]) AND demo_test_id IS NOT NULL", [ids]);
    await client.query("DELETE FROM users WHERE id=ANY($1::uuid[]) AND demo_test_id IS NOT NULL", [demoUserIds]);
    await client.query("COMMIT");
    return ids;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function main(argv = process.argv.slice(2)) {
  const options = parseOptions(argv);
  const pool = database();
  try {
    const schemaClient = await pool.connect();
    try { await ensureSchema(schemaClient); }
    finally { schemaClient.release(); }
    if (options.list) {
      const result = await pool.query(
        `SELECT s.id,s.demo_test_id AS "testId",s.name,
                b.name AS "branchName",b.address,b.latitude,b.longitude,b.locality,b.city,b.pin_code AS "pinCode"
         FROM salons s LEFT JOIN salon_branches b ON b.salon_id=s.id
         WHERE s.demo_test_id IS NOT NULL ORDER BY s.demo_test_id`
      );
      console.log(JSON.stringify(result.rows, null, 2));
      return;
    }
    if (options["reset-bookings"]) {
      console.log(JSON.stringify({ resetSalonIds: await modifyDemoBookings(pool, requireIds(options)) }, null, 2));
      return;
    }
    if (options.remove) {
      console.log(JSON.stringify({ removedSalonIds: await removeDemoSalons(pool, requireIds(options)) }, null, 2));
      return;
    }
    if (Boolean(options.chennai) === Boolean(options.nearby)) {
      throw new Error("Choose exactly one seed mode: --chennai or --nearby.");
    }

    const apiKey = process.env.GEOAPIFY_API_KEY || process.env.VITE_GEOAPIFY_KEY;
    if (!apiKey) throw new Error("Set GEOAPIFY_API_KEY to geocode verified locations; no coordinates will be guessed.");
    let items;
    if (options.chennai) {
      items = [];
      for (const [index, [area, city]] of CHENNAI_AREAS.entries()) {
        if (index) await new Promise((resolve) => setTimeout(resolve, 1000));
        const query = `${area}, ${city}, Tamil Nadu, India`;
        const location = await lookupAddress(query, apiKey);
        if (city === "Chennai" && !/chennai/i.test(`${location.city} ${location.formatted}`)) {
          throw new Error(`Geoapify result did not verify the Chennai locality "${area}".`);
        }
        const areaTokens = area.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/)
          .filter((token) => token.length >= 4 && !["road", "street", "mount"].includes(token));
        const resolvedAddress = `${location.locality || ""} ${location.address} ${location.formatted}`.toLowerCase();
        if (areaTokens.length && !areaTokens.some((token) => resolvedAddress.includes(token))) {
          throw new Error(`Geoapify did not verify that its result is in "${area}".`);
        }
        items.push({
          testId: `chennai:${area.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
          locality: area,
          city,
          location
        });
      }
    } else {
      const center = { latitude: Number(options.latitude), longitude: Number(options.longitude) };
      const count = Number(options.count ?? 20);
      const radiusKm = Number(options["radius-km"] ?? 10);
      if (!validCoordinates(center.latitude, center.longitude)) throw new Error("Supply valid --latitude and --longitude.");
      const points = nearbyQueryPoints(center, radiusKm, count);
      items = [];
      for (let index = 0; index < points.length; index += 1) {
        if (index) await new Promise((resolve) => setTimeout(resolve, 1000));
        const location = await lookupCoordinates(points[index], apiKey);
        const actualDistance = distanceKm(center, location);
        if (actualDistance > radiusKm) {
          throw new Error(`Geocoded point ${index + 1} falls outside the requested radius; refusing to seed it.`);
        }
        const locality = location.locality || location.city;
        const testId = `nearby:${center.latitude.toFixed(5)}:${center.longitude.toFixed(5)}:${radiusKm}:${index + 1}`;
        items.push({ testId, locality, city: location.city, location });
      }
    }
    assertUniqueGeocodedLocations(items);
    const results = [];
    for (const item of items) {
      results.push(await seedOne(pool, item));
    }
    console.log(JSON.stringify({ geocoder: "Geoapify", seeded: results.length, salons: results }, null, 2));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Demo salon command failed: ${error.message}`);
    process.exitCode = 1;
  });
}
