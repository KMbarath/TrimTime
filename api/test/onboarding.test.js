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

async function api(method, url, body, token, extraHeaders = {}) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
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

  const admin = await jsonAdminFixture(dataFile,"+19990000202");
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

  const ownerSalons = await api("GET", "/api/me/salons", undefined, customer.body.token);
  assert.equal(ownerSalons.status, 200);
  assert.ok(ownerSalons.body.some((salon) => salon.id === approved.body.salonId));
  const approvedSalon = ownerSalons.body.find((salon) => salon.id === approved.body.salonId);
  assert.equal(approvedSalon.businessPhone, application.businessPhone);
  assert.equal(approvedSalon.businessEmail, application.businessEmail);
});

test("self-service salon setup persists owner access, preserves pending applications, and activates only when ready", async () => {
  const customer = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000203", role: "customer",
  });
  assert.equal(customer.status, 200);

  const application = await api("POST", "/api/onboarding/applications", {
    salonName: "[QA] Preserved Application",
    category: "Unisex salon",
    address: "Old Street",
    locality: "Old Locality",
    city: "QA City",
    pinCode: "600001",
    businessPhone: "+919999999998",
    businessEmail: "pending@example.test",
    contactName: "QA Owner",
    latitude: 12.97,
    longitude: 77.59,
    photoUrls: [],
    ownerTermsAccepted: true,
    ownerTermsAcceptedAt: "2026-12-25T17:24:00.000Z",
    ownerTermsVersion: "owner-2026-12-25",
  }, customer.body.token);
  assert.equal(application.status, 201);

  const setup = {
    ownerTermsAccepted: true, ownerTermsVersion: "owner-2026-12-25",
    name: "[QA] Self Service Salon",
    address: "12 New Street, New Locality, QA City, 600002",
    locality: "New Locality",
    city: "QA City",
    pinCode: "600002",
    latitude: 12.98,
    longitude: 77.60,
  };
  for (const invalid of [{ ownerTermsAccepted: undefined }, { ownerTermsAccepted: false },
    { ownerTermsAccepted: "true" }, { ownerTermsVersion: "old" }]) {
    const rejected = await api("POST", "/api/me/salons", { ...setup, ...invalid }, customer.body.token);
    assert.equal(rejected.status, 400);
  }
  const [first, concurrent] = await Promise.all([
    api("POST", "/api/me/salons", setup, customer.body.token),
    api("POST", "/api/me/salons", setup, customer.body.token),
  ]);
  assert.deepEqual([first.status, concurrent.status].sort(), [200, 201]);
  const created = first.status === 201 ? first.body : concurrent.body;
  const reused = first.status === 200 ? first.body : concurrent.body;
  assert.equal(created.created, true);
  assert.equal(reused.created, false);
  assert.equal(reused.salon.id, created.salon.id);
  assert.equal(reused.branch.id, created.branch.id);
  assert.equal(created.salon.status, "pending");
  assert.equal(created.branch.address, setup.address);

  const unauthenticated = await api("POST", "/api/me/salons", setup);
  assert.equal(unauthenticated.status, 401);
  const invalidLocation = await api("POST", "/api/me/salons", {
    ...setup, latitude: 91,
  }, customer.body.token);
  assert.equal(invalidLocation.status, 400);

  const customerIdentity = await api("GET", "/api/auth/me", undefined, customer.body.token);
  assert.equal(customerIdentity.body.role, "customer");
  const ownerIdentity = await api("GET", "/api/auth/me", undefined, customer.body.token, {
    "X-TrimTime-Workspace": "owner",
  });
  assert.equal(ownerIdentity.body.role, "owner");
  const ownerSalons = await api("GET", "/api/me/salons", undefined, customer.body.token, {
    "X-TrimTime-Workspace": "owner",
  });
  assert.equal(ownerSalons.status, 200);
  assert.equal(ownerSalons.body[0].id, created.salon.id);
  assert.equal(ownerSalons.body[0].membershipRole, "owner");
  assert.equal(ownerSalons.body[0].status, "pending");

  const updatedProfile = await api("PATCH", `/api/me/salons/${created.salon.id}/profile`, {
    name: "  Refreshed Salon Name  ",
    description: "Careful cuts and everyday grooming.",
    businessPhone: "+919876543210",
    businessEmail: "  CONTACT@EXAMPLE.TEST ",
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" });
  assert.equal(updatedProfile.status, 200);
  assert.equal(updatedProfile.body.name, "Refreshed Salon Name");
  assert.equal(updatedProfile.body.description, "Careful cuts and everyday grooming.");
  assert.equal(updatedProfile.body.businessPhone, "+919876543210");
  assert.equal(updatedProfile.body.businessEmail, "contact@example.test");
  assert.equal((await api("PATCH", `/api/me/salons/${created.salon.id}/profile`, {
    name: "x", description: "",
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" })).status, 400);
  assert.equal((await api("PATCH", `/api/me/salons/${created.salon.id}/profile`, {
    name: "Valid Name", description: "x".repeat(301),
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" })).status, 400);
  assert.equal((await api("PATCH", `/api/me/salons/${created.salon.id}/profile`, {
    name: "Valid Name", businessPhone: "not a phone",
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" })).status, 400);
  assert.equal((await api("PATCH", `/api/me/salons/${created.salon.id}/profile`, {
    name: "Valid Name", businessEmail: "not-an-email",
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" })).status, 400);
  const clearedContact = await api("PATCH", `/api/me/salons/${created.salon.id}/profile`, {
    name: "Refreshed Salon Name", businessPhone: "", businessEmail: "",
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" });
  assert.equal(clearedContact.status, 200);
  assert.equal(clearedContact.body.businessPhone, null);
  assert.equal(clearedContact.body.businessEmail, null);
  const restoredContact = await api("PATCH", `/api/me/salons/${created.salon.id}/profile`, {
    name: "Refreshed Salon Name",
    businessPhone: "+919876543210",
    businessEmail: "contact@example.test",
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" });
  assert.equal(restoredContact.status, 200);
  const outsider = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000998", role: "customer",
  });
  assert.equal((await api("PATCH", `/api/me/salons/${created.salon.id}/profile`, {
    name: "Unauthorized Name", description: "",
  }, outsider.body.token, { "X-TrimTime-Workspace": "owner" })).status, 403);
  const reauthenticated = await api("POST", "/api/auth/dev-login", {
    phone: customer.body.user.phone, role: "customer",
  });
  const persistedProfile = await api("GET", "/api/me/salons", undefined, reauthenticated.body.token, {
    "X-TrimTime-Workspace": "owner",
  });
  assert.equal(persistedProfile.body.find(item => item.id === created.salon.id).name, "Refreshed Salon Name");
  assert.equal(persistedProfile.body.find(item => item.id === created.salon.id).description,
    "Careful cuts and everyday grooming.");
  assert.equal(persistedProfile.body.find(item => item.id === created.salon.id).businessPhone, "+919876543210");
  assert.equal(persistedProfile.body.find(item => item.id === created.salon.id).businessEmail, "contact@example.test");
  const salonListing = await api("GET", `/api/salons?salonId=${created.salon.id}`, undefined,
    reauthenticated.body.token, { "X-TrimTime-Workspace": "owner" });
  assert.equal(salonListing.status, 200);
  assert.equal(Object.hasOwn(salonListing.body[0], "businessPhone"), false);
  assert.equal(Object.hasOwn(salonListing.body[0], "businessEmail"), false);

  const forbiddenLocationUpdate = await api("PATCH", `/api/me/salons/${created.salon.id}/location`, {
    latitude: 12.98, longitude: 77.60, branchId: created.branch.id,
  }, customer.body.token);
  assert.equal(forbiddenLocationUpdate.status, 403);
  const service = await api("POST", "/api/services", {
    salonId: created.salon.id, branchId: created.branch.id,
    name: "Cut", duration: 30, price: 300,
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" });
  assert.equal(service.status, 201);
  const duplicateService=await api("POST","/api/services",{
    salonId:created.salon.id,branchId:created.branch.id,name:"  cUT ",duration:15,price:25,
  },customer.body.token,{"X-TrimTime-Workspace":"owner"});
  assert.equal(duplicateService.status,409);
  const barber = await api("POST", "/api/barbers", {
    salonId: created.salon.id, branchId: created.branch.id, name: "QA Barber",
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" });
  assert.equal(barber.status, 201);
  const hours = await api("PUT", `/api/me/salons/${created.salon.id}/branches/${created.branch.id}/working-hours`, {
    hours: [{ weekday: 1, opensAt: "09:00", closesAt: "18:00" }],
  }, customer.body.token, { "X-TrimTime-Workspace": "owner" });
  assert.equal(hours.status, 200);

  const admin = await jsonAdminFixture(dataFile,"+19990000204");
  assert.equal(admin.status, 200);
  const adminWorkspace = await api("GET", "/api/admin/workspace", undefined, admin.body.token);
  assert.equal(adminWorkspace.status, 200);
  assert.ok(adminWorkspace.body.salons.some((salon) => salon.id === created.salon.id));
  assert.ok(adminWorkspace.body.ownerApplications.some((item) =>
    item.id === application.body.id && item.status === "pending"));
  const adminIdentity = await api("GET", "/api/auth/me", undefined, admin.body.token, {
    "X-TrimTime-Workspace": "owner",
  });
  assert.equal(adminIdentity.body.role, "super_admin");

  const ownerApi=(method,path,body)=>api(method,path,body,customer.body.token,{"X-TrimTime-Workspace":"owner"});
  const alerts=await ownerApi("GET","/api/notifications");
  const createdAlerts=alerts.body.filter(n=>n.type==="salon_created"&&n.salonId===created.salon.id);
  assert.equal(createdAlerts.length,1);
  const readPath="/api/notifications/"+createdAlerts[0].id+"/read";
  assert.equal((await api("PATCH",readPath,{},admin.body.token)).status,404);
  assert.ok((await ownerApi("PATCH",readPath,{})).body.readAt);
  const support="/api/me/salons/"+created.salon.id+"/support";
  assert.equal((await api("GET",support,undefined,customer.body.token)).status,403);
  assert.equal((await ownerApi("POST",support,{subject:"   ",details:"short"})).status,400);
  const ticket=await ownerApi("POST",support,{subject:"Queue",details:"Check the token display"});
  assert.equal(ticket.status,201);
  for (const notify of [false,true]){
    const reply=await api("POST","/api/admin/complaints/"+ticket.body.id+"/actions",
      {action:"reply",notify,reason:notify?"Display checked":"Internal note"},admin.body.token);
    assert.equal(reply.status,200);
  }
  const cases=await ownerApi("GET",support);
  assert.deepEqual(cases.body.find(c=>c.id===ticket.body.id).replies,["Display checked"]);
  const loggedOut = await api("POST", "/api/auth/logout", {}, customer.body.token);
  assert.equal(loggedOut.status, 204);
  const reLogin = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000203", role: "customer",
  });
  assert.equal(reLogin.status, 200);
  assert.equal(reLogin.body.user.id, customer.body.user.id);
  const afterLogin = await api("GET", "/api/me/salons", undefined, reLogin.body.token, {
    "X-TrimTime-Workspace": "owner",
  });
  assert.equal(afterLogin.body[0].id, created.salon.id);
  assert.equal(afterLogin.body[0].status, "active");
  const preservedApplication = await api(
    "GET", "/api/me/onboarding/application", undefined, reLogin.body.token,
  );
  assert.equal(preservedApplication.body.id, application.body.id);
  assert.equal(preservedApplication.body.status, "pending");

  const isolatedCustomer = await api("POST", "/api/auth/dev-login", {
    phone: "+19990000205", role: "customer",
  });
  const isolatedSalons = await api("GET", "/api/me/salons", undefined, isolatedCustomer.body.token);
  assert.deepEqual(isolatedSalons.body, []);
  const foreignSalonMutation = await api("POST", "/api/services", {
    salonId: created.salon.id, name: "Forbidden Cut", duration: 30,
  }, isolatedCustomer.body.token);
  assert.equal(foreignSalonMutation.status, 403);
});
