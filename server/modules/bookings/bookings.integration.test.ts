import { randomInt, randomUUID } from "node:crypto";
import pg from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../config.js";
import { createPool } from "../../db/pool.js";
import { createApp } from "../../app.js";
import { createOtpDelivery } from "../auth/delivery.js";
import { AuthService } from "../auth/service.js";
import { createAccessToken } from "../auth/tokens.js";

const { Pool } = pg;
const appUrl = process.env.TRIMTIME_TEST_DATABASE_URL;
const migrationUrl = process.env.TRIMTIME_TEST_MIGRATION_DATABASE_URL;

function assertIsolatedTestUrl(value: string) {
  const parsed = new URL(value);
  const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if (!isLoopback || parsed.port === "5432" || !parsed.pathname.endsWith("_test")) {
    throw new Error("Booking integration tests require a loopback database on a non-default port with a *_test database name");
  }
}

if (Boolean(appUrl) !== Boolean(migrationUrl)) {
  throw new Error("Set both TRIMTIME_TEST_DATABASE_URL and TRIMTIME_TEST_MIGRATION_DATABASE_URL to run booking integration tests");
}
if (appUrl && migrationUrl) {
  assertIsolatedTestUrl(appUrl);
  assertIsolatedTestUrl(migrationUrl);
}

const bookingDescribe = appUrl && migrationUrl ? describe : describe.skip;

