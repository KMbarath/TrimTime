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
    auditLogs: [], salonPolicies: [], userProfiles: [],
  }, null, 2));
  ({ app } = await import("../server.js?customer-profile-tests"));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (original === null) await fs.unlink(dataFile).catch(() => {});
  else await fs.writeFile(dataFile, original);
});

test("customers can read and update only their own profile display name", async () => {
  const customer = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000081", role: "customer",
  });
  assert.equal(customer.status, 200);

  const initial = await api("GET", "/api/me/profile", undefined, customer.body.token);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.displayName, null);

  const invalid = await api("PATCH", "/api/me/profile", { displayName: "   " }, customer.body.token);
  assert.equal(invalid.status, 400);

  const updated = await api("PATCH", "/api/me/profile", { displayName: "  Arun Kumar  " }, customer.body.token);
  assert.equal(updated.status, 200);
  assert.equal(updated.body.displayName, "Arun Kumar");

  const persisted = await api("GET", "/api/me/profile", undefined, customer.body.token);
  assert.equal(persisted.body.displayName, "Arun Kumar");

  const email = await api("PATCH", "/api/me/profile", {
    email: "Arun.Kumar@example.com",
  }, customer.body.token);
  assert.equal(email.status, 200);
  assert.equal(email.body.email, "arun.kumar@example.com");
  assert.equal((await api("GET", "/api/me/profile", undefined, customer.body.token)).body.email,
    "arun.kumar@example.com");
  assert.equal((await api("PATCH", "/api/me/profile", {
    email: "not-an-email",
  }, customer.body.token)).status, 400);

  const otherCustomer = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000083", role: "customer",
  });
  assert.equal((await api("PATCH", "/api/me/profile", {
    email: "arun.kumar@example.com",
  }, otherCustomer.body.token)).status, 409);

  const preferences = await api("PATCH", "/api/me/profile", {
    locale: "ta",
    notificationPreferences: {
      bookingUpdates: false,
      queueUpdates: true,
      promotions: true,
    },
  }, customer.body.token);
  assert.equal(preferences.status, 200);
  assert.equal(preferences.body.locale, "ta");
  assert.deepEqual(preferences.body.notificationPreferences, {
    bookingUpdates: false,
    queueUpdates: true,
    promotions: true,
  });

  const deletion = await api("POST", "/api/me/account-deletion-request", {
    confirmed: true,
    details: "Please review my account for deletion.",
  }, customer.body.token);
  assert.equal(deletion.status, 201);
  assert.equal(deletion.body.status, "open");

  const admin = await jsonAdminFixture(dataFile,"+19990000082");
  assert.equal(admin.status, 200);
  assert.equal((await api("GET", "/api/me/profile", undefined, admin.body.token)).status, 403);
});
