import {jsonAdminFixture} from "./admin-fixture.js";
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
    auditLogs: [], salonPolicies: [], savedSalons: []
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
  const login = await jsonAdminFixture(dataFile,"+19990000001");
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
  const salon = await api("POST", "/api/salons", {
    id: "SALON", name: "Test Salon", status:"active", latitude: 12.935, longitude: 77.625,
    locality: "Koramangala", city: "Bengaluru", pinCode: "560034"
  });
  assert.equal(salon.status, 201);
  const haircut = await api("POST", "/api/services", { id: "CUT", salonId: "SALON", name: "Cut", duration: 30 });
  const color = await api("POST", "/api/services", { id: "COLOR", salonId: "SALON", name: "Color", duration: 60 });
  await api("POST", "/api/barbers", { id: "B1", salonId: "SALON", name: "One", serviceIds: ["CUT"] });
  await api("POST", "/api/barbers", { id: "B2", salonId: "SALON", name: "Two", serviceIds: ["CUT", "COLOR"] });
  const fixture = JSON.parse(await fs.readFile(dataFile, "utf8"));
  fixture.schedules = ["B1", "B2"].flatMap((barberId) =>
    Array.from({ length: 7 }, (_unused, weekday) => ({
      barberId, weekday, start: "00:00", end: "23:59",
    })));
  await fs.writeFile(dataFile, JSON.stringify(fixture, null, 2));
  assert.equal(haircut.status, 201);
  assert.equal(color.status, 201);
  const ownerLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000002", role: "owner", salonId: "SALON",
  }, {});
  assert.equal(ownerLogin.status, 200);
  staff = { authorization: `Bearer ${ownerLogin.body.token}` };
});

test("customers can submit one verified review only for their own completed visit", async () => {
  const login = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000047", role: "customer",
  }, {});
  const customerHeaders = { authorization: `Bearer ${login.body.token}` };
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  data.visits.push(
    { id: "DONE-REVIEW", salonId: "SALON", customerId: login.body.user.id, status: "completed" },
    { id: "ACTIVE-REVIEW", salonId: "SALON", customerId: login.body.user.id, status: "serving" },
    { id: "OTHER-CUSTOMER-REVIEW", salonId: "SALON", customerId: "someone-else", status: "completed" },
  );
  await fs.writeFile(dataFile, JSON.stringify(data, null, 2));

  const submitted = await api("POST", "/api/reviews", {
    visitId: "DONE-REVIEW", rating: 5, comment: "Great service",
    salonId: "forged-salon", customerId: "forged-customer", verified: false,
  }, customerHeaders);
  assert.equal(submitted.status, 201);
  assert.equal(submitted.body.verified, true);
  assert.equal(submitted.body.salonId, "SALON");
  assert.equal(submitted.body.customerId, login.body.user.id);
  assert.equal((await api("POST", "/api/reviews", {
    visitId: "DONE-REVIEW", rating: 4,
  }, customerHeaders)).status, 409);
  assert.equal((await api("POST", "/api/reviews", {
    visitId: "ACTIVE-REVIEW", rating: 5,
  }, customerHeaders)).status, 409);
  assert.equal((await api("POST", "/api/reviews", {
    visitId: "OTHER-CUSTOMER-REVIEW", rating: 5,
  }, customerHeaders)).status, 403);
  assert.equal((await api("POST", "/api/reviews", {
    visitId: "DONE-REVIEW", rating: 6,
  }, customerHeaders)).status, 400);
  const reviews = await api("GET", "/api/reviews", undefined, customerHeaders);
  assert.deepEqual(reviews.body.map((review) => review.visitId), ["DONE-REVIEW"]);
});