bookingDescribe("customer booking integration", () => {
  let adminPool: InstanceType<typeof Pool>;
  let apiPool: ReturnType<typeof createPool>;
  let app: ReturnType<typeof createApp>;
  const cleanups: Array<() => Promise<void>> = [];
  let userSequence = 0;
  const testPhoneBase = randomInt(1_000_000, 9_999_900);

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: migrationUrl });
    const migrations = await adminPool.query<{ version: string }>(
      "SELECT version FROM trimtime_meta.schema_migrations ORDER BY version",
    );
    expect(migrations.rows.map(({ version }) => version)).toEqual([
      "001_foundation.sql",
      "002_rescheduled_booking_status.sql",
      "003_booking_availability.sql",
      "004_owner_salon_images.sql",
      "005_booking_availability_permissions.sql",
    ]);

    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: appUrl!,
      ACCESS_TOKEN_SECRET: "booking-integration-access-secret-over-32-characters",
      OTP_HASH_SECRET: "booking-integration-otp-secret-over-32-characters",
      OTP_PROVIDER: "console",
    });
    apiPool = createPool(config);
    app = createApp({
      config,
      pool: apiPool,
      authService: new AuthService(apiPool, config, createOtpDelivery(config)),
    });
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  afterAll(async () => {
    await apiPool?.end();
    await adminPool?.end();
  });

  async function createScenario(options: {
    date?: string;
    timezone?: string;
    opensAt?: string;
    closesAt?: string;
    chairCount?: number;
    closedDate?: string;
    slotIntervalMinutes?: number;
  } = {}) {
    const salonId = randomUUID();
    const branchId = randomUUID();
    const serviceId = randomUUID();
    const secondServiceId = randomUUID();
    const ownerId = randomUUID();
    const otherOwnerId = randomUUID();
    const customerId = randomUUID();
    const secondCustomerId = randomUUID();
    const barberId = randomUUID();
    const secondBarberId = randomUUID();
    const unqualifiedBarberId = randomUUID();
    const employeeIds = [randomUUID(), randomUUID(), randomUUID()];
    const chairIds = Array.from({ length: options.chairCount ?? 2 }, () => randomUUID());
    const userIds = [ownerId, otherOwnerId, customerId, secondCustomerId, barberId, secondBarberId, unqualifiedBarberId];
    const date = options.date ?? "2027-01-20";
    const timezone = options.timezone ?? "Asia/Kolkata";
    const opensAt = options.opensAt ?? "09:00";
    const closesAt = options.closesAt ?? "18:00";

    cleanups.push(async () => {
      const client = await adminPool.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM notifications WHERE user_id = ANY($1::uuid[])", [userIds]);
        await client.query("DELETE FROM bookings WHERE salon_id = $1", [salonId]);
        await client.query("DELETE FROM employee_profiles WHERE salon_id = $1", [salonId]);
        await client.query("DELETE FROM services WHERE salon_id = $1", [salonId]);
        await client.query("DELETE FROM chairs WHERE branch_id = $1", [branchId]);
        await client.query("DELETE FROM salon_branches WHERE id = $1", [branchId]);
        await client.query("DELETE FROM salons WHERE id = $1", [salonId]);
        await client.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    });

    for (const [index, id] of userIds.entries()) {
      const role = index < 2 ? "owner" : index < 4 ? "customer" : "barber";
      userSequence += 1;
      await adminPool.query(
        `INSERT INTO users (id, phone_e164, display_name, primary_role, phone_verified_at)
         VALUES ($1, $2, $3, $4, now())`,
        [id, `+1555${String(testPhoneBase + userSequence).padStart(7, "0")}`, `Test user ${userSequence}`, role],
      );
    }

    await adminPool.query(
      `INSERT INTO salons (id, owner_user_id, name, slug, verification_status, is_active)
       VALUES ($1, $2, 'Integration Salon', $3, 'verified', true)`,
      [salonId, ownerId, `integration-${salonId}`],
    );
    await adminPool.query(
      `INSERT INTO salon_branches (
         id, salon_id, name, address_line_1, locality, city, region, postal_code,
         timezone, appointment_slot_interval_minutes
       )
       VALUES ($1, $2, 'Main branch', '1 Test Street', 'Test locality', 'Test city', 'Test region', '00000', $3, $4)`,
      [branchId, salonId, timezone, options.slotIntervalMinutes ?? 15],
    );
    for (let day = 0; day < 7; day += 1) {
      await adminPool.query(
        `INSERT INTO salon_business_hours (branch_id, day_of_week, opens_at, closes_at)
         VALUES ($1, $2, $3::time, $4::time)`,
        [branchId, day, opensAt, closesAt],
      );
    }
    if (options.closedDate) {
      await adminPool.query(
        "INSERT INTO salon_holidays (branch_id, holiday_date, reason) VALUES ($1, $2, 'Test closure')",
        [branchId, options.closedDate],
      );
    }

    await adminPool.query(
      `INSERT INTO services (id, salon_id, branch_id, name, category, description, price, currency, duration_minutes, buffer_minutes)
       VALUES ($1, $2, $3, 'Classic Cut', 'Hair', 'Cut and style', 299, 'INR', 30, 15),
              ($4, $2, $3, 'Beard Trim', 'Beard', 'Shape and finish', 199, 'INR', 20, 5)`,
      [serviceId, salonId, branchId, secondServiceId],
    );

    const barbers = [
      { userId: barberId, employeeId: employeeIds[0]!, name: "Barber One", serviceIds: [serviceId, secondServiceId] },
      { userId: secondBarberId, employeeId: employeeIds[1]!, name: "Barber Two", serviceIds: [serviceId, secondServiceId] },
      { userId: unqualifiedBarberId, employeeId: employeeIds[2]!, name: "Unqualified Barber", serviceIds: [] },
    ];
    for (const barber of barbers) {
      await adminPool.query(
        `INSERT INTO employee_profiles (id, user_id, salon_id, branch_id, owner_user_id, job_title, is_active, activated_at)
         VALUES ($1, $2, $3, $4, $5, 'Barber', true, now())`,
        [barber.employeeId, barber.userId, salonId, branchId, ownerId],
      );
      for (let day = 0; day < 7; day += 1) {
        await adminPool.query(
          `INSERT INTO barber_schedules (employee_id, day_of_week, starts_at, ends_at, is_available)
           VALUES ($1, $2, $3::time, $4::time, true)`,
          [barber.employeeId, day, opensAt, closesAt],
        );
      }
      for (const selectedServiceId of barber.serviceIds) {
        await adminPool.query(
          "INSERT INTO barber_services (employee_id, service_id) VALUES ($1, $2)",
          [barber.employeeId, selectedServiceId],
        );
      }
    }
    for (const [index, chairId] of chairIds.entries()) {
      await adminPool.query(
        "INSERT INTO chairs (id, branch_id, name, is_active) VALUES ($1, $2, $3, true)",
        [chairId, branchId, `Chair ${index + 1}`],
      );
    }

    return {
      salonId,
      branchId,
      serviceId,
      secondServiceId,
      ownerId,
      otherOwnerId,
      customerId,
      secondCustomerId,
      barberId: employeeIds[0]!,
      secondBarberId: employeeIds[1]!,
      unqualifiedBarberId: employeeIds[2]!,
      chairIds,
      date,
      timezone,
    };
  }

  async function accessToken(userId: string, role: "customer" | "owner") {
    const token = await createAccessToken({ id: userId, role }, loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: appUrl!,
      ACCESS_TOKEN_SECRET: "booking-integration-access-secret-over-32-characters",
      OTP_HASH_SECRET: "booking-integration-otp-secret-over-32-characters",
      OTP_PROVIDER: "console",
    }));
    return `Bearer ${token}`;
  }

  async function getAvailability(
    scenario: Awaited<ReturnType<typeof createScenario>>,
    serviceIds = [scenario.serviceId],
    options: {
      barberId?: string;
      date?: string;
      preferredStartTime?: string;
      preferredEndTime?: string;
    } = {},
  ) {
    return request(app)
      .get(`/api/v1/salons/${scenario.salonId}/availability`)
      .query({
        branchId: scenario.branchId,
        date: options.date ?? scenario.date,
        serviceIds: serviceIds.join(","),
        ...(options.barberId ? { barberId: options.barberId } : {}),
        ...(options.preferredStartTime ? { preferredStartTime: options.preferredStartTime } : {}),
        ...(options.preferredEndTime ? { preferredEndTime: options.preferredEndTime } : {}),
      });
  }

  async function localStart(scenario: Awaited<ReturnType<typeof createScenario>>, date: string, time: string) {
    const result = await adminPool.query<{ starts_at: Date }>(
      "SELECT (($1::date + $2::time) AT TIME ZONE $3)::timestamptz AS starts_at",
      [date, time, scenario.timezone],
    );
    return result.rows[0]!.starts_at.toISOString();
  }

  async function slotAt(
    scenario: Awaited<ReturnType<typeof createScenario>>,
    time: string,
    barberId = scenario.barberId,
    serviceIds = [scenario.serviceId],
    date = scenario.date,
  ) {
    const response = await getAvailability(scenario, serviceIds, { barberId, date });
    expect(response.status).toBe(200);
    const slot = response.body.data.slots.find((item: { startsAt: string }) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: scenario.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .format(new Date(item.startsAt)) === time,
    );
    return slot as { barberId: string; startsAt: string; endsAt: string } | undefined;
  }

  async function createBooking(
    scenario: Awaited<ReturnType<typeof createScenario>>,
    userId: string,
    startsAt: string,
    options: { barberId?: string | null; serviceIds?: string[]; key?: string } = {},
  ) {
    return request(app)
      .post("/api/v1/bookings")
      .set("Authorization", await accessToken(userId, "customer"))
      .set("Idempotency-Key", options.key ?? `test-${randomUUID()}`)
      .send({
        salonId: scenario.salonId,
        branchId: scenario.branchId,
        serviceIds: options.serviceIds ?? [scenario.serviceId],
        barberId: options.barberId === undefined ? scenario.barberId : options.barberId,
        startsAt,
      });
  }

  it("searches by postal code and returns real distances for nearby salons", async () => {
    const scenario = await createScenario();
    const latitude = 40.7484;
    const longitude = -73.9857;
    await adminPool.query(
      "UPDATE salon_branches SET location = ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography WHERE id = $1",
      [scenario.branchId, longitude, latitude],
    );

    const postalCodeSearch = await request(app).get("/api/v1/salons").query({ q: "00000" });
    expect(postalCodeSearch.status).toBe(200);
    expect(postalCodeSearch.body.data.salons.map((salon: { id: string }) => salon.id)).toContain(scenario.salonId);

    const nearbySearch = await request(app).get("/api/v1/salons").query({
      latitude,
      longitude,
      radiusKm: 1,
    });
    expect(nearbySearch.status).toBe(200);
    const nearbySalon = nearbySearch.body.data.salons.find((salon: { id: string }) => salon.id === scenario.salonId);
    expect(nearbySalon?.branches[0].distanceMeters).toBe(0);

    const distantSearch = await request(app).get("/api/v1/salons").query({
      latitude: 35.6895,
      longitude: 139.6917,
      radiusKm: 1,
    });
    expect(distantSearch.status).toBe(200);
    expect(distantSearch.body.data.salons.map((salon: { id: string }) => salon.id)).not.toContain(scenario.salonId);
  });

  it("stores owner-provided branch coordinates for later nearby discovery", async () => {
    const scenario = await createScenario();
    await adminPool.query("INSERT INTO owner_profiles (user_id) VALUES ($1)", [scenario.ownerId]);
    const coordinates = { latitude: 40.7484, longitude: -73.9857 };
    const response = await request(app)
      .post("/api/v1/owner/salons")
      .set("Authorization", await accessToken(scenario.ownerId, "owner"))
      .send({
        name: "Coordinate Salon",
        chairCount: 1,
        branch: {
          name: "Coordinate Branch",
          addressLine1: "2 Test Street",
          locality: "Test locality",
          city: "Test city",
          region: "Test region",
          postalCode: "10001",
          timezone: "America/New_York",
          ...coordinates,
          hours: Array.from({ length: 7 }, (_, dayOfWeek) => ({
            dayOfWeek,
            isClosed: false,
            opensAt: "09:00",
            closesAt: "18:00",
          })),
        },
      });
    expect(response.status).toBe(201);
    const branchId = response.body.data.branches[0].id as string;
    cleanups.push(async () => {
      await adminPool.query("DELETE FROM chairs WHERE branch_id = $1", [branchId]);
      await adminPool.query("DELETE FROM salon_business_hours WHERE branch_id = $1", [branchId]);
      await adminPool.query("DELETE FROM salon_branches WHERE id = $1", [branchId]);
      await adminPool.query("DELETE FROM salons WHERE id = $1", [response.body.data.id]);
    });

    const stored = await adminPool.query<{ latitude: number; longitude: number }>(
      "SELECT ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude FROM salon_branches WHERE id = $1",
      [branchId],
    );
    expect(stored.rows[0]).toMatchObject(coordinates);
  });

  it("lets a salon owner set a stable slot interval and rejects cross-tenant updates", async () => {
    const scenario = await createScenario();
    const ownerToken = await accessToken(scenario.ownerId, "owner");
    const changed = await request(app)
      .patch(`/api/v1/owner/salons/${scenario.salonId}/branches/${scenario.branchId}/booking-settings`)
      .set("Authorization", ownerToken)
      .send({ appointmentSlotIntervalMinutes: 30 });
    expect(changed.status).toBe(200);
    expect(changed.body.data.appointmentSlotIntervalMinutes).toBe(30);

    const foreign = await request(app)
      .patch(`/api/v1/owner/salons/${scenario.salonId}/branches/${scenario.branchId}/booking-settings`)
      .set("Authorization", await accessToken(scenario.otherOwnerId, "owner"))
      .send({ appointmentSlotIntervalMinutes: 15 });
    expect(foreign.status).toBe(404);

    const availability = await getAvailability(scenario);
    const localTimes = [...new Set(availability.body.data.slots.map((slot: { startsAt: string }) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: scenario.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .format(new Date(slot.startsAt)),
    ))];
    expect(localTimes[0]).toBe("09:00");
    expect(localTimes.every((time) => Number(time.slice(-2)) % 30 === 0)).toBe(true);
  });

  it("uses salon opening hours for barber availability without a separate barber schedule", async () => {
    const scenario = await createScenario();
    await adminPool.query("DELETE FROM barber_schedules WHERE employee_id = $1", [scenario.barberId]);

    const response = await getAvailability(scenario, [scenario.serviceId], { barberId: scenario.barberId });
    expect(response.status).toBe(200);
    expect(response.body.data.slots.length).toBeGreaterThan(0);

    const firstLocalTime = new Intl.DateTimeFormat("en-GB", {
      timeZone: scenario.timezone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(response.body.data.slots[0].startsAt));
    expect(firstLocalTime).toBe("09:00");
  });

  it("returns branch phone and real weekly hours on salon details", async () => {
    const scenario = await createScenario();
    const response = await request(app).get(`/api/v1/salons/integration-${scenario.salonId}`);
    expect(response.status).toBe(200);
    expect(response.body.data.branches[0]).toMatchObject({
      phone: null,
      openingHours: expect.arrayContaining([
        { dayOfWeek: 0, isClosed: false, opensAt: "09:00", closesAt: "18:00" },
      ]),
    });
    expect(response.body.data.branches[0].openingHours).toHaveLength(7);
  });

  it("creates a booking using server-calculated price, duration, and snapshots", async () => {
    const scenario = await createScenario();
    const slot = await slotAt(scenario, "10:00", scenario.barberId, [scenario.serviceId, scenario.secondServiceId]);
    expect(slot).toBeTruthy();
    const response = await createBooking(scenario, scenario.customerId, slot!.startsAt, {
      serviceIds: [scenario.serviceId, scenario.secondServiceId],
    });
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      status: "pending",
      totalPrice: 498,
      totalDurationMinutes: 50,
      barberId: scenario.barberId,
      services: expect.arrayContaining([
        expect.objectContaining({ name: "Classic Cut", price: 299, category: "Hair" }),
        expect.objectContaining({ name: "Beard Trim", price: 199, category: "Beard" }),
      ]),
    });
  });

  it("rejects a time outside the actual opening window", async () => {
    const scenario = await createScenario();
    const startsAt = await localStart(scenario, scenario.date, "17:45");
    const response = await createBooking(scenario, scenario.customerId, startsAt);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("SLOT_UNAVAILABLE");
  });

  it("rejects a service that is not active at the selected branch", async () => {
    const scenario = await createScenario();
    const response = await createBooking(scenario, scenario.customerId, "2027-01-20T04:30:00.000Z", {
      serviceIds: [randomUUID()],
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_SERVICE");
  });

  it("rejects a barber who is not qualified for every selected service", async () => {
    const scenario = await createScenario();
    const startsAt = await localStart(scenario, scenario.date, "10:00");
    const response = await createBooking(scenario, scenario.customerId, startsAt, { barberId: scenario.unqualifiedBarberId });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("BARBER_NOT_QUALIFIED");
  });

  it("excludes barber breaks from availability and booking", async () => {
    const scenario = await createScenario();
    const startsAt = await localStart(scenario, scenario.date, "10:00");
    await adminPool.query(
      "INSERT INTO barber_breaks (employee_id, starts_at, ends_at, created_by) VALUES ($1, $2, $3, $4)",
      [scenario.barberId, startsAt, new Date(new Date(startsAt).getTime() + 60 * 60 * 1000), scenario.ownerId],
    );
    const availability = await getAvailability(scenario, [scenario.serviceId], { barberId: scenario.barberId });
    expect(availability.body.data.slots.some((slot: { startsAt: string }) => slot.startsAt === startsAt)).toBe(false);
    const response = await createBooking(scenario, scenario.customerId, startsAt);
    expect(response.status).toBe(409);
  });

  it("does not offer chairs already reserved by another barber", async () => {
    const scenario = await createScenario({ chairCount: 1 });
    const slot = await slotAt(scenario, "10:00", scenario.barberId);
    expect(slot).toBeTruthy();
    const first = await createBooking(scenario, scenario.customerId, slot!.startsAt);
    expect(first.status).toBe(201);
    const second = await createBooking(scenario, scenario.secondCustomerId, slot!.startsAt, { barberId: scenario.secondBarberId });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("SLOT_UNAVAILABLE");
  });

  it("returns no appointments on a salon holiday", async () => {
    const date = "2027-01-20";
    const scenario = await createScenario({ closedDate: date, date });
    const response = await getAvailability(scenario);
    expect(response.status).toBe(200);
    expect(response.body.data.slots).toEqual([]);
  });

  it("filters the stable slot grid to the requested salon-local time range", async () => {
    const scenario = await createScenario();
    const [all, morning] = await Promise.all([
      getAvailability(scenario),
      getAvailability(scenario, [scenario.serviceId], {
        preferredStartTime: "10:00",
        preferredEndTime: "13:00",
      }),
    ]);
    expect(all.status).toBe(200);
    expect(morning.status).toBe(200);
    const allStarts = [...new Set(all.body.data.slots.map((slot: { startsAt: string }) => slot.startsAt))];
    const preferredStarts = [...new Set(morning.body.data.slots.map((slot: { startsAt: string }) => slot.startsAt))];
    expect(preferredStarts.length).toBeGreaterThan(0);
    expect(preferredStarts.every((startsAt: string) => allStarts.includes(startsAt))).toBe(true);
    const localTimes = preferredStarts.map((startsAt: string) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: scenario.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .format(new Date(startsAt)),
    );
    expect(localTimes[0]).toBe("10:00");
    expect(localTimes.at(-1)).toBe("12:45");
    expect(new Set(localTimes.map((time) => Number(time.slice(-2)) % 15))).toEqual(new Set([0]));
  });

  it("generates a deterministic 30-minute grid when configured for the branch", async () => {
    const scenario = await createScenario({ slotIntervalMinutes: 30 });
    const [first, repeated] = await Promise.all([getAvailability(scenario), getAvailability(scenario)]);
    expect(first.status).toBe(200);
    expect(first.body.data.slots).toEqual(repeated.body.data.slots);
    const localTimes = [...new Set(first.body.data.slots.map((slot: { startsAt: string }) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: scenario.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .format(new Date(slot.startsAt)),
    ))];
    expect(localTimes[0]).toBe("09:00");
    expect(localTimes.every((time) => Number(time.slice(-2)) % 30 === 0)).toBe(true);
  });

  it("rejects incomplete or reversed preferred time ranges", async () => {
    const scenario = await createScenario();
    const incomplete = await getAvailability(scenario, [scenario.serviceId], { preferredStartTime: "10:00" });
    const reversed = await getAvailability(scenario, [scenario.serviceId], {
      preferredStartTime: "13:00",
      preferredEndTime: "10:00",
    });
    expect(incomplete.status).toBe(400);
    expect(reversed.status).toBe(400);
  });

  it("excludes past salon dates and rejects booking requests for them", async () => {
    const date = "2026-12-15";
    const scenario = await createScenario({ date });
    const availability = await getAvailability(scenario);
    expect(availability.status).toBe(200);
    expect(availability.body.data.slots).toEqual([]);
    const pastStart = await localStart(scenario, date, "10:00");
    const booking = await createBooking(scenario, scenario.customerId, pastStart);
    expect(booking.status).toBe(409);
    expect(booking.body.error.code).toBe("SLOT_UNAVAILABLE");
  });

  it("allows a customer to cancel a future booking and stores the reason", async () => {
    const scenario = await createScenario();
    const slot = await slotAt(scenario, "10:00");
    const created = await createBooking(scenario, scenario.customerId, slot!.startsAt);
    const response = await request(app)
      .post(`/api/v1/bookings/${created.body.data.id}/cancel`)
      .set("Authorization", await accessToken(scenario.customerId, "customer"))
      .send({ reason: "Plans changed" });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ status: "cancelled", cancellationReason: "Plans changed" });
  });

  it("reschedules a booking and retains its original price snapshot", async () => {
    const scenario = await createScenario();
    const originalSlot = await slotAt(scenario, "10:00");
    const laterSlot = await slotAt(scenario, "11:00");
    const created = await createBooking(scenario, scenario.customerId, originalSlot!.startsAt);
    const response = await request(app)
      .post(`/api/v1/bookings/${created.body.data.id}/reschedule`)
      .set("Authorization", await accessToken(scenario.customerId, "customer"))
      .send({ startsAt: laterSlot!.startsAt, barberId: scenario.barberId });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ status: "rescheduled", totalPrice: 299, startsAt: laterSlot!.startsAt });
  });

  it("does not expose another customer's booking", async () => {
    const scenario = await createScenario();
    const slot = await slotAt(scenario, "10:00");
    const created = await createBooking(scenario, scenario.customerId, slot!.startsAt);
    const response = await request(app)
      .get(`/api/v1/bookings/${created.body.data.id}`)
      .set("Authorization", await accessToken(scenario.secondCustomerId, "customer"));
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("BOOKING_NOT_FOUND");
  });

  it("does not expose a booking to an owner from another tenant", async () => {
    const scenario = await createScenario();
    const slot = await slotAt(scenario, "10:00");
    const created = await createBooking(scenario, scenario.customerId, slot!.startsAt);
    const response = await request(app)
      .get(`/api/v1/owner/bookings/${created.body.data.id}`)
      .set("Authorization", await accessToken(scenario.otherOwnerId, "owner"));
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("BOOKING_NOT_FOUND");
  });

  it("serializes concurrent attempts for the same barber and slot", async () => {
    const scenario = await createScenario({ chairCount: 2 });
    const slot = await slotAt(scenario, "10:00");
    const results = await Promise.all([
      createBooking(scenario, scenario.customerId, slot!.startsAt),
      createBooking(scenario, scenario.secondCustomerId, slot!.startsAt),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  });

  it("returns the same booking for a concurrent duplicate idempotency key", async () => {
    const scenario = await createScenario();
    const slot = await slotAt(scenario, "10:00");
    const key = `duplicate-${randomUUID()}`;
    const results = await Promise.all([
      createBooking(scenario, scenario.customerId, slot!.startsAt, { key }),
      createBooking(scenario, scenario.customerId, slot!.startsAt, { key }),
    ]);
    expect(results.map(({ status }) => status)).toEqual([201, 201]);
    expect(results[0]!.body.data.id).toBe(results[1]!.body.data.id);
  });

  it("preserves service details and price after catalogue edits", async () => {
    const scenario = await createScenario();
    const slot = await slotAt(scenario, "10:00");
    const created = await createBooking(scenario, scenario.customerId, slot!.startsAt);
    await adminPool.query("UPDATE services SET name = 'New Catalogue Name', price = 999 WHERE id = $1", [scenario.serviceId]);
    const response = await request(app)
      .get(`/api/v1/bookings/${created.body.data.id}`)
      .set("Authorization", await accessToken(scenario.customerId, "customer"));
    expect(response.status).toBe(200);
    expect(response.body.data.totalPrice).toBe(299);
    expect(response.body.data.services[0]).toMatchObject({ name: "Classic Cut", price: 299, description: "Cut and style" });
  });

  it("uses salon-local dates across UTC date boundaries", async () => {
    const date = "2027-01-20";
    const scenario = await createScenario({ date, timezone: "Asia/Kolkata", opensAt: "00:00", closesAt: "02:00" });
    const response = await getAvailability(scenario);
    expect(response.status).toBe(200);
    expect(response.body.data.date).toBe(date);
    expect(response.body.data.timezone).toBe("Asia/Kolkata");
    expect(new Date(response.body.data.slots[0].startsAt).toISOString().slice(0, 10)).toBe("2027-01-19");
  });

  it("does not return nonexistent wall-clock times during a daylight-saving transition", async () => {
    const date = "2027-03-14";
    const scenario = await createScenario({
      date,
      timezone: "America/Los_Angeles",
      opensAt: "01:00",
      closesAt: "04:00",
    });
    const response = await getAvailability(scenario, [scenario.serviceId], { date, barberId: scenario.barberId });
    expect(response.status).toBe(200);
    const localTimes = response.body.data.slots.map((slot: { startsAt: string }) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: scenario.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .format(new Date(slot.startsAt)),
    );
    expect(localTimes).not.toContain("02:00");
    expect(localTimes).not.toContain("02:15");
    expect(localTimes).not.toContain("02:30");
    expect(localTimes).not.toContain("02:45");
  });

  it("confirms owner bookings and persists confirmation and reminder notifications", async () => {
    const scenario = await createScenario();
    const slot = await slotAt(scenario, "10:00");
    const created = await createBooking(scenario, scenario.customerId, slot!.startsAt);
    const response = await request(app)
      .post(`/api/v1/owner/bookings/${created.body.data.id}/confirm`)
      .set("Authorization", await accessToken(scenario.ownerId, "owner"))
      .send({});
    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe("confirmed");
    const events = await adminPool.query<{ event_type: string }>(
      "SELECT event_type FROM booking_events WHERE booking_id = $1 ORDER BY created_at",
      [created.body.data.id],
    );
    expect(events.rows.map(({ event_type }) => event_type)).toEqual(["created", "confirmed"]);
    const notifications = await adminPool.query<{ type: string; scheduled_at: Date | null }>(
      "SELECT type, scheduled_at FROM notifications WHERE user_id = $1 ORDER BY type",
      [scenario.customerId],
    );
    expect(notifications.rows.map(({ type }) => type)).toContain("booking_confirmed");
    expect(notifications.rows.find(({ type }) => type === "booking_reminder")?.scheduled_at).toBeTruthy();
  });
});
