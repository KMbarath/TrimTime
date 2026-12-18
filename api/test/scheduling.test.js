import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const dataFile = path.join(process.cwd(), "data", "trimtime.json");
let original;
let app;
let server;
let base;
let rootToken;
let staff;

async function reset() {
  await fs.mkdir(path.dirname(dataFile), { recursive: true });
  await fs.writeFile(dataFile, JSON.stringify({
    users: [], salons: [], services: [], barbers: [], visits: [], appointments: [],
    notifications: [], payments: [], subscriptions: [], reviews: [], complaints: [],
    auditLogs: [], salonPolicies: []
  }, null, 2));
}

async function api(method, url, body, headers) {
  const authHeaders = headers === undefined
    ? { authorization: `Bearer ${rootToken}` }
    : headers;
  const response = await fetch(`${base}${url}`, {
    method,
    headers: { "Content-Type": "application/json", ...authHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  return { status: response.status, body: payload };
}

before(async () => {
  process.env.NODE_ENV = "test";
  process.env.TRIMTIME_STORAGE = "json";
  process.env.TRIMTIME_DEV_AUTH = "true";
  process.env.AUTH_TOKEN_SECRET = "trimtime-test-auth-secret-32-bytes-minimum";
  try { original = await fs.readFile(dataFile, "utf8"); } catch { original = null; }
  await reset();
  ({ app } = await import("../server.js?json-scheduling-tests"));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000001", role: "super_admin",
  }, {});
  assert.equal(login.status, 200);
  rootToken = login.body.token;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (original === null) await fs.unlink(dataFile).catch(() => {});
  else await fs.writeFile(dataFile, original);
});

test("01 empty database health", async () => {
  const result = await api("GET", "/api/health");
  assert.equal(result.status, 200);
  assert.equal(result.body.status, "ok");
});

test("setup salon, services and barbers", async () => {
  const salon = await api("POST", "/api/salons", { id: "SALON", name: "Test Salon" });
  assert.equal(salon.status, 201);
  const haircut = await api("POST", "/api/services", { id: "CUT", salonId: "SALON", name: "Cut", duration: 30 });
  const color = await api("POST", "/api/services", { id: "COLOR", salonId: "SALON", name: "Color", duration: 60 });
  await api("POST", "/api/barbers", { id: "B1", salonId: "SALON", name: "One", serviceIds: ["CUT"] });
  await api("POST", "/api/barbers", { id: "B2", salonId: "SALON", name: "Two", serviceIds: ["CUT", "COLOR"] });
  assert.equal(haircut.status, 201);
  assert.equal(color.status, 201);
  const ownerLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000002", role: "owner", salonId: "SALON",
  }, {});
  assert.equal(ownerLogin.status, 200);
  staff = { authorization: `Bearer ${ownerLogin.body.token}` };
});

test("barber provisioning cannot link an arbitrary customer account", async () => {
  const customerLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000003", role: "customer",
  }, {});
  const customerAuth = { authorization: `Bearer ${customerLogin.body.token}` };
  const customer = await api("GET", "/api/auth/me", undefined, customerAuth);
  const result = await api("POST", "/api/barbers", {
    salonId: "SALON", name: "Unapproved account", userId: customer.body.id,
  }, staff);
  assert.equal(result.status, 400);
});

test("02 walk-in and QR use unified visit lifecycle", async () => {
  const one = await api("POST", "/api/engine/visits", { customer: "A", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const qr = await api("POST", "/api/engine/visits", { customer: "B", salonId: "SALON", channel: "qr", serviceId: "CUT" });
  assert.equal(one.status, 201);
  assert.equal(qr.status, 201);
  assert.equal(one.body.status, "checked_in");
  assert.equal(qr.body.status, "checked_in");
});

test("03 manual and staff visits use same lifecycle", async () => {
  const manual = await api("POST", "/api/engine/visits", { customer: "C", salonId: "SALON", channel: "manual", serviceId: "CUT" });
  const staffVisit = await api("POST", "/api/engine/visits", { customer: "D", salonId: "SALON", channel: "staff", serviceId: "CUT" });
  assert.equal(manual.status, 201);
  assert.equal(staffVisit.status, 201);
});

test("04 duplicate active visits are prevented", async () => {
  const result = await api("POST", "/api/engine/visits", { customer: "A", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  assert.equal(result.status, 409);
});

test("05 tenant queue isolation", async () => {
  const result = await api("GET", "/api/engine/salons/OTHER/queue", undefined, staff);
  assert.equal(result.status, 403);
});

test("06 authorized queue returns visits", async () => {
  const result = await api("GET", "/api/engine/salons/SALON/queue", undefined, staff);
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body));
});

test("07 barber skill mismatch is prevented", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "E", salonId: "SALON", channel: "walk_in", serviceIds: ["COLOR"] });
  const result = await api("POST", `/api/engine/visits/${visit.body.id}/assign`, { barberId: "B1" }, staff);
  assert.equal(result.status, 409);
});