test("owner records one cash or UPI payment for a completed visit", async () => {
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  data.visits.push({
    id: "COMPLETED-PAYMENT",
    salonId: "SALON",
    customerId: "CUSTOMER-PAYMENT",
    customerName: "Payment Customer",
    status: "completed",
  });
  data.visits.push({ id: "ACTIVE-PAYMENT", salonId: "SALON", status: "serving" });
  data.payments = [];
  await fs.writeFile(dataFile, JSON.stringify(data, null, 2));

  const request = () => api("POST", "/api/engine/visits/COMPLETED-PAYMENT/payment", {
    amount: 450.5,
    method: "upi",
    salonId: "FORGED-SALON",
    customerId: "FORGED-CUSTOMER",
    status: "pending",
  }, staff);
  const concurrent = await Promise.all([request(), request()]);
  assert.deepEqual(concurrent.map((result) => result.status).sort(), [201, 409]);
  const payment = concurrent.find((result) => result.status === 201).body;
  assert.equal(payment.salonId, "SALON");
  assert.equal(payment.customerId, "CUSTOMER-PAYMENT");
  assert.equal(payment.visitId, "COMPLETED-PAYMENT");
  assert.equal(payment.amount, 450.5);
  assert.equal(payment.method, "upi");
  assert.equal(payment.status, "paid");

  assert.equal((await api("POST", "/api/engine/visits/ACTIVE-PAYMENT/payment", {
    amount: 100, method: "cash",
  }, staff)).status, 409);
  assert.equal((await api("POST", "/api/engine/visits/COMPLETED-PAYMENT/payment", {
    amount: 100, method: "card",
  }, staff)).status, 400);
  assert.equal((await api("POST", "/api/engine/visits/COMPLETED-PAYMENT/payment", {
    amount: 100.001, method: "cash",
  }, staff)).status, 400);
  assert.equal((await api("POST", "/api/payments", {
    salonId: "SALON", amount: 100, status: "paid",
  }, staff)).status, 409);
  const customerLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000049", role: "customer",
  }, {});
  assert.equal((await api("POST", "/api/engine/visits/COMPLETED-PAYMENT/payment", {
    amount: 100, method: "cash",
  }, { authorization: `Bearer ${customerLogin.body.token}` })).status, 403);
  const stored = JSON.parse(await fs.readFile(dataFile, "utf8"));
  assert.equal(stored.payments.length, 1);
  assert.ok(stored.auditLogs.some((entry) => entry.action === "visit_payment_recorded"
    && entry.resourceId === "COMPLETED-PAYMENT"));
});

test("owner salon and policy reads are authenticated and tenant-scoped", async () => {
  const salons = await api("GET", "/api/me/salons", undefined, staff);
  assert.equal(salons.status, 200);
  assert.deepEqual(salons.body.map((salon) => salon.id), ["SALON"]);

  const policy = await api("GET", "/api/engine/salons/SALON/policy", undefined, staff);
  assert.equal(policy.status, 200);
  assert.equal(policy.body.type, "hybrid");

  const foreignPolicy = await api("GET", "/api/engine/salons/OTHER/policy", undefined, staff);
  assert.equal(foreignPolicy.status, 403);

  const customerLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000004", role: "customer",
  }, {});
  const customerSalons = await api("GET", "/api/me/salons", undefined, {
    authorization: `Bearer ${customerLogin.body.token}`,
  });
  assert.equal(customerSalons.status, 200);
  assert.deepEqual(customerSalons.body, []);
});

test("owner branch management validates scope and replaces weekly opening hours", async () => {
  assert.equal((await api("GET", "/api/auth/me", undefined, staff)).body.role, "owner");
  const created = await api("POST", "/api/me/salons/SALON/branches", {
    name: "Downtown",
    address: "12 Main Road",
    timezone: "Asia/Kolkata",
  }, staff);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const branchId = created.body.id;
  assert.equal(created.body.salonId, "SALON");
  assert.equal(created.body.name, "Downtown");
  const secondBranch = await api("POST", "/api/me/salons/SALON/branches", {
    name: "Airport",
  }, staff);
  assert.equal(secondBranch.status, 201);

  const branches = await api("GET", "/api/me/salons/SALON/branches", undefined, staff);
  assert.equal(branches.status, 200);
  assert.equal(branches.body.length, 2);
  assert.equal(branches.body[0].id, branchId);

  const hours = [
    { weekday: 1, opensAt: "09:00", closesAt: "12:00" },
    { weekday: 1, opensAt: "13:00", closesAt: "18:00" },
    { weekday: 6, opensAt: "10:00", closesAt: "16:00" },
  ];
  const savedHours = await api("PUT", `/api/me/salons/SALON/branches/${branchId}/working-hours`, { hours }, staff);
  assert.equal(savedHours.status, 200);
  assert.deepEqual(savedHours.body, hours);
  const mondaySlots = await api("GET", `/api/availability?salonId=SALON&branchId=${branchId}&serviceIds=CUT&date=2030-01-07`, undefined, {});
  assert.equal(mondaySlots.status, 200);
  const localClock = (value) => new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(value));
  assert.ok(mondaySlots.body.slots.length > 0);
  assert.ok(mondaySlots.body.slots.every((slot) => {
    const start = localClock(slot.startAt);
    const end = localClock(slot.endAt);
    return (start >= "09:00" && end <= "12:00") || (start >= "13:00" && end <= "18:00");
  }));
  const sundaySlots = await api("GET", `/api/availability?salonId=SALON&branchId=${branchId}&serviceIds=CUT&date=2030-01-06`, undefined, {});
  assert.deepEqual(sundaySlots.body.slots, []);
  const overlapping = await api("PUT", `/api/me/salons/SALON/branches/${branchId}/working-hours`, {
    hours: [
      { weekday: 1, opensAt: "09:00", closesAt: "13:00" },
      { weekday: 1, opensAt: "12:00", closesAt: "17:00" },
    ],
  }, staff);
  assert.equal(overlapping.status, 400);
  assert.deepEqual((await api("GET", `/api/me/salons/SALON/branches/${branchId}/working-hours`, undefined, staff)).body, hours);
  assert.equal((await api("PUT", `/api/me/salons/SALON/branches/${branchId}/working-hours`, {
    hours: [{ weekday: 1, opensAt: "09:00:00", closesAt: "18:00" }],
  }, staff)).status, 400);
  const updatedBranch = await api("PATCH", `/api/me/salons/SALON/branches/${branchId}`, {
    name: "Downtown Studio",
  }, staff);
  assert.equal(updatedBranch.status, 200);
  assert.equal(updatedBranch.body.name, "Downtown Studio");
  assert.equal((await api("PATCH", `/api/me/salons/SALON/branches/${branchId}`, {
    timezone: "UTC",
  }, staff)).status, 400);

  const foreign = await api("POST", "/api/me/salons/OTHER/branches", { name: "Other" }, staff);
  assert.equal(foreign.status, 403);
  const scopedOwner = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000050", role: "owner", salonId: "SALON", branchId,
  }, {});
  const scopedHeaders = { authorization: `Bearer ${scopedOwner.body.token}` };
  const scopedBranches = await api("GET", "/api/me/salons/SALON/branches", undefined, scopedHeaders);
  assert.equal(scopedBranches.status, 200, JSON.stringify(scopedBranches.body));
  assert.deepEqual(scopedBranches.body.map((branch) => branch.id), [branchId]);
  assert.equal((await api("GET", `/api/me/salons/SALON/branches/${secondBranch.body.id}/working-hours`, undefined, scopedHeaders)).status, 403);
  assert.equal((await api("POST", "/api/me/salons/SALON/branches", { name: "Forbidden" }, scopedHeaders)).status, 403);
  const customer = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000048", role: "customer",
  }, {});
  assert.equal((await api("GET", "/api/me/salons/SALON/branches", undefined, {
    authorization: `Bearer ${customer.body.token}`,
  })).status, 403);

  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  assert.ok(data.auditLogs.some((entry) => entry.action === "salon_branch_created" && entry.resourceId === branchId));
  assert.ok(data.auditLogs.some((entry) => entry.action === "salon_branch_hours_updated" && entry.resourceId === branchId));
});

