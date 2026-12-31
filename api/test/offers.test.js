import {jsonAdminFixture} from "./admin-fixture.js";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const dataFile = path.join(process.cwd(), "data", "trimtime.json");
let original;
let app;
let server;
let base;
let ownerToken;
let otherOwnerToken;
let customerToken;

async function api(method, url, body, token) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  process.env.NODE_ENV = "test";
  process.env.TRIMTIME_STORAGE = "json";
  process.env.TRIMTIME_DEV_AUTH = "true";
  process.env.AUTH_TOKEN_SECRET = "trimtime-test-auth-secret-32-bytes-minimum";
  try { original = await fs.readFile(dataFile, "utf8"); } catch { original = null; }
  await fs.mkdir(path.dirname(dataFile), { recursive: true });
  await fs.writeFile(dataFile, JSON.stringify({
    users: [], salons: [], services: [], barbers: [], visits: [], appointments: [],
    notifications: [], payments: [], subscriptions: [], reviews: [], complaints: [],
    auditLogs: [], salonPolicies: [], userProfiles: [], salonMembers: [],
  }, null, 2));
  const fixture = JSON.parse(await fs.readFile(dataFile, "utf8"));
  fixture.salons.push({ id: "SALON-OFFER", name: "Offer Salon", status: "active" });
  fixture.services.push(
    { id: "CUT", salonId: "SALON-OFFER", name: "Haircut", priceInr: 300, active: true },
    { id: "BEARD", salonId: "SALON-OFFER", name: "Beard trim", priceInr: 200, active: true },
    { id: "OTHER", salonId: "SALON-OFFER", name: "Shave", priceInr: 100, active: true },
  );
  fixture.barbers.push({
    id: "BARBER-OFFER", salonId: "SALON-OFFER", name: "Offer Barber",
    serviceIds: ["CUT", "BEARD", "OTHER"], active: true,
  });
  fixture.schedules = Array.from({ length: 7 }, (_unused, weekday) => ({
    barberId: "BARBER-OFFER", weekday, start: "00:00", end: "23:59",
  }));
  await fs.writeFile(dataFile, JSON.stringify(fixture, null, 2));
  ({ app } = await import("../server.js?combo-offer-tests"));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  const owner = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000901", role: "owner", salonId: "SALON-OFFER",
  });
  const otherOwner = await jsonAdminFixture(dataFile,"+19990000902");
  const customer = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000903", role: "customer",
  });
  ownerToken = owner.body.token;
  otherOwnerToken = otherOwner.body.token;
  customerToken = customer.body.token;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (original === null) await fs.unlink(dataFile).catch(() => {});
  else await fs.writeFile(dataFile, original);
});

test("owners can create discounted service combos and customers only see valid active offers", async () => {
  const oneService = await api("POST", "/api/offers", {
    salonId: "SALON-OFFER", name: "Cut combo", category: "Hair", serviceIds: ["CUT"],
    offerPriceInr: 400,
  }, ownerToken);
  assert.equal(oneService.status, 400);

  const noDiscount = await api("POST", "/api/offers", {
    salonId: "SALON-OFFER", name: "Cut combo", category: "Hair", serviceIds: ["CUT", "BEARD"],
    offerPriceInr: 500,
  }, ownerToken);
  assert.equal(noDiscount.status, 400);

  const created = await api("POST", "/api/offers", {
    salonId: "SALON-OFFER", name: "Fresh look", category: "Hair & beard",
    serviceIds: ["CUT", "BEARD"], offerPriceInr: 420,
  }, ownerToken);
  assert.equal(created.status, 201);
  assert.equal(created.body.offerPriceInr, 420);

  const visible = await api("GET", "/api/offers");
  assert.equal(visible.status, 200);
  assert.equal(visible.body.length, 1);
  assert.equal(visible.body[0].salonName, "Offer Salon");

  const date = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const slots = await api("GET",
    `/api/availability?salonId=SALON-OFFER&serviceIds=CUT%2CBEARD&date=${date}`, undefined, customerToken);
  assert.ok(slots.body.slots.length > 0);
  const booked = await api("POST", "/api/appointments", {
    customer: "Offer Customer", salonId: "SALON-OFFER", serviceIds: ["CUT", "BEARD"],
    offerId: created.body.id, startAt: slots.body.slots[0].startAt,
  }, customerToken);
  assert.equal(booked.status, 201);
  assert.equal(booked.body.offerPriceInr, 420);
  assert.equal(booked.body.offerSnapshot.regularPriceInr, 500);
  const persisted = JSON.parse(await fs.readFile(dataFile, "utf8"));
  assert.equal(persisted.visits[0].offerPriceInr, 420);

  const paused = await api("PATCH", `/api/offers/${created.body.id}`, {
    ...created.body, active: false,
  }, ownerToken);
  assert.equal(paused.status, 200);
  assert.equal((await api("GET", "/api/offers", undefined, customerToken)).body.length, 0);
  assert.equal((await api("GET", "/api/offers", undefined, ownerToken)).body[0].active, false);

  const forbidden = await api("PATCH", `/api/offers/${created.body.id}`, {
    ...created.body, active: true,
  }, otherOwnerToken);
  assert.equal(forbidden.status, 403);
});
