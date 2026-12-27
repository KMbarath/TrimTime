import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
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
    users: [],
    salons: [{
      id: "qa-salon",
      name: "[QA] Salon",
      status: "active",
      timezone: "Asia/Kolkata",
      address: "QA address",
      createdAt: "2026-12-20T00:00:00.000Z",
    }],
    services: [{
      id: "qa-service",
      salonId: "qa-salon",
      name: "Haircut",
      duration: 30,
      price: 250,
      active: true,
    }],
    barbers: [{
      id: "qa-barber",
      salonId: "qa-salon",
      name: "QA Barber",
      active: true,
      serviceIds: ["qa-service"],
      schedules: [{ weekday: 1, startsAt: "09:00", endsAt: "17:00" }],
    }],
    visits: [{
      id: "qa-visit",
      salonId: "qa-salon",
      customer: "QA Customer",
      channel: "walk_in",
      status: "checked_in",
      physicalCheckedIn: true,
      serviceIds: ["qa-service"],
      createdAt: "2026-12-20T00:00:00.000Z",
    }],
    appointments: [],
    notifications: [],
    payments: [],
    subscriptions: [],
    reviews: [],
    complaints: [],
    auditLogs: [],
    salonPolicies: [],
    salonMembers: [],
    serviceCategories: [],
    userProfiles: [],
    savedSalons: [],
  }, null, 2));
  ({ app } = await import("../server.js?admin-public-barber-tests"));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (original === null) await fs.unlink(dataFile).catch(() => {});
  else await fs.writeFile(dataFile, original);
});

test("public queue, barber self-service, categories and admin workspace use server authorization", async () => {
  const owner = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000101", role: "owner", salonId: "qa-salon",
  });
  assert.equal(owner.status, 200);

  const token = await api("POST", "/api/me/salons/qa-salon/public-token", {}, owner.body.token);
  assert.equal(token.status, 200);
  assert.ok(token.body.token);
  assert.match(token.body.branchCode, /^TT-[A-F0-9]{8}$/);

  const branchPreview = await api("POST", "/api/public/branch-preview", {
    code: token.body.branchCode,
  });
  assert.equal(branchPreview.status, 200);
  assert.equal(branchPreview.body.locations[0].salonId, "qa-salon");
  assert.equal(branchPreview.body.locations[0].services[0].id, "qa-service");
  assert.equal("queue" in branchPreview.body, false);

  const signedQrPreview = await api("POST", "/api/public/branch-preview", {
    code: `${base}/api/public/queue/${encodeURIComponent(token.body.token)}`,
  });
  assert.equal(signedQrPreview.status, 200);
  assert.equal(signedQrPreview.body.locations[0].salonId, "qa-salon");
  assert.equal("queue" in signedQrPreview.body, false);

  const appLinkPreview = await api("POST", "/api/public/branch-preview", {
    code: `${base}/#/qr?code=${encodeURIComponent(token.body.branchCode)}`,
  });
  assert.equal(appLinkPreview.status, 200);
  assert.equal(appLinkPreview.body.locations[0].salonId, "qa-salon");

  const expiredPayload = Buffer.from(JSON.stringify({
    salonId: "qa-salon",
    branchId: null,
    expiresAt: Date.now() - 1,
  })).toString("base64url");
  const expiredSignature = crypto.createHmac("sha256", process.env.AUTH_TOKEN_SECRET)
    .update(expiredPayload)
    .digest("base64url");
  const expiredQrPreview = await api("POST", "/api/public/branch-preview", {
    code: `${expiredPayload}.${expiredSignature}`,
  });
  assert.equal(expiredQrPreview.status, 400);

  const arbitraryIdPreview = await api("POST", "/api/public/branch-preview", {
    code: "qa-salon",
  });
  assert.equal(arbitraryIdPreview.status, 400);

  const foreignCodePreview = await api("POST", "/api/public/branch-preview", {
    code: "TT-FFFFFFFF",
  });
  assert.equal(foreignCodePreview.status, 404);

  const publicQueue = await api("GET", `/api/public/queue/${encodeURIComponent(token.body.token)}`);
  assert.equal(publicQueue.status, 200);
  assert.equal(publicQueue.body.salonId, "qa-salon");
  assert.equal(publicQueue.body.queue[0].customerInitial, "Q");

  const category = await api("POST", "/api/service-categories", {
    name: "[QA] Category",
  }, owner.body.token);
  assert.equal(category.status, 201);
  assert.equal(category.body.name, "[QA] Category");

  const barberLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000102", role: "barber", salonId: "qa-salon",
  });
  assert.equal(barberLogin.status, 200);

  const barber = await api("GET", "/api/me/barber", undefined, barberLogin.body.token);
  assert.equal(barber.status, 200);
  assert.equal(barber.body.id, "qa-barber");

  const schedule = await api("GET", `/api/engine/barbers/${barber.body.id}/schedule`, undefined, barberLogin.body.token);
  assert.equal(schedule.status, 200);
  assert.equal(schedule.body.length, 1);

  const admin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000103", role: "super_admin",
  });
  assert.equal(admin.status, 200);

  const workspace = await api("GET", "/api/admin/workspace", undefined, admin.body.token);
  assert.equal(workspace.status, 200);
  assert.equal(workspace.body.salons.length, 1);
  assert.equal(workspace.body.users.length, 3);

  const denied = await api("GET", "/api/admin/workspace", undefined, owner.body.token);
  assert.equal(denied.status, 403);
});

test("platform billing controls require a super-admin and PostgreSQL storage", async () => {
  const admin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000104", role: "super_admin",
  });
  const owner = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000105", role: "owner", salonId: "qa-salon",
  });
  assert.equal(admin.status, 200);
  assert.equal(owner.status, 200);

  const settings = await api("GET", "/api/admin/payment-settings", undefined, admin.body.token);
  assert.equal(settings.status, 200);
  assert.equal(settings.body.betaAccessEnabled, false);

  const denied = await api("GET", "/api/admin/payment-settings", undefined, owner.body.token);
  assert.equal(denied.status, 403);

  const unavailable = await api("PATCH", "/api/admin/payment-settings", {
    betaAccessEnabled: true,
  }, admin.body.token);
  assert.equal(unavailable.status, 503);
});