test("owner barber schedules are validated, auditable, and salon-scoped", async () => {
  const initial=await api("GET","/api/engine/barbers/B1/schedule",undefined,staff);
  assert.equal(initial.status,200);
  assert.equal(initial.body.length,7);

  const schedules=[
    {weekday:1,startsAt:"09:00",endsAt:"12:00"},
    {weekday:1,startsAt:"13:00",endsAt:"17:00"},
    {weekday:4,startsAt:"10:00",endsAt:"16:00"},
  ];
  const saved=await api("PUT","/api/engine/barbers/B1/schedule",{schedules},staff);
  assert.equal(saved.status,200);
  assert.deepEqual(saved.body.map(({weekday,startsAt,endsAt})=>({weekday,startsAt,endsAt})),schedules);

  const invalid=await api("PUT","/api/engine/barbers/B1/schedule",{
    schedules:[{weekday:1,startsAt:"09:00",endsAt:"13:00"},{weekday:1,startsAt:"12:00",endsAt:"17:00"}],
  },staff);
  assert.equal(invalid.status,400);
  assert.deepEqual((await api("GET","/api/engine/barbers/B1/schedule",undefined,staff)).body.map(({weekday,startsAt,endsAt})=>({weekday,startsAt,endsAt})),schedules);
  const data=JSON.parse(await fs.readFile(dataFile,"utf8"));
  assert.ok(data.auditLogs.some((entry)=>entry.resourceId==="B1"&&entry.action==="barber_schedule_updated"));

  const customer=await api("POST","/api/auth/dev-login",{phone:"+19990000045",role:"customer"},{});
  assert.equal((await api("GET","/api/engine/barbers/B1/schedule",undefined,{
    authorization:`Bearer ${customer.body.token}`,
  })).status,403);
});

test("owner service edits validate fields, preserve records, and stay salon-scoped", async () => {
  const updated=await api("PATCH","/api/services/CUT",{price:350,duration:35},staff);
  assert.equal(updated.status,200);
  assert.equal(updated.body.price,350);
  assert.equal(updated.body.duration,35);
  assert.equal((await api("GET","/api/services?salonId=SALON",undefined,{})).body.find((item)=>item.id==="CUT").price,350);
  assert.equal((await api("PATCH","/api/services/CUT",{price:-1},staff)).status,400);
  const customer=await api("POST","/api/auth/dev-login",{phone:"+19990000046",role:"customer"},{});
  assert.equal((await api("PATCH","/api/services/CUT",{price:400},{
    authorization:`Bearer ${customer.body.token}`,
  })).status,403);
});