test("08 barber multi-skill assignment succeeds", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "F", salonId: "SALON", channel: "walk_in", serviceIds: ["CUT", "COLOR"] });
  const result = await api("POST", `/api/engine/visits/${visit.body.id}/assign`, { barberId: "B2" }, staff);
  assert.equal(result.status, 200);
});

test("09 double barber assignment is prevented", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "G", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const first = await api("POST", `/api/engine/visits/${visit.body.id}/assign`, { barberId: "B1" }, staff);
  const secondVisit = await api("POST", "/api/engine/visits", { customer: "H", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const second = await api("POST", `/api/engine/visits/${secondVisit.body.id}/assign`, { barberId: "B1" }, staff);
  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
});

test("10 on-the-way does not become physical check-in", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "I", salonId: "SALON", channel: "appointment", serviceId: "CUT", appointmentAt: "2026-12-20T10:00:00Z" });
  const result = await api("POST", `/api/engine/visits/${visit.body.id}/on-the-way`, {}, staff);
  assert.equal(result.status, 200);
  assert.equal(result.body.status, "on_the_way");
  assert.equal(result.body.physicalCheckedIn, false);
});

test("11 physical check-in transitions on-the-way visit", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "J", salonId: "SALON", channel: "appointment", serviceId: "CUT", appointmentAt: "2026-12-20T11:00:00Z" });
  await api("POST", `/api/engine/visits/${visit.body.id}/on-the-way`, {}, staff);
  const result = await api("POST", `/api/engine/visits/${visit.body.id}/check-in`, {}, staff);
  assert.equal(result.status, 200);
  assert.equal(result.body.status, "checked_in");
  assert.equal(result.body.physicalCheckedIn, true);
});

test("12 service and duration extensions are additive", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "K", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  await api("POST", `/api/engine/visits/${visit.body.id}/services`, { serviceIds: ["COLOR"] }, staff);
  const result = await api("POST", `/api/engine/visits/${visit.body.id}/extend`, { minutes: 15 }, staff);
  assert.equal(result.status, 200);
  assert.equal(result.body.durationExtensionMinutes, 15);
  const extended = await api("GET", "/api/engine/salons/SALON/queue", undefined, staff);
  assert.ok(extended.body.some((item) => item.id === visit.body.id && item.serviceIds.includes("COLOR")));
});

test("13 barber unexpected unavailability is recorded", async () => {
  const result = await api("POST", "/api/engine/barbers/B2/unavailability", {
    start: "2026-12-20T12:00:00Z", end: "2026-12-20T13:00:00Z", reason: "sick"
  }, staff);
  assert.equal(result.status, 200);
  assert.equal(result.body.unavailability[0].reason, "sick");
});

test("14 unavailable barber cannot be assigned", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "L", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const result = await api("POST", `/api/engine/visits/${visit.body.id}/assign`, { barberId: "B2", at: "2026-12-20T12:30:00Z" }, staff);
  assert.equal(result.status, 409);
});

test("15 hybrid policy can be configured", async () => {
  const result = await api("PUT", "/api/engine/salons/SALON/policy", {
    type: "hybrid", appointmentProtectedMinutes: 20, graceMinutes: 12, lateMinutes: 20, appointmentPriorityMinutes: 35
  }, staff);
  assert.equal(result.status, 200);
  assert.equal(result.body.type, "hybrid");
});

