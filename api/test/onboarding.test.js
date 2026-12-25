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
    auditLogs: [], salonPolicies: [], ownerApplications: [], salonMembers: [],
    branches: [], serviceCategories: [], userProfiles: [], savedSalons: [],
  }, null, 2));
  ({ app } = await import("../server.js?onboarding-tests"));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (original === null) await fs.unlink(dataFile).catch(() => {});
  else await fs.writeFile(dataFile, original);
});

test("owner application is customer-submitted and only super-admin approval creates owner access", async () => {
  const customer = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000201", role: "customer",
  });
  assert.equal(customer.status, 200);

  const application = {
    salonName: "[QA] Owner Application",
    category: "Unisex salon",
    address: "QA Street",
    locality: "QA Locality",
    city: "QA City",
    pinCode: "600001",
    businessPhone: "+919999999999",
    businessEmail: "owner@example.test",
    contactName: "QA Owner",
    latitude: 12.97,
    longitude: 77.59,
    photoUrls: ["https://example.test/salon.jpg"],
    ownerTermsAccepted: true,
    ownerTermsAcceptedAt: "2026-12-25T17:24:00.000Z",
    ownerTermsVersion: "owner-2026-12-25",
  };
  const missingOwnerTerms = await api("POST", "/api/onboarding/applications",
    { ...application, ownerTermsAccepted: false }, customer.body.token);
  assert.equal(missingOwnerTerms.status, 400);
  const missingBusinessPhone = await api("POST", "/api/onboarding/applications",
    { ...application, businessPhone: "" }, customer.body.token);
  assert.equal(missingBusinessPhone.status, 400);
  const missingContact = await api("POST", "/api/onboarding/applications",
    { ...application, contactName: "" }, customer.body.token);
  assert.equal(missingContact.status, 400);
  const invalidCoordinates = await api("POST", "/api/onboarding/applications",
    { ...application, latitude: 91 }, customer.body.token);
  assert.equal(invalidCoordinates.status, 400);
  const submitted = await api("POST", "/api/onboarding/applications", application, customer.body.token);
  assert.equal(submitted.status, 201);
  assert.equal(submitted.body.status, "pending");
  assert.equal(submitted.body.salonName, application.salonName);

  const customerCannotApprove = await api(
    "PATCH",
    `/api/admin/onboarding/applications/${submitted.body.id}/status`,
    { status: "approved" },
    customer.body.token,
  );
  assert.equal(customerCannotApprove.status, 403);

  const admin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000202", role: "super_admin",
  });
  assert.equal(admin.status, 200);

  const reviewPath = `/api/admin/onboarding/applications/${submitted.body.id}/status`;
  const correction = await api("PATCH", reviewPath, {
    status: "correction_requested", reviewNotes: "Please correct the street address.",
  }, admin.body.token);
  assert.equal(correction.status, 200);
  const current = await api("GET", "/api/me/onboarding/application", undefined, customer.body.token);
  assert.equal(current.body.reviewNotes, "Please correct the street address.");
  assert.equal(current.body.status, "correction_requested");
  assert.ok(!current.body.salonId);
  const revised = await api("POST", "/api/onboarding/applications", {
    ...application, address: "Corrected QA Street",
  }, customer.body.token);
  assert.equal(revised.status, 201);
  assert.equal(revised.body.id, submitted.body.id);
  assert.equal(revised.body.status, "pending");
  assert.equal(revised.body.reviewNotes, null);
  const duplicate = await api("POST", "/api/onboarding/applications", application, customer.body.token);
  assert.equal(duplicate.status, 409);

  const approved = await api(
    "PATCH",
    `/api/admin/onboarding/applications/${submitted.body.id}/status`,
    { status: "approved" },
    admin.body.token,
  );
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, "approved");
  assert.ok(approved.body.salonId);
  const repeat = await api("PATCH", reviewPath, { status: "approved" }, admin.body.token);
  assert.equal(repeat.status, 409);

  const owner = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000201", role: "owner", salonId: approved.body.salonId,
  });
  assert.equal(owner.status, 200);
  assert.equal(owner.body.user.role, "owner");
});