test("public discovery searches salon location and service without exposing private records", async () => {
  const result = await api("GET", "/api/discovery?q=koramangala&service=cut&sort=nearest", undefined, {});
  assert.equal(result.status, 200);
  assert.equal(result.body.total, 2);
  assert.ok(result.body.items.every((item) => item.salonId === "SALON" && item.latitude === 12.935));
  assert.ok(result.body.items.every((item) => item.services[0].name === "Cut"));
  assert.equal(Object.hasOwn(result.body.items[0], "customerName"), false);
  assert.equal((await api("GET", "/api/discovery?latitude=91&longitude=77", undefined, {})).status, 400);
});

test("owner map-pin writes require verified salon membership and valid coordinates", async () => {
  assert.equal((await api("PATCH", "/api/me/salons/SALON/location", {
    latitude: 12.97, longitude: 77.61, address: "12 Example Road",
    locality: "Koramangala", city: "Bengaluru", pinCode: "560034"
  }, staff)).status, 200);
  const salons = await api("GET", "/api/me/salons", undefined, staff);
  assert.equal(salons.body[0].latitude, 12.97);
  assert.equal(salons.body[0].longitude, 77.61);
  assert.equal(salons.body[0].address, "12 Example Road");
  assert.equal(salons.body[0].city, "Bengaluru");
  assert.equal((await api("PATCH", "/api/me/salons/OTHER/location", {
    latitude: 12.97, longitude: 77.61
  }, staff)).status, 403);
  assert.equal((await api("PATCH", "/api/me/salons/SALON/location", {
    latitude: 12.97
  }, staff)).status, 400);
  assert.equal((await api("PATCH", "/api/me/salons/SALON/location", {
    latitude: 12.97, longitude: 77.61, city: "c".repeat(121)
  }, staff)).status, 400);
  assert.equal((await api("PATCH", "/api/me/salons/SALON/location", {
    latitude: 12.97, longitude: 77.61
  }, {})).status, 401);
});

test("public appointment availability uses barber skills and configured schedules", async () => {
  const cut = await api("GET", "/api/availability?salonId=SALON&serviceIds=CUT&date=2030-01-03", undefined, {});
  assert.equal(cut.status, 200);
  assert.ok(cut.body.slots.some((slot) => slot.barberId === "B1"));
  const barberOneStarts = cut.body.slots
    .filter((slot) => slot.barberId === "B1")
    .map((slot) => new Date(slot.startAt).getTime())
    .sort((a, b) => a - b);
  assert.ok(barberOneStarts.length > 1);
  assert.ok(barberOneStarts.slice(1).every((start, index) =>
    start - barberOneStarts[index] === 30 * 60_000));
  const color = await api("GET", "/api/availability?salonId=SALON&serviceIds=COLOR&date=2030-01-03", undefined, {});
  assert.equal(color.status, 200);
  assert.ok(color.body.slots.length > 0);
  assert.ok(color.body.slots.every((slot) => slot.barberId === "B2"));
  const noSkill = await api("GET", "/api/availability?salonId=SALON&serviceIds=COLOR&barberId=B1&date=2030-01-03", undefined, {});
  assert.equal(noSkill.status, 200);
  assert.deepEqual(noSkill.body.slots, []);
  assert.equal((await api("GET", "/api/availability?salonId=SALON&serviceIds=CUT&date=2030-02-31", undefined, {})).status, 400);
});