test("16 confirmed appointment window protects a walk-in", async () => {
  const appointment = await api("POST", "/api/engine/visits", { customer: "M", salonId: "SALON", channel: "appointment", serviceId: "CUT", appointmentAt: "2026-12-21T10:00:00Z" });
  const walkIn = await api("POST", "/api/engine/visits", { customer: "N", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const result = await api("POST", `/api/engine/visits/${walkIn.body.id}/assign`, { barberId: "B1", at: "2026-12-21T10:00:00Z" }, staff);
  assert.equal(appointment.status, 201);
  assert.equal(result.status, 409);
});

test("17 audit trail records important changes", async () => {
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  assert.ok(data.auditLogs.length >= 10);
  assert.ok(data.auditLogs.some((entry) => entry.action === "barber_assigned"));
});

test("18 status lifecycle audit is recorded", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "O", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const result = await api("PATCH", `/api/engine/visits/${visit.body.id}/status`, { status: "completed" }, staff);
  assert.equal(result.status, 200);
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  assert.ok(data.auditLogs.some((entry) => entry.resourceId === visit.body.id && entry.action === "status_changed"));
});

test("19 invalid status is rejected", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "P", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const result = await api("PATCH", `/api/engine/visits/${visit.body.id}/status`, { status: "invented" }, staff);
  assert.equal(result.status, 400);
});

test("20 concurrent unified creates prevent duplicate active customer", async () => {
  const requests = Array.from({ length: 8 }, () => api("POST", "/api/engine/visits", { customer: "CONCURRENT", salonId: "SALON", channel: "walk_in", serviceId: "CUT" }));
  const results = await Promise.all(requests);
  assert.equal(results.filter((result) => result.status === 201).length, 1);
});

test("21 simultaneous queue status updates are serialized", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "Q", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const results = await Promise.all(["completed", "cancelled", "paused"].map((status) =>
    api("PATCH", `/api/engine/visits/${visit.body.id}/status`, { status }, staff)));
  assert.ok(results.every((result) => result.status === 200));
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  const saved = data.visits.find((item) => item.id === visit.body.id);
  assert.ok(["completed", "cancelled", "paused"].includes(saved.status));
});

test("22 concurrent booking window requests do not overbook the same barber", async () => {
  const queue = await api("GET", "/api/engine/salons/SALON/queue", undefined, staff);
  for (const visit of queue.body.filter((item) => ["assigned", "serving", "paused"].includes(item.status))) {
    await api("PATCH", `/api/engine/visits/${visit.id}/status`, { status: "completed" }, staff);
  }
  const requests = Array.from({ length: 6 }, (_, index) =>
    api("POST", "/api/engine/visits", { customer: `R${index}`, salonId: "SALON", channel: "walk_in", serviceId: "CUT" }));
  const created = await Promise.all(requests);
  const assignments = await Promise.all(created.filter((result) => result.status === 201).map((result) =>
    api("POST", `/api/engine/visits/${result.body.id}/assign`, { barberId: "B1", at: "2026-12-22T10:00:00Z" }, staff)));
  assert.equal(assignments.filter((result) => result.status === 200).length, 1);
});

test("23 early appointment arrival is classified and remains not necessarily due", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "EARLY", salonId: "SALON", channel: "appointment", serviceId: "CUT", appointmentAt: "2026-12-23T10:00:00Z" });
  const result = await api("POST", `/api/engine/visits/${visit.body.id}/check-in`, { at: "2026-12-23T09:30:00Z" }, staff);
  assert.equal(result.status, 200);
  assert.equal(result.body.arrivalClassification, "early");
});

test("24 late appointment arrival respects configured grace and late thresholds", async () => {
  const visit = await api("POST", "/api/engine/visits", { customer: "LATE", salonId: "SALON", channel: "appointment", serviceId: "CUT", appointmentAt: "2026-12-23T11:00:00Z" });
  const result = await api("POST", `/api/engine/visits/${visit.body.id}/check-in`, { at: "2026-12-23T11:30:00Z" }, staff);
  assert.equal(result.status, 200);
  assert.equal(result.body.arrivalClassification, "late");
});

test("25 waiting estimates are recalculated from active visits and barber capacity", async () => {
  const queue = await api("GET", "/api/engine/salons/SALON/queue", undefined, staff);
  assert.ok(queue.body.every((visit) => Number.isFinite(visit.estimatedWaitMinutes)));
});