test("customer appointment booking creates a linked visit and rescheduling revalidates availability", async () => {
  const phone = "+19990000042";
  const challenge = await api("POST", "/api/auth/request-otp", { phone }, {});
  assert.ok(challenge.body.developmentCode);
  const login = await api("POST", "/api/auth/verify-otp", { phone, code: challenge.body.developmentCode }, {});
  assert.equal(login.status, 200);
  const customerAuth = { authorization: `Bearer ${login.body.token}` };
  const dataWithOtherAshwin=JSON.parse(await fs.readFile(dataFile,"utf8"));
  const otherAshwinVisit={
    id:"OTHER-ASHWIN-VISIT",salonId:"SALON",customerId:"OTHER-ASHWIN-ACCOUNT",
    customer:"Booked Customer",channel:"walk_in",status:"checked_in",
    serviceIds:["CUT"],createdAt:new Date().toISOString(),
  };
  dataWithOtherAshwin.visits.push(otherAshwinVisit);
  await fs.writeFile(dataFile,JSON.stringify(dataWithOtherAshwin,null,2));
  const discovery = await api("GET", "/api/discovery?q=Test", undefined, customerAuth);
  assert.ok(discovery.body.items.some(item => item.salonId === "SALON"));
  const booking = await api("POST", "/api/appointments", {
    customer: "Booked Customer",
    salonId: "SALON",
    serviceIds: ["CUT", "COLOR"],
    startAt: "2030-01-03T10:00:00.000Z",
  }, customerAuth);
  assert.equal(booking.status, 201);
  const dataWithoutOtherAshwin=JSON.parse(await fs.readFile(dataFile,"utf8"));
  dataWithoutOtherAshwin.visits=dataWithoutOtherAshwin.visits.filter(
    visit=>visit.id!=="OTHER-ASHWIN-VISIT");
  await fs.writeFile(dataFile,JSON.stringify(dataWithoutOtherAshwin,null,2));
  assert.deepEqual(booking.body.serviceIds, ["CUT", "COLOR"]);
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  const linked = data.visits.find((visit) => visit.appointmentId === booking.body.id);
  assert.ok(linked);
  assert.equal(linked.status, "requested");
  assert.equal(linked.physicalCheckedIn, false);
  assert.equal(linked.assignedBarberId, "B2");

  const rescheduled = await api("PATCH", `/api/appointments/${booking.body.id}/reschedule`, {
    startAt: "2030-01-03T11:00:00.000Z",
  }, customerAuth);
  assert.equal(rescheduled.status, 200);
  assert.equal(rescheduled.body.startAt, "2030-01-03T11:00:00.000Z");
  const updated = JSON.parse(await fs.readFile(dataFile, "utf8"));
  assert.equal(updated.visits.find((visit) => visit.appointmentId === booking.body.id).appointmentAt, rescheduled.body.startAt);
  assert.ok(updated.auditLogs.some((entry) => entry.resourceId === booking.body.id && entry.action === "appointment_rescheduled"));
  const onTheWay = await api("POST", `/api/engine/visits/${linked.id}/on-the-way`, {}, customerAuth);
  assert.equal(onTheWay.status, 200);
  assert.equal(onTheWay.body.physicalCheckedIn, false);
  const checkedIn = await api("POST", `/api/engine/visits/${linked.id}/check-in`, {
    at: "2030-01-03T11:30:00.000Z",
  }, customerAuth);
  assert.equal(checkedIn.status, 200);
  assert.equal(checkedIn.body.physicalCheckedIn, true);
  assert.equal(checkedIn.body.arrivalClassification, "late");
  const conflictingSchedule=await api("PUT","/api/engine/barbers/B2/schedule",{
    schedules:[{weekday:4,startsAt:"09:00",endsAt:"10:00"}],
  },staff);
  assert.equal(conflictingSchedule.status,409);
  assert.equal((await api("GET","/api/engine/barbers/B2/schedule",undefined,staff)).body.length,7);
  const otherLogin = await api("POST", "/api/auth/dev-login", { phone: "+19990000043", role: "customer" }, {});
  assert.equal((await api("PATCH", `/api/appointments/${booking.body.id}/reschedule`, {
    startAt: "2030-01-03T12:00:00.000Z",
  }, { authorization: `Bearer ${otherLogin.body.token}` })).status, 403);
  const path = `/api/engine/visits/${linked.id}`;
  const walkIn = await api("POST", "/api/engine/visits", {
    customer: "Guest", salonId: "SALON", channel: "walk_in", serviceIds: ["CUT"],
  }, staff);
  assert.equal(walkIn.status, 201);
  const queue = await api("GET", "/api/engine/salons/SALON/queue", undefined, staff);
  for (const id of [walkIn.body.id, linked.id]) assert.ok(queue.body.some(entry => entry.id === id));
  assert.equal((await api("PATCH", path + "/status", { status: "serving" }, staff)).status, 200);
  assert.equal((await api("POST", path + "/extend", { minutes: 15 }, staff)).status, 200);
  assert.equal((await api("PATCH", path + "/status", { status: "completed" }, staff)).status, 200);
  const review = await api("POST", "/api/reviews", { visitId: linked.id, rating: 5 }, customerAuth);
  assert.equal(review.status, 201);
  for (const [day, status] of [[4, "cancelled"], [5, "no_show"]]) {
    const next = await api("POST", "/api/appointments", {
      customer: "Booked Customer", salonId: "SALON", serviceIds: ["CUT"],
      startAt: `2030-01-0${day}T10:00:00.000Z`,
    }, customerAuth);
    assert.equal(next.status, 201);
    const result = await api("PATCH", `/api/appointments/${next.body.id}/status`, { status },
      status === "cancelled" ? customerAuth : staff);
    assert.equal(result.status, 200);
    const visits = await api("GET", "/api/visits", undefined, customerAuth);
    assert.equal(visits.body.find(v => v.appointmentId === next.body.id).status, status);
  }
});

test("salon staff can create a guest appointment through the unified availability engine", async () => {
  const created=await api("POST","/api/engine/appointments",{
    salonId:"SALON",customer:"Phone Booking Guest",serviceIds:["CUT"],startAt:"2031-02-03T10:00:00.000Z",
  },staff);
  assert.equal(created.status,201);
  assert.equal(created.body.customer,"Phone Booking Guest");
  assert.equal(created.body.serviceIds[0],"CUT");
  assert.equal(created.body.status,"requested");
  const data=JSON.parse(await fs.readFile(dataFile,"utf8"));
  const linked=data.visits.find((visit)=>visit.appointmentId===created.body.id);
  assert.ok(linked);
  assert.equal(linked.customerId,null);
  assert.equal(linked.channel,"appointment");
  assert.equal(linked.assignedBarberId,created.body.barberId);
  assert.ok(data.auditLogs.some((entry)=>entry.resourceId===created.body.id&&entry.actor));

  const foreign=await api("POST","/api/engine/appointments",{
    salonId:"OTHER",customer:"Foreign guest",serviceIds:["CUT"],startAt:"2031-02-03T10:00:00.000Z",
  },staff);
  assert.equal(foreign.status,403);
});

test("customer saved salons persist and remain scoped to the signed-in customer", async () => {
  const firstLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000040", role: "customer",
  }, {});
  const secondLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000041", role: "customer",
  }, {});
  const firstAuth = { authorization: `Bearer ${firstLogin.body.token}` };
  const secondAuth = { authorization: `Bearer ${secondLogin.body.token}` };

  assert.deepEqual((await api("GET", "/api/me/saved-salons", undefined, firstAuth)).body, []);
  assert.equal((await api("GET", "/api/me/saved-salons", undefined, staff)).status, 403);
  assert.equal((await api("PUT", "/api/me/saved-salons/UNKNOWN", undefined, firstAuth)).status, 404);
  assert.equal((await api("PUT", "/api/me/saved-salons/SALON", undefined, firstAuth)).status, 204);
  assert.equal((await api("PUT", "/api/me/saved-salons/SALON", undefined, firstAuth)).status, 204);
  assert.deepEqual((await api("GET", "/api/me/saved-salons", undefined, firstAuth)).body.map((salon) => salon.id), ["SALON"]);
  assert.deepEqual((await api("GET", "/api/me/saved-salons", undefined, secondAuth)).body, []);
  assert.equal((await api("DELETE", "/api/me/saved-salons/SALON", undefined, firstAuth)).status, 204);
  assert.deepEqual((await api("GET", "/api/me/saved-salons", undefined, firstAuth)).body, []);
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

test("customers with the same display name do not block each other's visits",async()=>{
  const firstLogin=await api("POST","/api/auth/dev-login",{phone:"+19990000091",role:"customer"},{});
  const secondLogin=await api("POST","/api/auth/dev-login",{phone:"+19990000092",role:"customer"},{});
  const body={customer:"Ashwin",salonId:"SALON",channel:"walk_in",serviceId:"CUT"};
  const first=await api("POST","/api/engine/visits",body,
    {authorization:`Bearer ${firstLogin.body.token}`});
  assert.equal(first.status,201);
  const second=await api("POST","/api/engine/visits",body,
    {authorization:`Bearer ${secondLogin.body.token}`});
  assert.equal(second.status,201);
  const duplicate=await api("POST","/api/engine/visits",body,
    {authorization:`Bearer ${secondLogin.body.token}`});
  assert.equal(duplicate.status,409);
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
  const secondVisit = await api("POST", "/api/engine/visits", { customer: "H", salonId: "SALON", channel: "walk_in", serviceId: "CUT" });
  const results = await Promise.all([visit, secondVisit].map(item =>
    api("POST", `/api/engine/visits/${item.body.id}/assign`, { barberId: "B1" }, staff)));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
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
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409,409]);
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  const saved = data.visits.find((item) => item.id === visit.body.id);
  assert.ok(["completed", "cancelled"].includes(saved.status));
});

test("arrival and terminal status cannot regress",async()=>{
  const {body}=await api("POST","/api/engine/visits",{customer:"Counter",salonId:"SALON",channel:"walk_in",serviceId:"CUT"});
  const path="/api/engine/visits/"+body.id;
  assert.equal((await api("POST",path+"/on-the-way",{},staff)).status,409);
  assert.equal((await api("PATCH",path+"/status",{status:"cancelled"},staff)).status,200);
  assert.equal((await api("PATCH",path+"/status",{status:"checked_in"},staff)).status,409);
  assert.equal((await api("POST",path+"/services",{serviceIds:["CUT"]},staff)).status,409);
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

test("customers get live queue positions in JSON storage and move up after cancellations", async () => {
  const login = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000088", role: "customer",
  }, {});
  const customerHeaders = { authorization: `Bearer ${login.body.token}` };
  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  const joinedAt = Date.now();
  data.salons.push({ id: "LIVE-SALON", name: "Live Salon", status: "active" });
  data.branches ||= [];
  data.branches.push({
    id: "LIVE-BRANCH", salonId: "LIVE-SALON", name: "Main branch", active: true,
    timezone: "Asia/Kolkata",
  });
  data.services.push({
    id: "LIVE-CUT", salonId: "LIVE-SALON", branchId: "LIVE-BRANCH",
    name: "Cut", active: true, durationMinutes: 30, priceInr: 200,
  });
  data.barbers.push({
    id: "LIVE-BARBER", salonId: "LIVE-SALON", branchId: "LIVE-BRANCH",
    name: "Barber One", active: true,
  }, {
    id: "LIVE-BREAK", salonId: "LIVE-SALON", branchId: "LIVE-BRANCH",
    name: "Barber Two", active: true,
    breaks: [{ start: new Date(joinedAt - 60000).toISOString(),
      end: new Date(joinedAt + 600000).toISOString() }],
  }, {
    id: "LIVE-LEAVE", salonId: "LIVE-SALON", branchId: "LIVE-BRANCH",
    name: "Barber Three", active: true,
    unavailability: [{ start: new Date(joinedAt - 60000).toISOString(),
      end: new Date(joinedAt + 600000).toISOString(), reason: "Personal leave" }],
  });
  data.visits.push(
    { id: "LIVE-SERVING", salonId: "LIVE-SALON", branchId: "LIVE-BRANCH", customerId: "OTHER-1",
      status: "serving", tokenNumber: 7, assignedBarberId: "LIVE-BARBER", serviceIds: ["LIVE-CUT"],
      startedAt: new Date(joinedAt - 600000).toISOString(),
      createdAt: new Date(joinedAt - 180000).toISOString() },
    { id: "LIVE-AHEAD", salonId: "LIVE-SALON", branchId: "LIVE-BRANCH", customerId: "OTHER-2",
      status: "checked_in", tokenNumber: 8, serviceIds: ["LIVE-CUT"], createdAt: new Date(joinedAt - 120000).toISOString() },
    { id: "LIVE-MINE", salonId: "LIVE-SALON", branchId: "LIVE-BRANCH", customerId: login.body.user.id,
      status: "checked_in", tokenNumber: 9, serviceIds: ["LIVE-CUT"], createdAt: new Date(joinedAt - 60000).toISOString() },
  );
  await fs.writeFile(dataFile, JSON.stringify(data, null, 2));
  const path = "/api/engine/salons/LIVE-SALON/live?branchId=LIVE-BRANCH&services=LIVE-CUT";
  const initial = await api("GET", path, undefined, customerHeaders);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.barberCount, 3);
  assert.deepEqual(initial.body.serving.map(item => item.token), [7]);
  assert.equal(initial.body.serving[0].status, "serving");
  assert.equal(initial.body.serving[0].durationMinutes, 30);
  assert.ok(initial.body.serving[0].startedAt);
  assert.deepEqual(initial.body.barbers.map(item=>item.status),["serving","break","leave"]);
  assert.equal(initial.body.barbers[0].token,7);
  assert.equal(initial.body.mine.id, "LIVE-MINE");
  assert.equal(initial.body.mine.ahead, 1);
  assert.equal(initial.body.waiting.length, 2);

  const updated = JSON.parse(await fs.readFile(dataFile, "utf8"));
  updated.visits.find(item => item.id === "LIVE-AHEAD").status = "cancelled";
  await fs.writeFile(dataFile, JSON.stringify(updated, null, 2));
  const afterCancellation = await api("GET", path, undefined, customerHeaders);
  assert.equal(afterCancellation.status, 200);
  assert.equal(afterCancellation.body.mine.ahead, 0);
  assert.deepEqual(afterCancellation.body.waiting.map(item => item.token), [9]);
});

test("public database limits ignore spoofed forwarding headers and exclude health",async t=>{
  const previous=process.env.PUBLIC_READS_PER_MINUTE;
  process.env.PUBLIC_READS_PER_MINUTE="2";
  try {
    const {app:limited}=await import("../server.js?public-budget");
    const listener=limited.listen(0,"127.0.0.1");
    await new Promise(resolve=>listener.once("listening",resolve));
    t.after(()=>listener.close());
    const call=(path,ip)=>fetch("http://127.0.0.1:"+listener.address().port+"/api/"+path,
      {headers:{"x-forwarded-for":ip,"cf-connecting-ip":ip}});
    assert.equal((await fetch("http://127.0.0.1:"+listener.address().port+"/api/auth/dev-login", {
      method:"POST",headers:{"x-forwarded-for":"192.0.2.1"}
    })).status,403);
    assert.equal((await call("salons","192.0.2.1")).status,200);
    assert.equal((await call("services","192.0.2.2")).status,200);
    assert.equal((await call("discovery","192.0.2.3")).status,429);
    assert.equal((await call("health","192.0.2.4")).status,200);
  } finally {
    if(previous===undefined) delete process.env.PUBLIC_READS_PER_MINUTE;
    else process.env.PUBLIC_READS_PER_MINUTE=previous;
  }
});

test("owner can call the next visit after it has been assigned",async()=>{
  const data=JSON.parse(await fs.readFile(dataFile,"utf8"));
  data.visits=data.visits.map(visit=>visit.salonId==="SALON"
    &&["requested","on_the_way","checked_in","waiting","assigned"].includes(visit.status)
    ?{...visit,status:"cancelled"}:visit);
  const visit={
    id:"ASSIGNED-CALL",salonId:"SALON",status:"assigned",assignedBarberId:"B1",
    customer:"Assigned customer",serviceIds:["CUT"],createdAt:new Date().toISOString(),
  };
  data.visits.push(visit);
  await fs.writeFile(dataFile,JSON.stringify(data,null,2));

  const result=await api("POST","/api/engine/salons/SALON/queue/call",{visitId:visit.id},staff);
  assert.equal(result.status,200);
  const saved=JSON.parse(await fs.readFile(dataFile,"utf8")).visits.find(item=>item.id===visit.id);
  assert.ok(saved.calledAt);
});

test("owner can remove a barber after commitments are resolved while preserving history", async () => {
  const created = await api("POST", "/api/barbers", {
    id: "BARBER-LEFT",
    salonId: "SALON",
    name: "Departed barber",
    serviceIds: ["CUT"],
  }, staff);
  assert.equal(created.status, 201);

  const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
  const barber = data.barbers.find(item => item.id === "BARBER-LEFT");
  barber.userId = "FORMER-BARBER-USER";
  data.salonMembers ||= [];
  data.salonMembers.push({ salonId: "SALON", userId: barber.userId, role: "barber" });
  data.appointments.push({
    id: "BARBER-FUTURE-APPOINTMENT",
    salonId: "SALON",
    barberId: barber.id,
    startsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    status: "requested",
  });
  data.visits.push(
    { id: "BARBER-ACTIVE-VISIT", salonId: "SALON", assignedBarberId: barber.id, status: "waiting" },
    { id: "BARBER-HISTORY", salonId: "SALON", assignedBarberId: barber.id, status: "completed" },
  );
  await fs.writeFile(dataFile, JSON.stringify(data, null, 2));

  const customerLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000063", role: "customer",
  }, {});
  assert.equal(customerLogin.status, 200);
  assert.equal((await api("PATCH", "/api/barbers/BARBER-LEFT", { active: false }, {
    authorization: `Bearer ${customerLogin.body.token}`,
  })).status, 403);
  assert.equal((await api("PATCH", "/api/barbers/BARBER-LEFT", { active: false }, staff)).status, 409);

  const afterAppointmentCancellation = JSON.parse(await fs.readFile(dataFile, "utf8"));
  afterAppointmentCancellation.appointments.find(item => item.id === "BARBER-FUTURE-APPOINTMENT").status = "cancelled";
  await fs.writeFile(dataFile, JSON.stringify(afterAppointmentCancellation, null, 2));
  assert.equal((await api("PATCH", "/api/barbers/BARBER-LEFT", { active: false }, staff)).status, 409);

  const afterVisitCompletion = JSON.parse(await fs.readFile(dataFile, "utf8"));
  afterVisitCompletion.visits.find(item => item.id === "BARBER-ACTIVE-VISIT").status = "completed";
  await fs.writeFile(dataFile, JSON.stringify(afterVisitCompletion, null, 2));
  const removed = await api("PATCH", "/api/barbers/BARBER-LEFT", { active: false }, staff);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.active, false);

  const saved = JSON.parse(await fs.readFile(dataFile, "utf8"));
  assert.equal(saved.barbers.find(item => item.id === "BARBER-LEFT").active, false);
  assert.ok(saved.appointments.some(item => item.id === "BARBER-FUTURE-APPOINTMENT" && item.barberId === "BARBER-LEFT"));
  assert.ok(saved.visits.some(item => item.id === "BARBER-HISTORY" && item.assignedBarberId === "BARBER-LEFT"));
  assert.equal(saved.salonMembers.some(item => item.userId === "FORMER-BARBER-USER" && item.role === "barber"), false);
  const publicBarbers = await api("GET", "/api/barbers?salonId=SALON", undefined, {});
  assert.equal(publicBarbers.body.some(item => item.id === "BARBER-LEFT"), false);
});
