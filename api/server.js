import {processImage} from "./image-store.js";
import { reconcile, reconcileSalon } from "./appointment-lifecycle.js";
import {plan} from "./queue-plan.js";
import {jsonCapacity,checkJsonVisit} from "./capacity.js";
import {validateTransition,validateAssignment} from "./scheduling.js";
import express from "express";
import { isIP } from "node:net";
import cors from "cors";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import Razorpay from "razorpay";
import { createRepositories } from "./repositories/index.js";
import { createPgScheduling } from "./pg-scheduling.js";
import { normalizePhone,createAuthService } from "./auth.js";
import { validateRuntimeConfig } from "./config.js";
import { createPaymentService, paymentRuntimeConfig } from "./payments.js";
import {
  buildJsonDiscoveryLocations,
  normalizeDiscoveryFilters,
  pageDiscoveryLocations,
  validateCoordinates
} from "./discovery.js";
import { buildJsonAppointmentAvailability, localDateAt } from "./appointment-availability.js";
import {
  ACTIVE_VISIT_STATUSES,
  TERMINAL_VISIT_STATUSES,
  assert,
  normalizePolicy,
  hasSkill,
  activeVisitFor,
  barberIsUnavailable,
  barberHasConflict,
  visitDuration,
  waitingEstimate,
  sortedQueue,
  audit,
} from "./scheduling.js";

import { limitUpload,localPhotos, privateBucket, photoRoutes } from "./photos.js";
const app = express();
app.use("/api/webhooks/razorpay", express.raw({
  type: "application/json",
  limit: "1mb",
  inflate: false,
}));
app.use(express.json({ limit: "1mb" }));

const runtimeConfig = validateRuntimeConfig(process.env);
const {
  postgresMode, developmentEnvironment, devAuth, includeDemoSalons,
  databaseUrl, authSecret, allowedOrigins
} = runtimeConfig;
const secureCookies = !developmentEnvironment;

function createPublicQueueToken(salonId, branchId = null) {
  const payload = Buffer.from(JSON.stringify({
    salonId,
    branchId,
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", authSecret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function verifyPublicQueueToken(token) {
  const [payload, signature, ...extra] = String(token || "").split(".");
  if (!payload || !signature || extra.length) throw new Error("Invalid public queue token");
  const expected = crypto.createHmac("sha256", authSecret).update(payload).digest("base64url");
  const validSignature = signature.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  if (!validSignature) throw new Error("Invalid public queue token");
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw new Error("Invalid public queue token");
  }
  if (!decoded?.salonId || !decoded?.expiresAt || decoded.expiresAt < Date.now()) {
    throw new Error("Public queue token has expired");
  }
  return decoded;
}

function createPublicBranchCode(salonId, branchId = null) {
  const identifier = branchId || salonId;
  const suffix = crypto.createHmac("sha256", authSecret)
    .update(`trimtime-public-branch:${identifier}`)
    .digest("hex")
    .slice(0, 8)
    .toUpperCase();
  return `TT-${suffix}`;
}

function publicBranchLocation(location) {
  return {
    salonId: location.salonId,
    branchId: location.branchId || null,
    branchCode: createPublicBranchCode(location.salonId, location.branchId || null),
    name: location.name,
    branchName: location.branchName || location.name,
    address: location.address || "",
    locality: location.locality || "",
    city: location.city || "",
    services: (location.services || []).map((service) => ({
      id: service.id,
      name: service.name,
      price: service.price,
      duration: service.duration,
    })),
  };
}

async function publicDiscoveryLocations() {
  if (postgresMode) {
    return apiRows((await pgRepositories.discovery.list()).rows);
  }
  return buildJsonDiscoveryLocations(await readData());
}

const pgRepositories = postgresMode ? createRepositories(databaseUrl) : null;
const pgScheduling = postgresMode ? createPgScheduling(databaseUrl) : null;
let pendingLifecycle;
function refreshLifecycle() {
  pendingLifecycle ??= reconcile(pgRepositories.pool).finally(()=>{pendingLifecycle=null});
  return pendingLifecycle;
}
function sweepAppointments() {
  refreshLifecycle().catch(()=>console.error("Appointment reconciliation failed"));
}
const lifecycleTimer = postgresMode && process.env.NODE_ENV!=="test"
  ? setInterval(sweepAppointments,30000).unref() : null;
if (lifecycleTimer) sweepAppointments();

const paymentConfig = paymentRuntimeConfig(process.env);
const razorpayClient = paymentConfig.enabled
  ? new Razorpay({ key_id: paymentConfig.keyId, key_secret: paymentConfig.keySecret })
  : null;
const paymentService = postgresMode
  ? createPaymentService({
    pool: pgRepositories.pool,
    appointments: pgRepositories.appointments,
    razorpay: razorpayClient,
    config: paymentConfig,
  })
  : null;
const paymentExpiryTimer = paymentConfig.enabled && paymentService
  ? setInterval(() => {
    paymentService.expireReservations().catch((error) => {
      console.error("payment_reservation_expiry_failed", {
        code: /^[A-Za-z0-9_-]{1,64}$/.test(error?.code || "") ? error.code : "unknown",
      });
    });
  }, 60_000).unref()
  : null;

const dataDir = path.join(process.cwd(), "data");
const dataFile = path.join(dataDir, "trimtime.json");
const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const collections = ["users", "salons", "services", "barbers", "visits", "appointments", "notifications", "payments", "subscriptions", "reviews", "complaints", "auditLogs", "salonPolicies", "ownerApplications"];
const dataCollections = [...collections, "salonMembers", "authSessions", "otpVerifications", "branches", "serviceCategories", "offers", "userProfiles", "savedSalons", "salonWorkingHours", "platformSettings", "supportCaseEvents"];
const camelKey = (key) => key.replace(/_([a-z])/g, (_match, letter) => letter.toUpperCase());
function apiRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const mapped=Object.fromEntries(Object.entries(row).map(([key,value])=>[camelKey(key),value]));
  delete mapped.contactPhone;
  delete mapped.avatar;
  if (mapped.customerName !== undefined) mapped.customer=mapped.customerName;
  if (mapped.durationMinutes !== undefined) mapped.duration=mapped.durationMinutes;
  if (mapped.durationMinutes !== undefined && typeof mapped.durationMinutes==="string") mapped.durationMinutes=Number(mapped.durationMinutes);
  if (mapped.duration !== undefined && typeof mapped.duration==="string") mapped.duration=Number(mapped.duration);
  if (mapped.priceInr !== undefined) mapped.priceInr=typeof mapped.priceInr==="string"?Number(mapped.priceInr):mapped.priceInr;
  if (mapped.priceInr !== undefined) mapped.price=mapped.priceInr;
  if (mapped.offerPriceInr !== undefined) mapped.offerPriceInr=Number(mapped.offerPriceInr);
  if (mapped.price !== undefined && typeof mapped.price==="string") mapped.price=Number(mapped.price);
  if (mapped.amountInr !== undefined) {
    mapped.amountInr=typeof mapped.amountInr==="string"?Number(mapped.amountInr):mapped.amountInr;
    mapped.amount=mapped.amountInr;
  }
  if (mapped.paymentMethod !== undefined) mapped.method=mapped.paymentMethod;
  if (mapped.startsAt !== undefined) mapped.startAt=mapped.startsAt;
  return mapped;
}
function sameVisitCustomer(visit, customerId, customerName) {
  const existingId=visit.customerId||visit.customer_id||null;
  if(customerId)return existingId===customerId;
  return !existingId&&(visit.customer||visit.customerName||visit.customer_name)===customerName;
}
const apiRows = (rows) => rows.map(apiRow);

async function staffDetails(body){
  const contactPhone=body.contactPhone==null?null:normalizePhone(body.contactPhone);
  let avatar=null;
  if(body.avatar){
    assert(typeof body.avatar==="string"&&/^data:image\/(webp|png);base64,/.test(body.avatar),"Invalid barber photo",400);
    const image=await processImage(Buffer.from(body.avatar.split(",")[1],"base64"),true,150000);
    avatar=postgresMode?image:"data:image/webp;base64,"+image.data.toString("base64");
  }
  const useBusinessHours=body.useBusinessHours===true;
  const schedules=useBusinessHours?[]:normalizeWeeklySchedule(body.schedules??[]);
  if(body.useBusinessHours===false)assert(schedules.length,"Select at least one working day",400);
  return {contactPhone,avatar,useBusinessHours,schedules};
}
function normalizeWeeklySchedule(input) {
  assert(Array.isArray(input), "schedules must be an array", 400);
  const periods=input.map((entry)=>{
    const weekday=Number(entry.weekday);
    const startsAt=String(entry.startsAt||entry.start||"");
    const endsAt=String(entry.endsAt||entry.end||"");
    assert(Number.isInteger(weekday)&&weekday>=0&&weekday<=6,"weekday must be between 0 and 6",400);
    assert(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(startsAt)
      && /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(endsAt)
      && startsAt!==endsAt,"Schedule periods require different start and end times",400);
    return {weekday,startsAt,endsAt};
  }).sort((left,right)=>left.weekday-right.weekday||left.startsAt.localeCompare(right.startsAt));
  const seconds = t => t.split(":").reduce((sum,n,i)=>sum+Number(n)*[3600,60,1][i],0);
  const spans=periods.map(p=>{
    const start=seconds(p.startsAt),end=seconds(p.endsAt);
    assert(start!==end,"Schedule cannot be empty",400);
    return [p.weekday*86400+start,(p.weekday+Number(end<start))*86400+end];
  });
  for (const [i,span] of spans.entries()) {
    const next=spans[(i+1)%spans.length][0]+(i===spans.length-1?604800:0);
    assert(span[1]<=next,"Schedule periods may not overlap",400);
  }
  return periods;
}

function normalizeBranchInput(input, { partial = false } = {}) {
  assert(input && typeof input === "object" && !Array.isArray(input), "Branch changes must be an object", 400);
  const branch = {};
  if (!partial || Object.hasOwn(input, "name")) {
    assert(typeof input.name === "string" && input.name.trim(), "Branch name is required", 400);
    branch.name = input.name.trim();
  }
  for (const field of ["address", "locality", "city", "pinCode"]) {
    if (Object.hasOwn(input, field)) {
      assert(input[field] === null || typeof input[field] === "string", `${field} must be a string`, 400);
      branch[field] = input[field]?.trim() || null;
    }
  }
  assert(!partial || !Object.hasOwn(input, "timezone"), "Branch timezone cannot be changed after creation", 400);
  if (!partial || Object.hasOwn(input, "timezone")) {
    const timezone = String(input.timezone || "Asia/Kolkata").trim();
    try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); }
    catch { assert(false, "Branch timezone is invalid", 400); }
    branch.timezone = timezone;
  }
  if (Object.hasOwn(input, "latitude") || Object.hasOwn(input, "longitude")) {
    const coordinates = validateCoordinates(input.latitude, input.longitude);
    branch.latitude = coordinates?.latitude ?? null;
    branch.longitude = coordinates?.longitude ?? null;
  }
  assert(Object.keys(branch).length > 0, "At least one branch field must be provided", 400);
  return branch;
}

function normalizeSalonWorkingHours(input) {
  assert(Array.isArray(input), "hours must be an array", 400);
  assert(input.every((period) => period && typeof period === "object" && !Array.isArray(period)),
    "Each working-hours entry must be an object", 400);
  assert(input.every((period) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(period.opensAt || ""))
    && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(period.closesAt || ""))),
  "Opening hours must use HH:MM times", 400);
  const periods = normalizeWeeklySchedule(input.map((period) => ({
    weekday: period.weekday,
    startsAt: period.opensAt,
    endsAt: period.closesAt,
  })));
  return periods.map(({ weekday, startsAt, endsAt }) => ({
    weekday,
    opensAt: startsAt,
    closesAt: endsAt,
  }));
}

function assertJsonBranchOwner(data, userId, salonId, branchId = null, { create = false } = {}) {
  const membership = (data.salonMembers || []).find((item) =>
    item.salonId === salonId && item.userId === userId && item.role === "owner");
  assert(membership, "Forbidden for salon", 403);
  const membershipBranchId = membership.branchId || null;
  if (create) assert(!membershipBranchId, "Forbidden for branch", 403);
  else if (membershipBranchId) assert(membershipBranchId === branchId, "Forbidden for branch", 403);
}

function captureServiceTerms(data,row,prior=row.serviceSnapshot||[]){
  const ids=row.serviceIds||[row.serviceId];
  row.serviceSnapshot=ids.flatMap(id=>{
    const previous=prior.find(s=>s.id===id);
    if(previous)return [previous];
    const s=data.services.find(x=>x.id===id&&x.salonId===row.salonId);
    return s?[{id,name:s.name,priceInr:Number(s.priceInr??s.price??0),durationMinutes:Number(s.durationMinutes??s.duration??30)}]:[];
  });
}
function normalizeServiceUpdate(input) {
  assert(input&&typeof input==="object"&&!Array.isArray(input),"Service changes must be an object",400);
  const updates={};
  if (Object.hasOwn(input,"name")) {
    assert(typeof input.name==="string"&&input.name.trim(),"Service name cannot be empty",400);
    updates.name=input.name.trim();
  }
  if(Object.hasOwn(input,"description")){
    assert(typeof input.description==="string"&&input.description.length<=1000,"Description must be at most 1000 characters",400);
    updates.description=input.description.trim();
  }
  const duration=input.duration??input.durationMinutes;
  if (duration!==undefined) {
    const minutes=Number(duration);
    assert(Number.isInteger(minutes)&&minutes>0,"Service duration must be a positive whole number",400);
    updates.durationMinutes=minutes;
  }
  const price=input.price??input.priceInr;
  if (price!==undefined) {
    const amount=Number(price);
    assert(Number.isFinite(amount)&&amount>=0,"Service price must be a non-negative number",400);
    updates.priceInr=amount;
  }
  if (Object.hasOwn(input,"active")) {
    assert(typeof input.active==="boolean","Service active must be a boolean",400);
    updates.active=input.active;
  }
  if (Object.hasOwn(input,"categoryId")) {
    assert(input.categoryId === null || typeof input.categoryId === "string",
      "Category id must be a string or null", 400);
    updates.categoryId = input.categoryId || null;
  }
  assert(Object.keys(updates).length>0,"At least one service field must be provided",400);
  return updates;
}

function normalizeRecordedPayment(input) {
  const amount = Number(input.amount);
  assert(Number.isFinite(amount) && amount > 0 && amount <= 9999999999.99
    && Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-8,
  "amount must be greater than zero and have at most two decimal places", 400);
  assert(["cash", "upi"].includes(input.method), "method must be cash or upi", 400);
  return { amount, method: input.method };
}

function normalizeOwnerApplication(input) {
  assert(input && typeof input === "object" && !Array.isArray(input),
    "Application details are required", 400);
  const salonName = String(input.salonName || "").trim();
  const category = String(input.category || "").trim();
  const address = String(input.address || "").trim();
  const locality = String(input.locality || "").trim();
  const city = String(input.city || "").trim();
  const pinCode = String(input.pinCode || "").trim();
  const businessPhone = String(input.businessPhone || "").trim();
  const businessEmail = String(input.businessEmail || "").trim();
  const contactName = String(input.contactName || "").trim();
  assert(salonName.length >= 2 && salonName.length <= 120
      && ["Unisex salon", "Men's salon", "Women's salon", "Barber shop"].includes(category)
      && contactName.length >= 1 && contactName.length <= 80
      && address.length >= 1 && address.length <= 500
      && city.length >= 1 && city.length <= 120,
    "Salon name, category, contact name, address and city are required", 400);
  assert(/^\+?[1-9]\d{7,14}$/.test(businessPhone),
    "Business phone is invalid", 400);
  assert(!businessEmail || (businessEmail.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(businessEmail)),
    "Business email is invalid", 400);
  assert(/^\d{6}$/.test(pinCode), "PIN code must contain six digits", 400);
  const coordinates = validateCoordinates(input.latitude, input.longitude);
  assert(coordinates, "A valid map location is required", 400);
  const photoUrls = Array.isArray(input.photoUrls) ? input.photoUrls : [];
  assert(photoUrls.length <= 6, "At most six salon photographs are supported", 400);
  const safePhotoUrls = photoUrls.map((value) => {
    assert(typeof value === "string" && value.trim(), "Photo URL is invalid", 400);
    let url;
    try { url = new URL(value.trim()); } catch { assert(false, "Photo URL is invalid", 400); }
    assert(["https:"].includes(url.protocol), "Photo URLs must use HTTPS", 400);
    return url.href;
  });
  assert(input.ownerTermsAccepted === true,
    "Accept the Barber Shop Owner Terms & Conditions to submit an application", 400);
  const ownerTermsAcceptedAt = typeof input.ownerTermsAcceptedAt === "string"
    ? input.ownerTermsAcceptedAt
    : new Date().toISOString();
  const ownerTermsVersion = typeof input.ownerTermsVersion === "string"
    && input.ownerTermsVersion.trim()
    ? input.ownerTermsVersion.trim()
    : "owner-2026-12-25";
  return {
    salonName,
    category,
    address,
    locality,
    city,
    pinCode,
    businessPhone,
    businessEmail,
    contactName,
    latitude: coordinates.latitude,
    longitude: coordinates.longitude,
    photoUrls: safePhotoUrls,
    ownerTermsAccepted: true,
    ownerTermsAcceptedAt,
    ownerTermsVersion,
  };
}

let mutationTail = Promise.resolve();
function mutate(operation) {
  const run = mutationTail.then(operation, operation);
  mutationTail = run.catch(() => {});
  return run;
}

async function readData() {
  await fs.mkdir(dataDir, { recursive: true });
  try {
    const data = JSON.parse(await fs.readFile(dataFile, "utf8"));
    for (const collection of dataCollections) data[collection] ||= [];
    return data;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const empty = Object.fromEntries(dataCollections.map((collection) => [collection, []]));
    await fs.writeFile(dataFile, JSON.stringify(empty, null, 2));
    return empty;
  }
}

async function writeData(data) {
  const counters=data.visitCounters ||= {};
  for(const visit of data.visits||[]){
    if(visit.tokenNumber)continue;
    const day=localDateAt(visit.createdAt||now(),"Asia/Kolkata");
    const scope=(visit.branchId||visit.salonId)+":"+day;
    visit.tokenDay=day;visit.tokenNumber=counters[scope]=(counters[scope]||0)+1;
  }
  await fs.mkdir(dataDir, { recursive: true });
  const temporary = `${dataFile}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(data, null, 2));
  await fs.rename(temporary, dataFile);
}

function logServerError(req, res, error) {
  const requestId = crypto.randomUUID();
  if (!res.headersSent) res.setHeader("X-Request-ID", requestId);
  // Only log static route templates and recognized error codes, never URLs or error messages.
  const code = ["23505", "23503", "23502", "42601", "22P02", "40001", "40P01", "ECONNREFUSED", "ETIMEDOUT"].includes(error?.code)
    ? error.code : error instanceof ReferenceError ? "REFERENCE_ERROR" : "INTERNAL_ERROR";
  console.error("API request failed", { route: req.route?.path || "middleware", requestId, code });
}

const get = (handler) => async (req, res) => {
  try { await handler(req, res); }
  catch (error) {
    const status = error.status || 500;
    if (status >= 500) logServerError(req, res, error);
    else if (error.authReason && req.path.startsWith("/api/auth/")) {
      const requestId=crypto.randomUUID();
      res.setHeader("X-Request-ID",requestId);
      console.warn("Authentication declined",{route:req.route.path,requestId,status,reason:error.authReason});
    }
    const nextStep=status===409 && req.path==="/api/auth/verify-otp" && ["mobile","login"].includes(error.nextStep) ? error.nextStep : undefined;
    const restart=error.authReason==="verification_invalid" && ["/api/auth/setup-password","/api/auth/reset-password"].includes(req.path);
    res.status(status).json({ nextStep:restart?"restart":nextStep, error: status === 503 && req.path === "/api/auth/request-otp"
      ? "Delivery could not be confirmed. Please wait 30 seconds and try again."
      : status === 503 && req.path === "/api/auth/verify-otp" ? "Verification is unavailable. Please try again later."
      : status >= 500 && status!==507 ? "Internal server error" : error.message });
  }
};

function normalizeSelfSalonSetup(input) {
  assert(input && typeof input === "object" && !Array.isArray(input),
    "Salon details are required", 400);
  const name = String(input.name || "").trim();
  const address = String(input.address || "").trim();
  const locality = String(input.locality || "").trim();
  const city = String(input.city || "").trim();
  const pinCode = String(input.pinCode || "").trim();
  const coordinates = validateCoordinates(input.latitude, input.longitude);
  assert(name.length >= 2 && name.length <= 120, "Salon name must be between 2 and 120 characters", 400);
  assert(address.length >= 4 && address.length <= 500, "Enter the salon address", 400);
  assert(coordinates, "Select the salon location on the map", 400);
  assert(locality.length <= 120 && city.length <= 120 && pinCode.length <= 16,
    "Salon location details are too long", 400);
  return { name, address, locality: locality || null, city: city || null, pinCode: pinCode || null, ...coordinates };
}

function normalizeSalonProfile(input) {
  assert(input && typeof input === "object" && !Array.isArray(input),
    "Salon profile details are required", 400);
  assert(typeof input.name === "string", "Salon name is required", 400);
  const name = input.name.trim();
  assert(name.length >= 2 && name.length <= 120, "Salon name must be between 2 and 120 characters", 400);
  let description;
  if (Object.hasOwn(input, "description")) {
    assert(input.description === null || typeof input.description === "string",
      "Salon description must be text", 400);
    description = (input.description || "").trim();
    assert(description.length <= 300, "Salon description must be 300 characters or fewer", 400);
  }
  let businessPhone;
  if (Object.hasOwn(input, "businessPhone")) {
    assert(input.businessPhone === null || typeof input.businessPhone === "string",
      "Business phone must be text", 400);
    const rawPhone = (input.businessPhone || "").trim();
    businessPhone = rawPhone ? normalizePhone(rawPhone, devAuth) : null;
  }
  let businessEmail;
  if (Object.hasOwn(input, "businessEmail")) {
    assert(input.businessEmail === null || typeof input.businessEmail === "string",
      "Business email must be text", 400);
    businessEmail = (input.businessEmail || "").trim().toLowerCase();
    assert(!businessEmail || (businessEmail.length <= 254
      && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(businessEmail)),
    "Business email is invalid", 400);
    businessEmail ||= null;
  }
  return {
    name,
    ...(description !== undefined ? { description } : {}),
    ...(businessPhone !== undefined ? { businessPhone } : {}),
    ...(businessEmail !== undefined ? { businessEmail } : {}),
  };
}

function refreshJsonSalonReadiness(data, salonId) {
  const salon = (data.salons || []).find((item) => item.id === salonId);
  if (!salon || salon.status === "restricted") return;
  const selfOnboarded = (data.auditLogs || []).some((entry) =>
    entry.action === "salon_self_created" && entry.resourceId === salonId);
  if (!selfOnboarded) return;
  const ready = (data.branches || []).some((branch) => branch.salonId === salonId
    && branch.address?.trim() && branch.latitude !== null && branch.latitude !== undefined
    && branch.longitude !== null && branch.longitude !== undefined
    && Number.isFinite(Number(branch.latitude)) && Number.isFinite(Number(branch.longitude))
    && (data.services || []).some((service) => service.salonId === salonId && service.active !== false
      && (!service.branchId || service.branchId === branch.id))
    && (data.barbers || []).some((barber) => barber.salonId === salonId && barber.active !== false
      && (!barber.branchId || barber.branchId === branch.id))
    && (data.salonWorkingHours || []).some((period) => period.salonId === salonId
      && (!period.branchId || period.branchId === branch.id)));
  salon.status = ready ? "active" : "pending";
  salon.updatedAt = now();
}

async function refreshPgSalonReadiness(salonId) {
  await pgRepositories.pool.query(
    `UPDATE salons salon
     SET status=CASE WHEN EXISTS (
       SELECT 1
       FROM salon_branches branch
       WHERE branch.salon_id=salon.id
         AND branch.address IS NOT NULL AND btrim(branch.address)<>''
         AND branch.latitude IS NOT NULL AND branch.longitude IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM services service
           WHERE service.salon_id=salon.id AND service.active
             AND (service.branch_id IS NULL OR service.branch_id=branch.id)
         )
         AND EXISTS (
           SELECT 1 FROM barbers barber
           WHERE barber.salon_id=salon.id AND barber.active
             AND (barber.branch_id IS NULL OR barber.branch_id=branch.id)
         )
         AND EXISTS (
           SELECT 1 FROM salon_working_hours hours
           WHERE hours.salon_id=salon.id
             AND (hours.branch_id IS NULL OR hours.branch_id=branch.id)
         )
     ) THEN 'active' ELSE 'pending' END,
     updated_at=now()
     WHERE salon.id=$1 AND salon.status<>'restricted'
       AND EXISTS (
         SELECT 1 FROM audit_logs audit
         WHERE audit.action='salon_self_created' AND audit.resource_id=salon.id::text
       )`,
    [salonId],
  );
}

async function create(collection, req, res, extra = {}) {
  const data = await readData();
  const item = { id: id(), createdAt: now(), ...req.body, ...extra };
  data[collection].push(item);
  audit(data, req.auth.id, `api_${collection}_created`, collection, item.id, { salonId: item.salonId || null });
  if (collection === "services" || collection === "barbers") {
    refreshJsonSalonReadiness(data, item.salonId);
  }
  await writeData(data);
  res.status(201).json(item);
}

function publicRecord(collection, item) {
  if (collection === "salons") {
    const { ownerId, ownerUserId, businessPhone, businessEmail, business_phone, business_email, ...safe } = item;
    return safe;
  }
  if (collection === "barbers") {
    const { userId, contactPhone, ...safe } = item;
    return safe;
  }
  return item;
}

const smsEnabled = ["msg91", "msg91-widget"].includes(process.env.OTP_PROVIDER);
const stagingEmailEnabled = process.env.NODE_ENV === "staging" && process.env.OTP_PROVIDER === "staging-email";
const authService = createAuthService({
  adminKey:process.env.ADMIN_MFA_KEY,
  pool: pgRepositories?.pool,
  readJson: readData,
  mutateJson: (operation) => mutate(async () => operation(await readData())),
  writeJson: writeData,
  secret: authSecret,
  devAuth,
  production: !developmentEnvironment,
  environment: process.env.NODE_ENV,
  provider: runtimeConfig.isolated ? "isolated-test" : process.env.OTP_PROVIDER,
  testCode: runtimeConfig.isolated ? process.env.TRIMTIME_TEST_OTP : undefined,
  dailyLimit: runtimeConfig.dailyLimit,
  ...(smsEnabled && {
    authKey: process.env.MSG91_AUTH_KEY,
    templateId: process.env.OTP_PROVIDER === "msg91" ? process.env.MSG91_TEMPLATE_ID : undefined,
  }),
  ...(stagingEmailEnabled && {
    stagingTestPhone: process.env.STAGING_OTP_TEST_PHONE,
    otpDeliveryUrl: process.env.OTP_DELIVERY_URL,
    otpDeliveryToken: process.env.OTP_DELIVERY_TOKEN,
  }),
});

app.use(cors({
  credentials: true,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-TrimTime-Workspace", "Idempotency-Key"],
  optionsSuccessStatus: 204,
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(null, false);
  },
}));
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (secureCookies) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

app.use("/api/auth", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  const origin = req.get("origin");
  if (origin && !allowedOrigins.includes(origin)) return res.status(403).json({ error: "Origin not allowed" });
  if (req.method === "POST" && !developmentEnvironment) {
    const proof = Buffer.from(req.get("x-trimtime-proxy") || "");
    const expected = Buffer.from(process.env.AUTH_PROXY_SECRET);
    const ip = req.get("x-trimtime-client-ip");
    if (!origin || !isIP(ip || "") || proof.length !== expected.length || !crypto.timingSafeEqual(proof, expected)) {
      return res.status(403).json({ error: "Use the authorized sign-in endpoint." });
    }
    req.otpClientIp = ip;
    // Only correlate requests authenticated by the Pages proxy.
    const id = req.get("x-trimtime-trace");
    if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id || "")) {
      console.log("auth_proxy_received", { id });
    }
  }
  next();
});

// Only trust explicitly configured ingress networks, never arbitrary forwarded headers.
if (process.env.PUBLIC_PROXY_CIDRS) app.set("trust proxy",process.env.PUBLIC_PROXY_CIDRS.split(",").map(x=>x.trim()));
function publicBudget(limit=Number(process.env.PUBLIC_READS_PER_MINUTE ?? 240)) {
  if (!Number.isSafeInteger(limit) || limit<1) throw Error("Invalid PUBLIC_READS_PER_MINUTE");
  const counts=new Map();
  let reset=Date.now()+60000;
  return ip=>{
    if(Date.now()>=reset){counts.clear();reset=Date.now()+60000;}
    if(!counts.has(ip) && counts.size>=50000)return false;
    const count=(counts.get(ip)||0)+1;
    counts.set(ip,count);
    return count<=limit;
  };
}
const publicReads=publicBudget();

function isPublicRequest(req) {
  const routePath = req.originalUrl.split("?")[0];
  if (req.method === "GET" && /^\/api\/photos\/[a-f0-9-]{36}$/i.test(routePath)) return true;
  if (req.method === "GET" && routePath === "/api/health") return true;
  if (req.method === "GET" && routePath === "/api/discovery") return true;
  if (req.method === "GET" && routePath === "/api/availability") return true;
  if (req.method === "GET" && routePath === "/api/service-categories") return true;
  if (req.method === "GET" && routePath === "/api/offers") return true;
  if (req.method === "GET" && routePath.startsWith("/api/public/queue/")) return true;
  if (req.method === "GET" && ["/api/salons", "/api/services", "/api/barbers"].includes(routePath)) return true;
  if (req.method === "POST" && ["/api/public/branch-preview","/api/public/visit-token"].includes(routePath)) return true;
  if (req.method === "POST" && routePath === "/api/webhooks/razorpay") return true;
  return req.method === "POST" && [
    "/api/auth/admin-login","/api/auth/admin-verify","/api/auth/admin-recover",
    "/api/auth/login", "/api/auth/reset-password", "/api/auth/setup-password", "/api/auth/request-otp", "/api/auth/verify-otp", "/api/auth/refresh", "/api/auth/dev-login",
  ].includes(routePath);
}

app.use("/api", async (req, res, next) => {
  // Public reads use the configured proxy trust policy. Never proxy development login or private routes.
  const anonymousRead = req.method === "GET" && !req.get("authorization") && isPublicRequest(req);
  if (devAuth && req.headers["x-forwarded-for"] && !anonymousRead) return res.sendStatus(403);
  if (runtimeConfig.isolated && (!["localhost", "127.0.0.1"].includes(req.hostname) ||
      req.headers["x-forwarded-for"] || (req.method !== "GET" && !allowedOrigins.includes(req.get("origin"))))) {
    return res.sendStatus(403);
  }
  if (isPublicRequest(req)) {
    if ((req.method==="GET" && req.path!=="/health") || ["/public/branch-preview","/public/visit-token"].includes(req.path)) {
      if (!publicReads(req.ip)) return res.set("Retry-After","60").status(429).json({error:"Too many requests. Try again shortly."});
    }
    if (!["/salons","/services","/barbers","/offers"].includes(req.path) || !req.get("authorization")) return next();
  }
  const authorization = req.get("authorization") || "";
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(authorization);
  if (!match) return res.status(401).json({ error: "Authentication required" });
  try {
    req.auth = await authService.authenticate(match[1]);
    const requestedWorkspace = req.get("X-TrimTime-Workspace");
    if (["customer", "owner"].includes(requestedWorkspace)
        && ["customer", "owner"].includes(req.auth.role)) {
      let ownsSalon = false;
      if (postgresMode) {
        const membership = await pgRepositories.pool.query(
          "SELECT 1 FROM salon_members WHERE user_id=$1 AND role='owner' LIMIT 1",
          [req.auth.id],
        );
        ownsSalon = membership.rowCount > 0;
      } else {
        const data = await readData();
        ownsSalon = (data.salonMembers || []).some((membership) =>
          membership.userId === req.auth.id && membership.role === "owner");
      }
      if (ownsSalon) req.auth = { ...req.auth, role: requestedWorkspace };
    }
    return next();
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) logServerError(req, res, error);
    return res.status(status).json({ error: status >= 500 ? "Internal server error" : error.message });
  }
});

if (!postgresMode) localPhotos(app,get,{authorizeSalon,mutate,readData,writeData});
if (postgresMode) {
  const store = runtimeConfig.isolated ? null : privateBucket(process.env);
  photoRoutes(app, pgRepositories.pool, get, store, process.env);
}

function refreshCookie(value, expiresAt) {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  const secure = secureCookies ? "; Secure" : "";
  return `trimtime_refresh=${value}; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=${maxAge}${secure}`;
}

function clearRefreshCookie() {
  const secure = secureCookies ? "; Secure" : "";
  return `trimtime_refresh=; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=0${secure}`;
}

function requestRefreshToken(req) {
  const cookie = (req.get("cookie") || "").split(";").map((part) => part.trim()).find((part) => part.startsWith("trimtime_refresh="));
  return cookie?.slice("trimtime_refresh=".length);
}

if (postgresMode) app.use("/api",async (req,res,next)=>{
  if (!/(?:appointments|visits|queue|availability|slots|booking-orders|notifications|live|discovery|visit-token)/.test(req.path)) return next();
  try { await refreshLifecycle(); next(); }
  catch (error) { next(error); }
});

app.get("/api/health", (_req, res) => res.json({ ...(runtimeConfig.isolated && { testOtp: true }), status: "ok", storage: postgresMode ? "postgres" : "json" }));
function normalizeOfferInput(input, { salonId, branchId = null, partial = false } = {}) {
  assert(input && typeof input === "object" && !Array.isArray(input), "Offer changes must be an object", 400);
  const value = {
    name: input.name,
    category: input.category,
    serviceIds: input.serviceIds,
    offerPriceInr: input.offerPriceInr,
    validFrom: input.validFrom || null,
    validUntil: input.validUntil || null,
    active: input.active === undefined ? true : input.active,
    salonId: input.salonId || salonId,
    branchId: input.branchId === undefined ? branchId : input.branchId || null,
  };
  assert(typeof value.name === "string" && value.name.trim().length > 0 && value.name.trim().length <= 100,
    "Offer name must be between 1 and 100 characters", 400);
  assert(typeof value.category === "string" && value.category.trim().length > 0 && value.category.trim().length <= 60,
    "Offer category must be between 1 and 60 characters", 400);
  assert(Array.isArray(value.serviceIds) && value.serviceIds.length >= 2
    && value.serviceIds.every((serviceId) => typeof serviceId === "string" && serviceId.length > 0)
    && new Set(value.serviceIds).size === value.serviceIds.length,
  "Choose at least two unique services for a combo offer", 400);
  assert(Number.isFinite(Number(value.offerPriceInr)) && Number(value.offerPriceInr) > 0
    && Number(value.offerPriceInr) <= 9999999999.99,
  "Offer price must be greater than zero", 400);
  assert(typeof value.active === "boolean", "Offer status must be active or inactive", 400);
  for (const [label, date] of [["start", value.validFrom], ["end", value.validUntil]]) {
    assert(date === null || (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
      && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
      && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date),
    `Offer ${label} date must be a valid YYYY-MM-DD date`, 400);
  }
  assert(!value.validFrom || !value.validUntil || value.validFrom <= value.validUntil,
    "Offer end date must be on or after its start date", 400);
  if (!partial) {
    assert(typeof value.salonId === "string" && value.salonId, "A salon is required", 400);
    assert(value.branchId === null || (typeof value.branchId === "string" && value.branchId),
      "Invalid offer branch", 400);
  }
  return {
    ...value,
    name: value.name.trim(),
    category: value.category.trim(),
    offerPriceInr: Number(Number(value.offerPriceInr).toFixed(2)),
  };
}

async function validateOfferServices({ salonId, branchId, serviceIds, offerPriceInr }) {
  let services;
  if (postgresMode) {
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
    if (!uuid.test(salonId) || serviceIds.some((serviceId) => !uuid.test(serviceId))
      || (branchId && !uuid.test(branchId))) {
      assert(false, "Invalid salon, branch or service identifier", 400);
    }
    services = (await pgRepositories.pool.query(
      `SELECT id,price_inr FROM services
       WHERE salon_id=$1 AND active=true AND id=ANY($2::uuid[])
         AND branch_id IS NOT DISTINCT FROM $3::uuid`,
      [salonId, serviceIds, branchId],
    )).rows;
    if (services.length !== serviceIds.length) {
      assert(false, "All offer services must be active at the selected branch", 400);
    }
  } else {
    const data = await readData();
    const branch = branchId && (data.branches || []).find((item) =>
      item.id === branchId && item.salonId === salonId);
    assert(!branchId || branch, "Branch not found in salon", 400);
    services = serviceIds.map((serviceId) => (data.services || []).find((service) =>
      service.id === serviceId && service.salonId === salonId && service.active !== false
      && (service.branchId || null) === branchId));
    assert(services.every(Boolean), "All offer services must be active at the selected branch", 400);
  }
  const total = services.reduce((sum, service) =>
    sum + Number(service.priceInr ?? service.price ?? service.price_inr), 0);
  assert(Number.isFinite(total) && total > 0 && offerPriceInr < total,
    "Combo price must be lower than the regular total of its services", 400);
  return { services, regularPriceInr: Number(total.toFixed(2)) };
}

function offerIsCurrentlyValid(offer, today = new Date().toISOString().slice(0, 10)) {
  return offer.active !== false && (!offer.validFrom || offer.validFrom <= today)
    && (!offer.validUntil || offer.validUntil >= today);
}

// PostgreSQL DATE values are local calendar dates, not UTC timestamps.
function offerRow(row) {
  const offer = apiRow(row);
  for (const field of ["validFrom", "validUntil"]) {
    const date = offer[field];
    if (date instanceof Date) {
      offer[field] = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map(value => String(value).padStart(2, "0")).join("-");
    }
  }
  return offer;
}

app.get("/api/offers", get(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      `SELECT offers.*,salons.name AS salon_name
       FROM offers JOIN salons ON salons.id=offers.salon_id
       WHERE salons.status='active'
         AND ((offers.active=true AND (offers.valid_from IS NULL OR offers.valid_from<=$1)
           AND (offers.valid_until IS NULL OR offers.valid_until>=$1)
           AND (offers.branch_id IS NULL OR EXISTS (
             SELECT 1 FROM salon_branches branch WHERE branch.id=offers.branch_id
               AND branch.salon_id=offers.salon_id AND COALESCE(to_jsonb(branch)->>'status','active')='active'
               AND COALESCE(to_jsonb(branch)->>'active','true')='true'))
           AND NOT EXISTS (
             SELECT 1 FROM unnest(offers.service_ids) required(id)
             WHERE NOT EXISTS (SELECT 1 FROM services service
               WHERE service.id=required.id AND service.salon_id=offers.salon_id
                 AND service.active=true AND service.branch_id IS NOT DISTINCT FROM offers.branch_id)))
           OR $2::boolean=true AND EXISTS (
             SELECT 1 FROM salon_members members WHERE members.salon_id=offers.salon_id
               AND members.user_id=$3 AND (members.branch_id IS NULL
                 OR offers.branch_id IS NULL OR members.branch_id=offers.branch_id)))
       ORDER BY offers.category,offers.name`,
      [today, ["owner", "staff"].includes(req.auth?.role), req.auth?.id || null],
    );
    return res.json(result.rows.map(offerRow));
  }
  const data = await readData();
  const memberships = (data.salonMembers || []).filter((item) =>
    item.userId === req.auth?.id && ["owner", "staff"].includes(item.role));
  const offers = (data.offers || []).filter((offer) => {
    const salon = (data.salons || []).find((item) => item.id === offer.salonId);
    if (!salon || salon.status && salon.status !== "active") return false;
    const activeServices = (offer.serviceIds || []).every((serviceId) =>
      (data.services || []).some((service) => service.id === serviceId
        && service.salonId === offer.salonId && service.active !== false
        && (service.branchId || null) === (offer.branchId || null)));
    const activeBranch = !offer.branchId || (data.branches || []).some((branch) =>
      branch.id === offer.branchId && branch.salonId === offer.salonId
      && branch.status !== "inactive" && branch.active !== false);
    if (offerIsCurrentlyValid(offer, today) && activeServices && activeBranch) return true;
    return memberships.some((member) => member.salonId === offer.salonId
      && (!member.branchId || !offer.branchId || member.branchId === offer.branchId));
  }).map((offer) => ({
    ...offer,
    salonName: (data.salons || []).find((item) => item.id === offer.salonId)?.name,
  }));
  res.json(offers);
}));

app.post("/api/offers", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  const offer = normalizeOfferInput(req.body);
  await authorizeSalon(req, offer.salonId, ["owner"], offer.branchId);
  await validateOfferServices(offer);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      `INSERT INTO offers(id,salon_id,branch_id,name,category,service_ids,offer_price_inr,
         valid_from,valid_until,active,created_by,updated_by)
       VALUES(gen_random_uuid(),$1,$2,$3,$4,$5::uuid[],$6,$7::date,$8::date,$9,$10,$10)
       RETURNING *`,
      [offer.salonId, offer.branchId, offer.name, offer.category, offer.serviceIds,
        offer.offerPriceInr, offer.validFrom, offer.validUntil, offer.active, req.auth.id],
    );
    await pgRepositories.pool.query(
      `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
       VALUES(gen_random_uuid(),$1,$2,'offer_created','offer',$3,$4)`,
      [offer.salonId, req.auth.id, result.rows[0].id, { category: offer.category, serviceCount: offer.serviceIds.length }],
    );
    return res.status(201).json(offerRow(result.rows[0]));
  }
  const created = await mutate(async () => {
    const data = await readData();
    assert(data.salons.some((salon) => salon.id === offer.salonId), "Salon not found", 404);
    const item = { id: id(), ...offer, createdAt: now(), updatedAt: now() };
    data.offers ||= [];
    data.offers.push(item);
    audit(data, req.auth.id, "offer_created", "offer", item.id,
      { category: item.category, serviceCount: item.serviceIds.length });
    await writeData(data);
    return item;
  });
  res.status(201).json(created);
}));

app.patch("/api/offers/:id", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  if (postgresMode) {
    const existing = await pgRepositories.pool.query("SELECT * FROM offers WHERE id=$1", [req.params.id]);
    assert(existing.rowCount, "Offer not found", 404);
    const current = offerRow(existing.rows[0]);
    const offer = normalizeOfferInput({ ...current, ...req.body }, current);
    await authorizeSalon(req, current.salonId, ["owner"], current.branchId);
    assert(offer.salonId === current.salonId && offer.branchId === current.branchId,
      "An offer cannot be moved to another salon or branch", 400);
    if (offer.active) await validateOfferServices(offer);
    const result = await pgRepositories.pool.query(
      `UPDATE offers SET name=$2,category=$3,service_ids=$4::uuid[],offer_price_inr=$5,
         valid_from=$6::date,valid_until=$7::date,active=$8,updated_by=$9,updated_at=now()
       WHERE id=$1 RETURNING *`,
      [req.params.id, offer.name, offer.category, offer.serviceIds, offer.offerPriceInr,
        offer.validFrom, offer.validUntil, offer.active, req.auth.id],
    );
    await pgRepositories.pool.query(
      `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
       VALUES(gen_random_uuid(),$1,$2,'offer_updated','offer',$3,$4)`,
      [current.salonId, req.auth.id, req.params.id, { active: offer.active }],
    );
    return res.json(offerRow(result.rows[0]));
  }
  const updated = await mutate(async () => {
    const data = await readData();
    const current = (data.offers || []).find((item) => item.id === req.params.id);
    assert(current, "Offer not found", 404);
    await authorizeSalon(req, current.salonId, ["owner"], current.branchId || null);
    const offer = normalizeOfferInput({ ...current, ...req.body }, current);
    assert(offer.salonId === current.salonId && offer.branchId === (current.branchId || null),
      "An offer cannot be moved to another salon or branch", 400);
    const validation = offer.active
      ? await validateOfferServices(offer)
      : { regularPriceInr: null };
    Object.assign(current, offer, { updatedAt: now() });
    audit(data, req.auth.id, "offer_updated", "offer", current.id,
      { active: current.active, regularPriceInr: validation.regularPriceInr });
    await writeData(data);
    return current;
  });
  res.json(updated);
}));

app.get("/api/service-categories", get(async (_req, res) => {
  if (postgresMode) {
    return res.json(apiRows((await pgRepositories.pool.query("SELECT * FROM service_categories ORDER BY name")).rows));
  }
  const data = await readData();
  res.json(data.serviceCategories || []);
}));
app.post("/api/service-categories", get(async (req, res) => {
  assert(["owner", "staff", "super_admin"].includes(req.auth.role), "Forbidden", 403);
  assert(typeof req.body?.name === "string" && req.body.name.trim(), "Category name is required", 400);
  if (postgresMode) {
    const existing = await pgRepositories.pool.query(
      "SELECT id FROM service_categories WHERE lower(name)=lower($1)",
      [req.body.name.trim()],
    );
    if (existing.rowCount) return res.status(409).json({ error: "Category already exists" });
    const result = await pgRepositories.pool.query(
      "INSERT INTO service_categories(id,name) VALUES(gen_random_uuid(),$1) RETURNING *",
      [req.body.name.trim()],
    );
    if (!result.rowCount) return res.status(409).json({ error: "Category already exists" });
    await pgRepositories.pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'service_category_created','service_category',$2,'{}')",
      [req.auth.id, result.rows[0].id],
    );
    return res.status(201).json(apiRow(result.rows[0]));
  }
  const result = await mutate(async () => {
    const data = await readData();
    assert(!(data.serviceCategories || []).some((category) =>
      category.name.toLowerCase() === req.body.name.trim().toLowerCase()), "Category already exists", 409);
    const category = { id: id(), name: req.body.name.trim(), createdAt: now() };
    data.serviceCategories ||= [];
    data.serviceCategories.push(category);
    audit(data, req.auth.id, "service_category_created", "service_category", category.id, {});
    await writeData(data);
    return category;
  });
  res.status(201).json(result);
}));
app.patch("/api/service-categories/:id", get(async (req, res) => {
  assert(["owner", "staff", "super_admin"].includes(req.auth.role), "Forbidden", 403);
  assert(typeof req.body?.name === "string" && req.body.name.trim(), "Category name is required", 400);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      "UPDATE service_categories SET name=$2 WHERE id=$1 RETURNING *",
      [req.params.id, req.body.name.trim()],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Category not found" });
    await pgRepositories.pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'service_category_updated','service_category',$2,'{}')",
      [req.auth.id, req.params.id],
    );
    return res.json(apiRow(result.rows[0]));
  }
  const result = await mutate(async () => {
    const data = await readData();
    const category = (data.serviceCategories || []).find((item) => item.id === req.params.id);
    assert(category, "Category not found", 404);
    category.name = req.body.name.trim();
    category.updatedAt = now();
    audit(data, req.auth.id, "service_category_updated", "service_category", category.id, {});
    await writeData(data);
    return category;
  });
  res.json(result);
}));
app.get("/api/public/queue/:token", get(async (req, res) => {
  const token = verifyPublicQueueToken(req.params.token);
  const branchId = token.branchId || null;
  let salonName;
  let branchName;
  let queue;
  if (postgresMode) {
    const salon = await pgRepositories.pool.query(
      "SELECT name FROM salons WHERE id=$1",
      [token.salonId],
    );
    if (!salon.rowCount) return res.status(404).json({ error: "Salon not found" });
    salonName = salon.rows[0].name;
    if (branchId) {
      const branch = await pgRepositories.pool.query(
        "SELECT name FROM salon_branches WHERE id=$1 AND salon_id=$2",
        [branchId, token.salonId],
      );
      if (!branch.rowCount) return res.status(404).json({ error: "Branch not found" });
      branchName = branch.rows[0].name;
    }
    const result = await pgRepositories.pool.query(
      `WITH queue_source AS (
         SELECT v.id,v.customer_name,v.status,v.channel,q.position,
                COALESCE(service_totals.minutes,30)+v.duration_extension_minutes AS service_minutes
         FROM visits v JOIN queue_entries q ON q.visit_id=v.id
         LEFT JOIN LATERAL (
           SELECT SUM(COALESCE((vs.booked_service->>'durationMinutes')::int,s.duration_minutes))::integer AS minutes
           FROM visit_services vs JOIN services s ON s.id=vs.service_id
           WHERE vs.visit_id=v.id
         ) service_totals ON true
         WHERE v.salon_id=$1
           AND ($2::uuid IS NULL OR v.branch_id=$2)
           AND v.status IN ('requested','waiting','checked_in','assigned','on_the_way','serving','paused')
       ),
       queue AS (
         SELECT queue_source.*,
                ROW_NUMBER() OVER (ORDER BY position) AS public_position,
                COALESCE(SUM(service_minutes) OVER (
                  ORDER BY position ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                ),0) AS minutes_ahead
         FROM queue_source
       ),
       capacity AS (
         SELECT GREATEST(count(*),1) AS active_barbers
         FROM barbers WHERE salon_id=$1 AND active=true
           AND ($2::uuid IS NULL OR branch_id IS NULL OR branch_id=$2)
       )
       SELECT queue.*,CEIL(queue.minutes_ahead/capacity.active_barbers::numeric)::integer AS estimated_wait_minutes
       FROM queue CROSS JOIN capacity ORDER BY public_position`,
      [token.salonId, branchId],
    );
    queue = result.rows.map((visit) => ({
      id: visit.id,
      reference: String(visit.id).slice(0, 8).toUpperCase(),
      customerInitial: String(visit.customer_name || "C").trim().slice(0, 1).toUpperCase(),
      status: visit.status,
      position: Number(visit.public_position),
      estimatedWaitMinutes: Number(visit.estimated_wait_minutes || 0),
    }));
  } else {
    const data = await readData();
    const salon = data.salons.find((item) => item.id === token.salonId);
    if (!salon) return res.status(404).json({ error: "Salon not found" });
    salonName = salon.name;
    if (branchId) {
      const branch = (data.branches || []).find((item) =>
        item.id === branchId && item.salonId === token.salonId);
      if (!branch) return res.status(404).json({ error: "Branch not found" });
      branchName = branch.name;
    }
    queue = sortedQueue(data, token.salonId)
      .filter((visit) => !branchId || (visit.branchId || null) === branchId)
      .map((visit, index) => ({
        id: visit.id,
        reference: String(visit.publicReference || visit.reference || visit.id).slice(0, 8).toUpperCase(),
        customerInitial: String(visit.customer || visit.customerName || "C").trim().slice(0, 1).toUpperCase(),
        status: visit.status,
        position: index + 1,
        estimatedWaitMinutes: waitingEstimate(data, visit),
      }));
  }
  res.json({
    salonId: token.salonId,
    branchId,
    salonName,
    branchName,
    queue,
    generatedAt: new Date().toISOString(),
  });
}));
app.post("/api/public/branch-preview", get(async (req, res) => {
  const rawCode = String(req.body?.code || "").trim();
  assert(rawCode.length > 0 && rawCode.length <= 2048, "Branch code or QR is required", 400);

  let submittedValue = rawCode;
  if (/^https?:\/\//i.test(rawCode)) {
    let parsed;
    try {
      parsed = new URL(rawCode);
    } catch {
      return res.status(400).json({ error: "Invalid branch code or QR." });
    }
    const queueToken = parsed.pathname.match(/\/api\/public\/queue\/([^/]+)\/?$/)?.[1];
    if (queueToken) {
      submittedValue = queueToken;
    } else {
      const appRoute = parsed.hash.match(/^#\/qr\?(.+)$/)?.[1];
      const appCode = appRoute ? new URLSearchParams(appRoute).get("code") : null;
      if (!appCode) return res.status(400).json({ error: "Invalid branch code or QR." });
      submittedValue = appCode;
    }
  }

  const isSignedToken = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(submittedValue);
  const branchCode = submittedValue.toUpperCase();
  if (!isSignedToken) {
    assert(/^TT-[A-F0-9]{8}$/.test(branchCode), "Enter a valid branch code or signed QR.", 400);
  }
  const locations = await publicDiscoveryLocations();
  let matches;
  if (isSignedToken) {
    let token;
    try {
      token = verifyPublicQueueToken(submittedValue);
    } catch {
      return res.status(400).json({ error: "This QR is invalid or expired. Ask the salon for a new code." });
    }
    matches = locations.filter((location) =>
      location.salonId === token.salonId
      && (!token.branchId || location.branchId === token.branchId));
  } else {
    matches = locations.filter((location) =>
      createPublicBranchCode(location.salonId, location.branchId || null) === branchCode ||
      // Salon-wide posters resolve only to published branches. The scanner
      // already asks the visitor to choose when more than one matches.
      createPublicBranchCode(location.salonId) === branchCode);
  }

  if (!matches.length) {
    return res.status(404).json({ error: "No active published branch matches this code. Ask staff for help." });
  }
  res.json({ locations: matches.map(publicBranchLocation) });
}));
app.get("/api/discovery", get(async (req, res) => {
  const filters = normalizeDiscoveryFilters(req.query);
  let data;
  let locations;
  if (postgresMode) {
    locations = apiRows((await pgRepositories.discovery.list({
      coordinates: filters.coordinates,
      radiusKm: filters.radiusKm,
      includeDemo: includeDemoSalons
    })).rows);
  } else {
    data = await readData();
    locations = buildJsonDiscoveryLocations(data);
  }
  if (filters.appointmentAvailable !== null) {
    const instant = new Date();
    locations = await Promise.all(locations.map(async (location) => {
      const services = (location.services || []).filter((service) =>
        (!filters.service || String(service.name || "").toLowerCase().includes(filters.service)
          || String(service.categoryName || "").toLowerCase().includes(filters.service))
        && (!filters.category || String(service.categoryName || "").toLowerCase().includes(filters.category))
        && (filters.minimumPrice === null || Number(service.price) >= filters.minimumPrice)
        && (filters.maximumPrice === null || Number(service.price) <= filters.maximumPrice));
      let appointmentAvailable = false;
      const date = localDateAt(instant, location.timezone || "Asia/Kolkata");
      for (const service of services) {
        const options = {
          salonId: location.salonId,
          branchId: location.branchId || null,
          serviceIds: [service.id],
          date,
        };
        const availability = postgresMode
          ? await pgRepositories.appointments.availableSlots(options)
          : buildJsonAppointmentAvailability(data, options);
        if (availability.slots.length) {
          appointmentAvailable = true;
          break;
        }
      }
      return { ...location, appointmentAvailable };
    }));
  }
  res.json(pageDiscoveryLocations(locations, filters));
}));
app.get("/api/availability", get(async (req, res) => {
  const rawIds = req.query.serviceIds;
  const serviceIds = Array.isArray(rawIds)
    ? rawIds.flatMap((value) => String(value).split(",")).filter(Boolean)
    : String(rawIds || "").split(",").filter(Boolean);
  const options = {
    salonId: String(req.query.salonId || ""),
    branchId: req.query.branchId ? String(req.query.branchId) : null,
    barberId: req.query.barberId ? String(req.query.barberId) : null,
    date: String(req.query.date || ""),
    serviceIds,
  };
  const result = postgresMode
    ? await pgRepositories.appointments.availableSlots(options)
    : buildJsonAppointmentAvailability(await readData(), options);
  res.json(result);
}));
// Apply to both ordinary and engine aliases, including Express trailing slashes.
app.post(["/api/appointments", "/api/engine/appointments", "/api/visits", "/api/engine/visits"],
  (req, res, next) => {
    if (req.auth?.role === "customer" && !req.auth.phone) {
      return res.status(403).json({ error: "Verify your mobile number before booking." });
    }
    next();
  });

app.post("/api/auth/request-email",get(async(req,res)=>{
  res.json(await authService.requestOtp(req.body?.identifier,req.otpClientIp||req.ip,req.body?.requestId,{...req.auth,linkEmail:true},req.body));
}));
app.post("/api/auth/verify-email",get(async(req,res)=>{
  res.json(await authService.verifyOtp(req.body?.identifier,req.body?.code,req.body||{},{...req.auth,linkEmail:true}));
}));
app.post("/api/auth/request-mobile", get(async (req, res) => {
  res.json(await authService.requestOtp(req.body?.phone, req.otpClientIp || req.ip, req.body?.requestId, req.auth, req.body));
}));
app.post("/api/auth/verify-mobile", get(async (req, res) => {
  res.json(await authService.verifyOtp(req.body?.phone, req.body?.code, req.body || {}, req.auth));
}));

for(const action of ["admin-login","admin-verify","admin-recover"]){
  app.post("/api/auth/"+action,get(async(req,res)=>{
    const result=await authService.admin(action,req.body||{},req.otpClientIp||req.ip);
    if(!result.token)return res.json(result);
    res.setHeader("Set-Cookie",refreshCookie(result.refreshToken,result.expiresAt));
    res.json({token:result.token,user:result.user,codes:result.codes});
  }));
}
for(const action of ["login","setup-password","reset-password","change-password"]){
  app.post("/api/auth/"+action,get(async(req,res)=>{
    const result=await authService.password(action,req.body||{},req.otpClientIp||req.ip,req.auth);
    if(!result.token)return res.json({ok:true});
    res.setHeader("Set-Cookie",refreshCookie(result.refreshToken,result.expiresAt));
    res.json({token:result.token,user:result.user});
  }));
}
app.post("/api/auth/request-otp", get(async (req, res) => {
  const result = await authService.requestOtp(req.body?.identifier ?? req.body?.phone, req.otpClientIp || req.ip, req.body?.requestId, undefined, req.body);
  res.json(result);
}));
app.post("/api/auth/verify-otp", get(async (req, res) => {
  const result = await authService.verifyOtp(req.body?.identifier ?? req.body?.phone, req.body?.code, req.body || {});
  if(result.grant)return res.json(result);
  res.setHeader("Set-Cookie", refreshCookie(result.refreshToken, result.expiresAt));
  res.json({ token: result.token, user: result.user, created: result.created });
}));
app.post("/api/auth/dev-login", get(async (req, res) => {
  const result = await authService.devLogin(req.body);
  res.setHeader("Set-Cookie", refreshCookie(result.refreshToken, result.expiresAt));
  res.json({ token: result.token, user: result.user });
}));
app.post("/api/auth/refresh", get(async (req, res) => {
  const token = requestRefreshToken(req);
  const result = await authService.refresh(token, { coordinated: req.body?.coordinated === true });
  res.setHeader("Set-Cookie", refreshCookie(result.refreshToken, result.expiresAt));
  res.json({ token: result.token, user: result.user });
}));
app.post("/api/auth/logout", get(async (req, res) => {
  await authService.logout(req.auth.sessionId);
  res.setHeader("Set-Cookie", clearRefreshCookie());
  res.status(204).end();
}));
app.get("/api/auth/me", get(async (req, res) => res.json({
  id: req.auth.id, phone: req.auth.phone, email: req.auth.email, role: req.auth.role,
})));
app.get("/api/me/sessions", get(async (req, res) => {
  if (postgresMode) {
    const sessions = await pgRepositories.pool.query(
      `SELECT id,created_at,expires_at,revoked_at,CASE WHEN id=$2 THEN true ELSE false END AS current
       FROM auth_sessions WHERE user_id=$1 ORDER BY created_at DESC`,
      [req.auth.id, req.auth.sessionId],
    );
    return res.json(apiRows(sessions.rows));
  }
  const data = await readData();
  return res.json((data.authSessions || []).filter((session) => session.userId === req.auth.id).map((session) => ({
    id: session.id, createdAt: session.createdAt, expiresAt: session.expiresAt, revokedAt: session.revokedAt || null,
    current: session.id === req.auth.sessionId,
  })));
}));
app.delete("/api/me/sessions/:id", get(async (req, res) => {
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      `UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now())
       WHERE family_id=(SELECT family_id FROM auth_sessions WHERE id=$1 AND user_id=$2) AND revoked_at IS NULL`,
      [req.params.id, req.auth.id],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Session not found" });
    return res.sendStatus(204);
  }
  await mutate(async () => {
    const data = await readData();
    const session = (data.authSessions || []).find((item) => item.id === req.params.id && item.userId === req.auth.id);
    assert(session, "Session not found", 404);
    for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= now();
    await writeData(data);
  });
  res.sendStatus(204);
}));
app.get("/api/me/profile", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      `SELECT p.display_name,p.locale,p.metadata,u.email
       FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=$1`,
      [req.auth.id],
    );
    return res.json({
      displayName: result.rows[0]?.display_name || null,
      email: result.rows[0]?.email || null,
      locale: result.rows[0]?.locale || "en",
      notificationPreferences: result.rows[0]?.metadata?.notificationPreferences || {
        bookingUpdates: true,
        queueUpdates: true,
        promotions: false,
      },
    });
  }
  const data = await readData();
  const profile = data.userProfiles.find((item) =>
    (item.userId || item.user_id) === req.auth.id);
  const account = data.users.find((item) => item.id === req.auth.id);
  const metadata = profile?.metadata || {};
  res.json({
    displayName: profile?.displayName || profile?.display_name || account?.displayName || account?.name || null,
    email: account?.email || null,
    locale: profile?.locale || metadata.locale || "en",
    notificationPreferences: metadata.notificationPreferences || {
      bookingUpdates: true,
      queueUpdates: true,
      promotions: false,
    },
  });
}));
app.patch("/api/me/profile", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  const updates = {};
  if (Object.hasOwn(req.body, "displayName")) {
    assert(typeof req.body.displayName === "string", "displayName must be a string", 400);
    const displayName = req.body.displayName.trim();
    assert(displayName.length > 0 && displayName.length <= 80,
      "displayName must contain between 1 and 80 characters", 400);
    updates.displayName = displayName;
  }
  if (Object.hasOwn(req.body, "email")) {
    assert(req.body.email === null || typeof req.body.email === "string",
      "email must be a string or null", 400);
    const email = req.body.email?.trim().toLowerCase() || null;
    assert(!email || (email.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)),
      "email must be a valid email address", 400);
    if (postgresMode) {
      const identity = await pgRepositories.pool.query(
        `SELECT user_id,email FROM verified_email_logins WHERE user_id=$1 OR email=$2 UNION ALL SELECT user_id,email FROM password_credentials WHERE user_id=$1 OR email=$2`, [req.auth.id, email]);
      assert(identity.rows.every(row => row.user_id === req.auth.id && row.email === email),
        "A login email cannot be changed through Profile.", 409);
    }
    updates.email = email;
  }
  if (Object.hasOwn(req.body, "locale")) {
    assert(["en", "ta"].includes(req.body.locale), "locale must be en or ta", 400);
    updates.locale = req.body.locale;
  }
  if (Object.hasOwn(req.body, "notificationPreferences")) {
    assert(req.body.notificationPreferences && typeof req.body.notificationPreferences === "object"
      && !Array.isArray(req.body.notificationPreferences), "notificationPreferences must be an object", 400);
    const allowed = ["bookingUpdates", "queueUpdates", "promotions"];
    assert(allowed.every((key) => !Object.hasOwn(req.body.notificationPreferences, key)
      || typeof req.body.notificationPreferences[key] === "boolean"),
    "notificationPreferences values must be boolean", 400);
    updates.notificationPreferences = {
      bookingUpdates: req.body.notificationPreferences.bookingUpdates ?? true,
      queueUpdates: req.body.notificationPreferences.queueUpdates ?? true,
      promotions: req.body.notificationPreferences.promotions ?? false,
    };
  }
  assert(Object.keys(updates).length, "At least one profile field is required", 400);
  if (postgresMode) {
    const current = await pgRepositories.pool.query(
      "SELECT display_name,locale,metadata FROM user_profiles WHERE user_id=$1",
      [req.auth.id],
    );
    const existing = current.rows[0] || {};
    const metadata = existing.metadata || {};
    const nextMetadata = {
      ...metadata,
      ...(updates.notificationPreferences
        ? { notificationPreferences: updates.notificationPreferences }
        : {}),
    };
    await pgRepositories.pool.query(
      `INSERT INTO user_profiles(user_id,display_name,locale,metadata) VALUES($1,$2,$3,$4)
       ON CONFLICT(user_id) DO UPDATE SET
         display_name=COALESCE(EXCLUDED.display_name,user_profiles.display_name),
         locale=COALESCE(EXCLUDED.locale,user_profiles.locale),
         metadata=EXCLUDED.metadata`,
      [req.auth.id, updates.displayName || null, updates.locale || null, nextMetadata],
    );
    if (Object.hasOwn(updates, "email")) {
      try {
        const result = await pgRepositories.pool.query(
          `UPDATE users AS account SET email=$2,updated_at=now()
           WHERE account.id=$1 AND ($2::text IS NULL OR NOT EXISTS (
             SELECT 1 FROM users other_account WHERE lower(btrim(other_account.email))=$2 AND other_account.id<>$1
           )) RETURNING email`,
          [req.auth.id, updates.email],
        );
        assert(result.rowCount === 1, "Email is already registered", 409);
      } catch (error) {
        if (error.code === "23505") assert(false, "Email is already registered", 409);
        throw error;
      }
    }
  } else {
    await mutate(async () => {
      const data = await readData();
      let profile = data.userProfiles.find((item) =>
        (item.userId || item.user_id) === req.auth.id);
      if (!profile) {
        profile = {
          userId: req.auth.id,
          displayName: updates.displayName || null,
          locale: updates.locale || "en",
          metadata: {},
        };
        data.userProfiles.push(profile);
      }
      if (updates.displayName) profile.displayName = updates.displayName;
      if (Object.hasOwn(updates, "email")) {
        const duplicate = updates.email && data.users.some((account) =>
          account.id !== req.auth.id && String(account.email || "").toLowerCase() === updates.email);
        assert(!duplicate, "Email is already registered", 409);
        const account = data.users.find((item) => item.id === req.auth.id);
        assert(account, "Account not found", 404);
        account.email = updates.email;
      }
      if (updates.locale) profile.locale = updates.locale;
      profile.metadata ||= {};
      if (updates.notificationPreferences) profile.metadata.notificationPreferences = updates.notificationPreferences;
      profile.updatedAt = now();
      await writeData(data);
    });
  }
  const data = postgresMode ? null : await readData();
  const profile = postgresMode
    ? (await pgRepositories.pool.query(
      `SELECT p.display_name,p.locale,p.metadata,u.email
       FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=$1`,
      [req.auth.id],
    )).rows[0]
    : data.userProfiles.find((item) => item.userId === req.auth.id);
  const account = postgresMode ? null : data.users.find((item) => item.id === req.auth.id);
  const metadata = profile?.metadata || {};
  res.json({
    displayName: profile?.display_name || profile?.displayName || null,
    email: profile?.email || account?.email || null,
    locale: profile?.locale || metadata.locale || "en",
    notificationPreferences: metadata.notificationPreferences || {
      bookingUpdates: true,
      queueUpdates: true,
      promotions: false,
    },
  });
}));
app.get("/api/me/barber", get(async (req, res) => {
  assert(req.auth.role === "barber", "Forbidden", 403);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      "SELECT id,salon_id,branch_id,user_id,name,active,created_at,updated_at FROM barbers WHERE user_id=$1 AND active=true ORDER BY created_at,id LIMIT 1",
      [req.auth.id],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Barber profile not found" });
    return res.json(apiRow(result.rows[0]));
  }
  const data = await readData();
  const barber = (data.barbers || []).find((item) =>
    item.userId === req.auth.id && item.active !== false);
  if (!barber) return res.status(404).json({ error: "Barber profile not found" });
  res.json(publicRecord("barbers", barber));
}));
app.post("/api/me/account-deletion-request", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  assert(req.body?.confirmed === true, "Account deletion confirmation is required", 400);
  assert(typeof req.body?.details === "string" && req.body.details.trim().length >= 10,
    "Please explain the deletion request", 400);
  const details = req.body.details.trim();
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      `INSERT INTO complaints(id,customer_id,status,details,created_at)
       VALUES(gen_random_uuid(),$1,'open',$2,now()) RETURNING *`,
      [req.auth.id, `account_deletion_request: ${details}`],
    );
    await pgRepositories.pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'account_deletion_requested','complaint',$2,'{}')",
      [req.auth.id, result.rows[0].id],
    );
    return res.status(201).json(apiRow(result.rows[0]));
  }
  const result = await mutate(async () => {
    const data = await readData();
    const complaint = {
      id: id(),
      customerId: req.auth.id,
      type: "account_deletion_request",
      status: "open",
      details,
      createdAt: now(),
    };
    data.complaints.push(complaint);
    audit(data, req.auth.id, "account_deletion_requested", "complaint", complaint.id, {});
    await writeData(data);
    return complaint;
  });
  res.status(201).json(result);
}));
app.post("/api/onboarding/applications", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  const application = normalizeOwnerApplication(req.body);
  if (postgresMode) {
    const client = await pgRepositories.pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize submissions even when the applicant has no application row yet.
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [req.auth.id]);
      const existing = await client.query(
        "SELECT id,status FROM owner_applications WHERE applicant_user_id=$1 AND status IN ('pending','correction_requested') ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
        [req.auth.id],
      );
      assert(!existing.rowCount || existing.rows[0].status === "correction_requested",
        "An application is already pending review", 409);
      const result = existing.rowCount
        ? await client.query(
          `UPDATE owner_applications SET
             salon_name=$2,category=$3,address=$4,locality=$5,city=$6,pin_code=$7,
             business_phone=$8,business_email=$9,contact_name=$10,latitude=$11,longitude=$12,
             photo_urls=$13,status='pending',review_notes=NULL,reviewed_by=NULL,reviewed_at=NULL,
             salon_id=NULL,owner_terms_accepted_at=$14,owner_terms_version=$15,updated_at=now()
           WHERE id=$1 RETURNING *`,
          [existing.rows[0].id, application.salonName, application.category, application.address,
            application.locality, application.city, application.pinCode, application.businessPhone,
            application.businessEmail, application.contactName, application.latitude,
            application.longitude, JSON.stringify(application.photoUrls),
            application.ownerTermsAcceptedAt, application.ownerTermsVersion],
        )
        : await client.query(
          `INSERT INTO owner_applications(
             id,applicant_user_id,salon_name,category,address,locality,city,pin_code,
             business_phone,business_email,contact_name,latitude,longitude,photo_urls,status,created_at
             ,owner_terms_accepted_at,owner_terms_version
           ) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending',now(),$14,$15) RETURNING *`,
          [req.auth.id, application.salonName, application.category, application.address,
            application.locality, application.city, application.pinCode, application.businessPhone,
            application.businessEmail, application.contactName, application.latitude,
            application.longitude, JSON.stringify(application.photoUrls),
            application.ownerTermsAcceptedAt, application.ownerTermsVersion],
        );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'owner_application_submitted','owner_application',$2,'{}')",
        [req.auth.id, result.rows[0].id],
      );
      await client.query("COMMIT");
      return res.status(201).json(apiRow(result.rows[0]));
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const result = await mutate(async () => {
    const data = await readData();
    const existing = (data.ownerApplications || [])
      .filter((item) => item.applicantUserId === req.auth.id
        && ["pending", "correction_requested"].includes(item.status))
      .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))[0];
    assert(!existing || existing.status === "correction_requested",
      "An application is already pending review", 409);
    if (existing) {
      Object.assign(existing, application, {
        status: "pending",
        reviewNotes: null,
        reviewedBy: null,
        reviewedAt: null,
        salonId: null,
        updatedAt: now(),
      });
      audit(data, req.auth.id, "owner_application_resubmitted", "owner_application", existing.id, {});
      await writeData(data);
      return existing;
    }
    const item = {
      id: id(),
      applicantUserId: req.auth.id,
      ...application,
      status: "pending",
      createdAt: now(),
      updatedAt: now(),
    };
    data.ownerApplications ||= [];
    data.ownerApplications.push(item);
    audit(data, req.auth.id, "owner_application_submitted", "owner_application", item.id, {});
    await writeData(data);
    return item;
  });
  res.status(201).json(result);
}));
app.get("/api/me/onboarding/application", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      "SELECT * FROM owner_applications WHERE applicant_user_id=$1 ORDER BY created_at DESC LIMIT 1",
      [req.auth.id],
    );
    return res.json(result.rowCount ? apiRow(result.rows[0]) : null);
  }
  const data = await readData();
  const application = (data.ownerApplications || [])
    .filter((item) => item.applicantUserId === req.auth.id)
    .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))[0];
  res.json(application || null);
}));
app.post("/api/me/salons", get(async (req, res) => {
  assert(["customer", "owner"].includes(req.auth.role), "Forbidden", 403);
  assert(req.auth.phone, "Verify a mobile number before creating a salon", 403);
  const setup = normalizeSelfSalonSetup(req.body);
  const ownerTermsVersion = "owner-2026-12-25";
  assert(req.body.ownerTermsAccepted === true && req.body.ownerTermsVersion === ownerTermsVersion,
    "Read and accept the current owner terms before creating your salon", 400);
  const consent = { ownerTermsVersion, ownerTermsAcceptedAt: now() };
  if (postgresMode) {
    const client = await pgRepositories.pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      const account = await client.query(
        "SELECT id,status FROM users WHERE id=$1 FOR UPDATE",
        [req.auth.id],
      );
      assert(account.rowCount && account.rows[0].status === "active",
        "An active account is required to create a salon", 403);
      const existing = await client.query(
        `SELECT salon.*,branch.id AS branch_id,branch.name AS branch_name,
                branch.address AS branch_address,branch.latitude AS branch_latitude,
                branch.longitude AS branch_longitude,branch.locality AS branch_locality,
                branch.city AS branch_city,branch.pin_code AS branch_pin_code
         FROM salon_members member
         JOIN salons salon ON salon.id=member.salon_id
         LEFT JOIN LATERAL (
           SELECT candidate.*
           FROM salon_branches candidate
           WHERE candidate.salon_id=salon.id
             AND (member.branch_id IS NULL OR candidate.id=member.branch_id)
           ORDER BY candidate.created_at
           LIMIT 1
         ) branch ON true
         WHERE member.user_id=$1 AND member.role='owner'
         ORDER BY member.created_at,salon.created_at
         LIMIT 1`,
        [req.auth.id],
      );
      if (existing.rowCount) {
        const row = existing.rows[0];
        result = {
          created: false,
          salon: apiRow(row),
          branch: row.branch_id ? {
            id: row.branch_id,
            salonId: row.id,
            name: row.branch_name,
            address: row.branch_address,
            latitude: row.branch_latitude,
            longitude: row.branch_longitude,
            locality: row.branch_locality,
            city: row.branch_city,
            pinCode: row.branch_pin_code,
          } : null,
        };
      } else {
        const salon = await client.query(
          `INSERT INTO salons(
             id,name,address,timezone,status,latitude,longitude,locality,city,pin_code,created_at
           ) VALUES(gen_random_uuid(),$1,$2,'Asia/Kolkata','pending',$3,$4,$5,$6,$7,now())
           RETURNING *`,
          [setup.name, setup.address, setup.latitude, setup.longitude,
            setup.locality, setup.city, setup.pinCode],
        );
        const branch = await client.query(
          `INSERT INTO salon_branches(
             id,salon_id,name,address,timezone,latitude,longitude,locality,city,pin_code,created_at
           ) VALUES(gen_random_uuid(),$1,$2,$3,'Asia/Kolkata',$4,$5,$6,$7,$8,now())
           RETURNING *`,
          [salon.rows[0].id, setup.name, setup.address, setup.latitude, setup.longitude,
            setup.locality, setup.city, setup.pinCode],
        );
        await client.query(
          "INSERT INTO salon_members(salon_id,user_id,role,branch_id) VALUES($1,$2,'owner',NULL)",
          [salon.rows[0].id, req.auth.id],
        );
        await client.query(
          `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
           VALUES(gen_random_uuid(),$1,$2,'salon_self_created','salon',$1::uuid::text,$3)`,
          [salon.rows[0].id, req.auth.id, { branchId: branch.rows[0].id, ...consent }],
        );
        await client.query(
          "INSERT INTO notifications(id,user_id,salon_id,type,payload) VALUES(gen_random_uuid(),$1,$2,'salon_created',$3)",
          [req.auth.id,salon.rows[0].id,{title:"Salon created",message:"Your salon is ready to set up.",branchId:branch.rows[0].id}]);
        result = {
          created: true,
          salon: apiRow(salon.rows[0]),
          branch: apiRow(branch.rows[0]),
        };
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return res.status(result.created ? 201 : 200).json(result);
  }

  const result = await mutate(async () => {
    const data = await readData();
    const account = (data.users || []).find((item) => item.id === req.auth.id);
    assert(account && account.status !== "disabled" && account.status !== "suspended",
      "An active account is required to create a salon", 403);
    data.salonMembers ||= [];
    const existing = data.salonMembers.find((membership) =>
      membership.userId === req.auth.id && membership.role === "owner");
    if (existing) {
      return {
        created: false,
        salon: (data.salons || []).find((item) => item.id === existing.salonId) || null,
        branch: (data.branches || []).find((item) => item.salonId === existing.salonId
          && (!existing.branchId || item.id === existing.branchId)) || null,
      };
    }
    const salon = {
      id: id(), name: setup.name, address: setup.address, timezone: "Asia/Kolkata",
      status: "pending", latitude: setup.latitude, longitude: setup.longitude,
      locality: setup.locality, city: setup.city, pinCode: setup.pinCode,
      createdAt: now(), updatedAt: now(),
    };
    const branch = {
      id: id(), salonId: salon.id, name: setup.name, address: setup.address,
      timezone: "Asia/Kolkata", latitude: setup.latitude, longitude: setup.longitude,
      locality: setup.locality, city: setup.city, pinCode: setup.pinCode,
      createdAt: now(),
    };
    data.salons ||= [];
    data.branches ||= [];
    data.salons.push(salon);
    data.branches.push(branch);
    data.salonMembers.push({
      salonId: salon.id, userId: req.auth.id, role: "owner", branchId: null,
    });
    audit(data, req.auth.id, "salon_self_created", "salon", salon.id, { branchId: branch.id, ...consent });
    data.notifications.push({id:id(),userId:req.auth.id,salonId:salon.id,type:"salon_created",createdAt:now(),
      payload:{title:"Salon created",message:"Your salon is ready to set up.",branchId:branch.id}});
    await writeData(data);
    return { created: true, salon, branch };
  });
  res.status(result.created ? 201 : 200).json(result);
}));
app.get("/api/me/salons", get(async (req, res) => {
  assert(["customer", "owner", "staff", "barber", "super_admin"].includes(req.auth.role), "Forbidden", 403);
  const memberships = await listAccessibleMemberships(req);
  if (postgresMode) {
    const result = memberships === null
      ? await pgRepositories.pool.query("SELECT * FROM salons ORDER BY name")
      : await pgRepositories.pool.query("SELECT * FROM salons WHERE id=ANY($1::uuid[]) ORDER BY name", [memberships.map((item) => item.salon_id)]);
    const membershipBySalon = new Map((memberships || []).map((item) => [item.salon_id, item]));
    const branchIds = (memberships || []).map((item) => item.branch_id).filter(Boolean);
    const branches = branchIds.length
      ? (await pgRepositories.pool.query(
        "SELECT id,name,address,locality,city,pin_code,latitude,longitude FROM salon_branches WHERE id=ANY($1::uuid[])",
        [branchIds],
      )).rows
      : [];
    const branchById = new Map(branches.map((branch) => [branch.id, branch]));
    return res.json(result.rows.map((row) => {
      const membership = membershipBySalon.get(row.id);
      const branch = branchById.get(membership?.branch_id);
      const salon = apiRow(row);
      if (membership?.role !== "owner") {
        delete salon.businessPhone;
        delete salon.businessEmail;
      }
      return {
        ...salon,
        branchId: membership?.branch_id || null,
        membershipRole: membership?.role || "super_admin",
        branchName: branch?.name || null,
        branchAddress: branch?.address || null,
        branchLocality: branch?.locality || null,
        branchCity: branch?.city || null,
        branchPinCode: branch?.pin_code || null,
        branchLatitude: branch?.latitude ?? null,
        branchLongitude: branch?.longitude ?? null,
      };
    }));
  }
  const data = await readData();
  const membershipBySalon = new Map((memberships || []).map((item) => [item.salon_id || item.salonId, item]));
  const accessible = memberships === null
    ? data.salons
    : data.salons.filter((salon) => membershipBySalon.has(salon.id));
  return res.json(accessible.map((salon) => {
    const membership = membershipBySalon.get(salon.id);
    const branch = (data.branches || []).find((item) => item.id === membership?.branch_id);
    return {
      ...publicRecord("salons", salon),
      ...(membership?.role === "owner" ? {
        businessPhone: salon.businessPhone || "",
        businessEmail: salon.businessEmail || "",
      } : {}),
      branchId: membership?.branch_id || membership?.branchId || null,
      membershipRole: membership?.role || "super_admin",
      branchName: branch?.name || null,
      branchAddress: branch?.address || null,
      branchLocality: branch?.locality || null,
      branchCity: branch?.city || null,
      branchPinCode: branch?.pinCode || null,
      branchLatitude: branch?.latitude ?? null,
      branchLongitude: branch?.longitude ?? null,
    };
  }));
}));
app.post("/api/me/salons/:salonId/public-token", get(async (req, res) => {
  assert(["owner", "staff"].includes(req.auth.role), "Forbidden", 403);
  const branchId = req.body?.branchId || null;
  await authorizeSalon(req, req.params.salonId, ["owner", "staff"], branchId);
  res.json({
    token: createPublicQueueToken(req.params.salonId, branchId),
    branchCode: createPublicBranchCode(req.params.salonId, branchId),
    expiresInSeconds: 24 * 60 * 60,
  });
}));
app.patch("/api/me/salons/:salonId/location", get(async (req, res) => {
  assert(req.auth.role === "owner" || req.auth.role === "super_admin", "Forbidden", 403);
  assert(Object.hasOwn(req.body, "latitude") && Object.hasOwn(req.body, "longitude"),
    "latitude and longitude are required", 400);
  const coordinates = validateCoordinates(req.body.latitude, req.body.longitude);
  const branchId = req.body.branchId || null;
  const addressFields = ["address", "locality", "city", "pinCode"];
  const addressUpdates = {};
  for (const field of addressFields) {
    if (!Object.hasOwn(req.body, field)) continue;
    const value = req.body[field];
    assert(value === null || typeof value === "string", `${field} must be a string`, 400);
    const normalized = value?.trim() || null;
    const maximumLength = field === "address" ? 500 : field === "pinCode" ? 16 : 120;
    assert(!normalized || normalized.length <= maximumLength, `${field} is too long`, 400);
    addressUpdates[field] = normalized;
  }
  const hasAddressUpdates = Object.keys(addressUpdates).length > 0;
  await authorizeSalon(req, req.params.salonId, ["owner"], branchId);

  if (postgresMode) {
    if (branchId) {
      assert(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(branchId), "Invalid branch id", 400);
      const updated = await pgRepositories.pool.query(
        `UPDATE salon_branches SET latitude=$1,longitude=$2,
           address=CASE WHEN $3 THEN $4 ELSE address END,
           locality=CASE WHEN $3 THEN $5 ELSE locality END,
           city=CASE WHEN $3 THEN $6 ELSE city END,
           pin_code=CASE WHEN $3 THEN $7 ELSE pin_code END,
           updated_at=now()
         WHERE id=$8 AND salon_id=$9 RETURNING id`,
        [coordinates?.latitude ?? null, coordinates?.longitude ?? null, hasAddressUpdates,
          addressUpdates.address ?? null, addressUpdates.locality ?? null, addressUpdates.city ?? null,
          addressUpdates.pinCode ?? null, branchId, req.params.salonId],
      );
      assert(updated.rowCount, "Branch not found", 404);
    } else {
      const updated = await pgRepositories.pool.query(
        `UPDATE salons SET latitude=$1,longitude=$2,
           address=CASE WHEN $3 THEN $4 ELSE address END,
           locality=CASE WHEN $3 THEN $5 ELSE locality END,
           city=CASE WHEN $3 THEN $6 ELSE city END,
           pin_code=CASE WHEN $3 THEN $7 ELSE pin_code END,
           updated_at=now()
         WHERE id=$8 RETURNING id`,
        [coordinates?.latitude ?? null, coordinates?.longitude ?? null, hasAddressUpdates,
          addressUpdates.address ?? null, addressUpdates.locality ?? null, addressUpdates.city ?? null,
          addressUpdates.pinCode ?? null, req.params.salonId],
      );
      assert(updated.rowCount, "Salon not found", 404);
    }
    await pgRepositories.pool.query(
      `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
       VALUES(gen_random_uuid(),$1,$2,'salon_location_updated',$3,$4,$5)`,
      [req.params.salonId, req.auth.id, branchId ? "branch" : "salon", branchId || req.params.salonId,
        { latitude: coordinates?.latitude ?? null, longitude: coordinates?.longitude ?? null, ...addressUpdates }],
    );
    await refreshPgSalonReadiness(req.params.salonId);
  } else {
    await mutate(async () => {
      const data = await readData();
      if (branchId) {
        const branch = (data.branches || []).find((item) =>
          item.id === branchId && item.salonId === req.params.salonId);
        assert(branch, "Branch not found", 404);
        branch.latitude = coordinates?.latitude ?? null;
        branch.longitude = coordinates?.longitude ?? null;
        Object.assign(branch, addressUpdates);
        branch.updatedAt = now();
      } else {
        const salon = data.salons.find((item) => item.id === req.params.salonId);
        assert(salon, "Salon not found", 404);
        salon.latitude = coordinates?.latitude ?? null;
        salon.longitude = coordinates?.longitude ?? null;
        Object.assign(salon, addressUpdates);
        salon.updatedAt = now();
      }
      audit(data, req.auth.id, "salon_location_updated", branchId ? "branch" : "salon",
        branchId || req.params.salonId, {
          salonId: req.params.salonId,
          latitude: coordinates?.latitude ?? null,
          longitude: coordinates?.longitude ?? null,
          ...addressUpdates
        });
      refreshJsonSalonReadiness(data, req.params.salonId);
      await writeData(data);
    });
  }
  res.json({
    salonId: req.params.salonId,
    branchId,
    latitude: coordinates?.latitude ?? null,
    longitude: coordinates?.longitude ?? null,
    ...addressUpdates,
  });
}));
app.get("/api/me/salons/:salonId/branches", get(async (req, res) => {
  assert(["owner", "staff", "super_admin"].includes(req.auth.role), "Forbidden", 403);
  const membership = req.auth.role === "super_admin"
    ? { role: "super_admin", branch_id: null }
    : await salonMembership(req.auth.id, req.params.salonId);
  assert(membership && (req.auth.role === "super_admin" || ["owner", "staff"].includes(membership.role)),
    "Forbidden for salon", 403);
  if (postgresMode) {
    const result = await pgRepositories.branches.listBySalon(req.params.salonId, membership.branch_id);
    return res.json(apiRows(result.rows));
  }
  const data = await readData();
  const branches = (data.branches || []).filter((branch) => branch.salonId === req.params.salonId
    && (!membership.branch_id || branch.id === membership.branch_id));
  res.json(branches);
}));
app.post("/api/me/salons/:salonId/branches", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  await authorizeSalon(req, req.params.salonId, ["owner"]);
  const branch = normalizeBranchInput(req.body);
  if(req.body.chairCount!=null)Object.assign(branch,chairConfig(req.body));
  const {copyHoursFrom,copyServicesFrom}=req.body;
  for(const source of [copyHoursFrom,copyServicesFrom])if(source!=null)assert(typeof source==="string"&&source.length>0&&(!postgresMode||/^[a-f0-9-]{36}$/i.test(source)),"Invalid source branch",400);
  if (postgresMode) {
    const result = await pgRepositories.branches.create(req.params.salonId, {...branch,copyHoursFrom,copyServicesFrom}, req.auth.id);
    await refreshPgSalonReadiness(req.params.salonId);
    return res.status(201).json(apiRow(result.rows[0]));
  }
  const created = await mutate(async () => {
    const data = await readData();
    assertJsonBranchOwner(data, req.auth.id, req.params.salonId, null, { create: true });
    assert(data.salons.some((salon) => salon.id === req.params.salonId), "Salon not found", 404);
    const item = { id: id(), salonId: req.params.salonId, createdAt: now(), ...branch };
    const local=data.branches.filter(b=>b.salonId===item.salonId);
    assert(!local.some(b=>b.name.trim().toLowerCase()===branch.name.toLowerCase()),"Duplicate branch name",409);
    for(const source of [copyHoursFrom,copyServicesFrom])if(source)assert(local.some(b=>b.id===source),"Invalid source",403);
    if(copyHoursFrom)for(const h of data.salonWorkingHours.filter(h=>h.salonId===item.salonId&&h.branchId===copyHoursFrom))
      data.salonWorkingHours.push({id:id(),salonId:item.salonId,branchId:item.id,weekday:h.weekday,opensAt:h.opensAt,closesAt:h.closesAt});
    if(copyServicesFrom)for(const x of data.services.filter(x=>x.salonId===item.salonId&&x.branchId===copyServicesFrom&&x.active!==false))
      data.services.push({id:id(),salonId:item.salonId,branchId:item.id,name:x.name,categoryId:x.categoryId,description:x.description,price:x.price,priceInr:x.priceInr,duration:x.duration,durationMinutes:x.durationMinutes,active:true});
    data.branches.push(item);
    audit(data, req.auth.id, "salon_branch_created", "branch", item.id, { salonId: req.params.salonId });
    refreshJsonSalonReadiness(data, req.params.salonId);
    await writeData(data);
    return item;
  });
  res.status(201).json(created);
}));
function chairConfig({chairCount,unavailableChairs=[]}){
  assert(Number.isInteger(chairCount)&&chairCount>0&&chairCount<=500&&Array.isArray(unavailableChairs)&&unavailableChairs.every(n=>Number.isInteger(n)&&n>=1&&n<=chairCount),"Invalid chair capacity",400);
  return {chairCount,unavailableChairs:[...new Set(unavailableChairs)]};
}
app.put("/api/me/salons/:salonId/branches/:branchId/chairs",get(async(req,res)=>{
  const {salonId,branchId}=req.params;
  assert(req.auth.role==="owner","Forbidden",403);
  await authorizeSalon(req,salonId,["owner"],branchId);
  const config=chairConfig(req.body);
  if(postgresMode){
    const result=await pgRepositories.branches.chairs(salonId,branchId,req.auth.id,config);
    assert(result.rowCount,"Unknown branch",404);return res.json(apiRow(result.rows[0]));
  }
  return mutate(async()=>{
    const data=await readData();
    const b=data.branches.find(b=>b.id===branchId&&b.salonId===salonId);
    assert(b,"Unknown branch",404);
    assert(jsonCapacity(data,salonId,branchId,null,null,config)(Date.now(),Infinity,0),"Existing reservations need more chairs",409);
    Object.assign(b,config);await writeData(data);res.json(b);
  });
}));
app.patch("/api/me/salons/:salonId/branches/:branchId", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  await authorizeSalon(req, req.params.salonId, ["owner"], req.params.branchId);
  const updates = normalizeBranchInput(req.body, { partial: true });
  if (postgresMode) {
    const result = await pgRepositories.branches.update(
      req.params.salonId, req.params.branchId, updates, req.auth.id,
    );
    await refreshPgSalonReadiness(req.params.salonId);
    return res.json(apiRow(result.rows[0]));
  }
  const updated = await mutate(async () => {
    const data = await readData();
    assertJsonBranchOwner(data, req.auth.id, req.params.salonId, req.params.branchId);
    const item = data.branches.find((branch) => branch.id === req.params.branchId && branch.salonId === req.params.salonId);
    assert(item, "Branch not found", 404);
    Object.assign(item, updates, { updatedAt: now() });
    audit(data, req.auth.id, "salon_branch_updated", "branch", item.id, { changedFields: Object.keys(updates) });
    refreshJsonSalonReadiness(data, req.params.salonId);
    await writeData(data);
    return item;
  });
  res.json(updated);
}));
app.get("/api/me/salons/:salonId/branches/:branchId/working-hours", get(async (req, res) => {
  assert(["owner", "staff", "super_admin"].includes(req.auth.role), "Forbidden", 403);
  await authorizeSalon(req, req.params.salonId, ["owner", "staff"], req.params.branchId);
  if (postgresMode) {
    const result = await pgRepositories.branches.listHours(req.params.salonId, req.params.branchId);
    return res.json(result.rows.map((period) => ({
      weekday: period.weekday,
      opensAt: String(period.opens_at).slice(0, 5),
      closesAt: String(period.closes_at).slice(0, 5),
    })));
  }
  const data = await readData();
  const hours = (data.salonWorkingHours || []).filter((period) =>
    period.salonId === req.params.salonId && period.branchId === req.params.branchId)
    .sort((left, right) => left.weekday - right.weekday || left.opensAt.localeCompare(right.opensAt))
    .map(({ weekday, opensAt, closesAt }) => ({ weekday, opensAt, closesAt }));
  res.json(hours);
}));
app.put("/api/me/salons/:salonId/branches/:branchId/working-hours", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  await authorizeSalon(req, req.params.salonId, ["owner"], req.params.branchId);
  const hours = normalizeSalonWorkingHours(req.body.hours);
  if (postgresMode) {
    const saved = await pgRepositories.branches.replaceHours(
      req.params.salonId, req.params.branchId, hours, req.auth.id,
    );
    await refreshPgSalonReadiness(req.params.salonId);
    return res.json(saved);
  }
  const saved = await mutate(async () => {
    const data = await readData();
    assertJsonBranchOwner(data, req.auth.id, req.params.salonId, req.params.branchId);
    const branch = data.branches.find((item) => item.id === req.params.branchId && item.salonId === req.params.salonId);
    assert(branch, "Branch not found", 404);
    data.salonWorkingHours = (data.salonWorkingHours || []).filter((period) =>
      period.salonId !== req.params.salonId || period.branchId !== req.params.branchId);
    const records = hours.map((period) => ({
      id: id(), salonId: req.params.salonId, branchId: req.params.branchId, ...period,
    }));
    data.salonWorkingHours.push(...records);
    audit(data, req.auth.id, "salon_branch_hours_updated", "branch", req.params.branchId, {
      intervalCount: records.length,
    });
    refreshJsonSalonReadiness(data, req.params.salonId);
    await writeData(data);
    return hours;
  });
  res.json(saved);
}));
app.get("/api/engine/salons/:salonId/policy", get(async (req, res) => {
  await authorizeSalon(req, req.params.salonId, ["owner"]);
  if (postgresMode) {
    const result = await pgRepositories.salonPolicies.get(req.params.salonId);
    return res.json(normalizePolicy(result.rows[0]?.policy));
  }
  const data = await readData();
  const record = (data.salonPolicies || []).find((item) => item.salonId === req.params.salonId);
  return res.json(normalizePolicy(record?.policy));
}));

app.post("/api/reviews", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  const visitId = String(req.body.visitId || "").trim();
  const rating = Number(req.body.rating);
  const comment = req.body.comment === undefined ? "" : req.body.comment;
  assert(visitId, "visitId is required", 400);
  assert(Number.isInteger(rating) && rating >= 1 && rating <= 5, "rating must be a whole number from 1 to 5", 400);
  assert(typeof comment === "string" && comment.length <= 2000, "comment must be at most 2000 characters", 400);

  if (postgresMode) {
    const result = await pgRepositories.reviews.createForCompletedVisit({
      visitId,
      customerId: req.auth.id,
      rating,
      comment: comment.trim() || null,
    });
    return res.status(201).json(apiRow(result.rows[0]));
  }

  const review = await mutate(async () => {
    const data = await readData();
    const visit = (data.visits || []).find((item) => item.id === visitId);
    assert(visit, "Visit not found", 404);
    assert((visit.customerId || visit.customer_id) === req.auth.id, "Forbidden", 403);
    assert(visit.status === "completed", "Only completed visits can be reviewed", 409);
    assert(!(data.reviews || []).some((item) =>
      (item.customerId || item.customer_id) === req.auth.id
      && (item.visitId || item.visit_id) === visitId), "This visit has already been reviewed", 409);

    const item = {
      id: id(),
      salonId: visit.salonId || visit.salon_id,
      customerId: req.auth.id,
      visitId,
      rating,
      comment: comment.trim() || null,
      verified: true,
      createdAt: now(),
    };
    data.reviews.push(item);
    audit(data, req.auth.id, "verified_review_created", "review", item.id, { visitId });
    await writeData(data);
    return item;
  });
  res.status(201).json(review);
}));

app.post("/api/engine/visits/:visitId/payment", get(async (req, res) => {
  assert(["owner", "staff"].includes(req.auth.role), "Forbidden", 403);
  const { amount, method } = normalizeRecordedPayment(req.body);

  if (postgresMode) {
    const found = await pgRepositories.visits.find(req.params.visitId);
    if (!found.rowCount) return res.status(404).json({ error: "Visit not found" });
    await authorizeVisit(req, found.rows[0], { barberRoles: ["owner", "staff"] });
    const payment = await pgRepositories.payments.recordForCompletedVisit({
      id: id(),
      visitId: req.params.visitId,
      actorId: req.auth.id,
      amount,
      method,
    });
    return res.status(201).json(apiRow(payment.rows[0]));
  }

  const payment = await mutate(async () => {
    const data = await readData();
    const visit = (data.visits || []).find((item) => item.id === req.params.visitId);
    assert(visit, "Visit not found", 404);
    const salonId = visit.salonId || visit.salon_id;
    const branchId = visit.branchId || visit.branch_id || null;
    await authorizeSalon(req, salonId, ["owner", "staff"], branchId);
    assert(visit.status === "completed", "Payment can only be recorded for a completed visit", 409);
    assert(!(data.payments || []).some((item) =>
      (item.visitId || item.visit_id) === visit.id && item.status === "paid"),
    "A payment is already recorded for this visit", 409);

    const item = {
      id: id(),
      salonId,
      branchId,
      visitId: visit.id,
      customerId: visit.customerId || visit.customer_id || null,
      amount,
      status: "paid",
      method,
      createdAt: now(),
    };
    data.payments ||= [];
    data.payments.push(item);
    audit(data, req.auth.id, "visit_payment_recorded", "visit", visit.id, {
      paymentId: item.id,
      amount,
      method,
    });
    await writeData(data);
    return item;
  });
  res.status(201).json(payment);
}));

app.post("/api/payments", get(async (_req, res) => {
  res.status(409).json({
    error: "Payments must be recorded against a completed visit using the visit payment endpoint.",
  });
}));

app.get("/api/payments/config", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  const salonId = req.query.salonId;
  assert(typeof salonId === "string" && salonId, "salonId is required", 400);
  if (!postgresMode || !paymentConfig.enabled || !paymentConfig.customerOnlinePaymentsEnabled
      || !paymentConfig.razorpayRouteEnabled) {
    return res.json({ onlinePaymentsAvailable: false, testMode: true });
  }
  const result = await pgRepositories.pool.query(
    `SELECT settings.online_payments_enabled, settings.advance_required,
            settings.advance_type, settings.advance_value,
            account.provider_account_id, account.verification_status, account.settlement_eligible
     FROM salon_payment_settings settings
     LEFT JOIN salon_payment_accounts account
       ON account.salon_id=settings.salon_id AND account.provider='razorpay'
     WHERE settings.salon_id=$1`,
    [salonId],
  );
  const row = result.rows[0];
  const onlinePaymentsAvailable = Boolean(row?.online_payments_enabled && row.provider_account_id
    && row.verification_status === "verified" && row.settlement_eligible);
  let quote = null;
  if (onlinePaymentsAvailable && req.query.serviceIds) {
    const { totalPaise, amountPaise, offerSnapshot } = await paymentService.bookingQuote({
      salonId, branchId: req.query.branchId || null, offerId: req.query.offerId || null,
      serviceIds: String(req.query.serviceIds).split(","),
    }, row);
    quote = {
      regular: offerSnapshot?.regularPriceInr ?? Number(totalPaise) / 100,
      total: Number(totalPaise) / 100,
      advance: row.advance_required && amountPaise > 0n && amountPaise < totalPaise ? Number(amountPaise) / 100 : null,
    };
  }
  res.json({
    onlinePaymentsAvailable, quote,
    advanceRequired: row?.advance_required === true,
    advanceType: row?.advance_type || "fixed",
    advanceValue: Number(row?.advance_value || 0),
    testMode: true,
  });
}));

app.post("/api/payments/booking-orders", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  if (!paymentService) return res.status(503).json({ error: "Online payments are unavailable" });
  assert(await paymentService.consumeRateLimit(req.auth.id, "booking_order", {
    limit: 10, windowSeconds: 300,
  }), "Too many payment attempts. Please wait before trying again.", 429);
  const serviceIds = req.body.serviceIds || (req.body.serviceId ? [req.body.serviceId] : []);
  const attempt = await paymentService.createBookingOrder({
    paymentOption: req.body.paymentOption,
    customerId: req.auth.id,
    customerName: req.auth.displayName || req.auth.name || req.body.customer,
    salonId: req.body.salonId,
    branchId: req.body.branchId || null,
    serviceIds,
    offerId: req.body.offerId || null,
    barberId: req.body.barberId || null,
    startAt: req.body.startAt,
    idempotencyKey: req.get("Idempotency-Key"),
  });
  res.status(201).json(attempt);
}));

app.post("/api/payments/:id/verify", get(async (req, res) => {
  if (!paymentService) return res.status(503).json({ error: "Payment verification is unavailable" });
  assert(await paymentService.consumeRateLimit(req.auth.id, "payment_verify", {
    limit: 20, windowSeconds: 300,
  }), "Too many payment verification attempts. Please wait before trying again.", 429);
  const attempt = await paymentService.getAttempt(req.params.id, req.auth.id);
  if (attempt.purpose === "booking") assert(req.auth.role === "customer", "Forbidden", 403);
  else await authorizeSalon(req, attempt.salon_id, ["owner"]);
  const { orderId, paymentId, signature } = req.body || {};
  assert(typeof orderId === "string" && typeof paymentId === "string"
    && typeof signature === "string", "Razorpay verification details are required", 400);
  res.json(await paymentService.verifyPayment({
    customerId: req.auth.id,
    attemptId: req.params.id,
    orderId,
    paymentId,
    signature,
  }));
}));

app.post("/api/payments/:id/cancel", get(async (req, res) => {
  if (!paymentService) return res.status(503).json({ error: "Payment cancellation is unavailable" });
  const attempt = await paymentService.getAttempt(req.params.id, req.auth.id);
  if (attempt.purpose === "booking") assert(req.auth.role === "customer", "Forbidden", 403);
  else await authorizeSalon(req, attempt.salon_id, ["owner"]);
  res.json(await paymentService.cancelPaymentAttempt({
    attemptId: req.params.id,
    customerId: req.auth.id,
  }));
}));

app.get("/api/payments/:id", get(async (req, res) => {
  if (!paymentService) return res.status(503).json({ error: "Payments are unavailable" });
  const attempt = await paymentService.getAttempt(req.params.id, req.auth.id);
  if (attempt.purpose === "booking") assert(req.auth.role === "customer", "Forbidden", 403);
  else await authorizeSalon(req, attempt.salon_id, ["owner"]);
  res.json(await paymentService.getPaymentStatus(req.params.id, req.auth.id));
}));

app.post("/api/payments/:id/refund", get(async (req, res) => {
  if (!paymentService) return res.status(503).json({ error: "Refund processing is unavailable" });
  assert(["owner", "super_admin"].includes(req.auth.role), "Forbidden", 403);
  assert(Number.isSafeInteger(req.body.amountPaise) && req.body.amountPaise > 0,
    "A positive integer refund amount in paise is required", 400);
  assert(await paymentService.consumeRateLimit(req.auth.id, "refund", {
    limit: 5, windowSeconds: 300,
  }), "Too many refund attempts. Please wait before trying again.", 429);
  const payment = await pgRepositories.pool.query(
    "SELECT salon_id FROM payments WHERE id=$1",
    [req.params.id],
  );
  if (!payment.rowCount) return res.status(404).json({ error: "Payment not found" });
  if (req.auth.role === "owner") await authorizeSalon(req, payment.rows[0].salon_id, ["owner"]);
  assert(typeof req.get("Idempotency-Key") === "string", "Idempotency-Key header is required", 400);
  res.status(202).json(await paymentService.refundPayment({
    paymentId: req.params.id,
    salonId: payment.rows[0].salon_id,
    actorId: req.auth.id,
    amountPaise: req.body.amountPaise,
    idempotencyKey: req.get("Idempotency-Key"),
  }));
}));

app.post("/api/webhooks/razorpay", get(async (req, res) => {
  if (!paymentService || !paymentConfig.webhookSecret) {
    return res.status(503).json({ error: "Payment webhook processing is unavailable" });
  }
  assert(Buffer.isBuffer(req.body), "Expected the raw Razorpay webhook body", 400);
  const result = await paymentService.receiveWebhook({
    rawBody: req.body,
    signature: req.get("x-razorpay-signature"),
    eventId: req.get("x-razorpay-event-id"),
  });
  res.json(result);
}));

app.get("/api/salons/:salonId/payment-settings", get(async (req, res) => {
  await authorizeSalon(req, req.params.salonId, ["owner"]);
  if (!postgresMode) return res.json({
    onlinePaymentsEnabled: false, advanceRequired: false, advanceType: "fixed",
    advanceValue: 0, accountStatus: "unavailable",
  });
  const result = await pgRepositories.pool.query(
    `SELECT settings.online_payments_enabled, settings.advance_required,
            settings.advance_type, settings.advance_value,
            COALESCE(account.verification_status,'not_started') AS account_status,
            COALESCE(account.settlement_eligible,false) AS settlement_eligible
     FROM salons salon
     LEFT JOIN salon_payment_settings settings ON settings.salon_id=salon.id
     LEFT JOIN salon_payment_accounts account
       ON account.salon_id=salon.id AND account.provider='razorpay'
     WHERE salon.id=$1`,
    [req.params.salonId],
  );
  if (!result.rowCount) return res.status(404).json({ error: "Salon not found" });
  const row = result.rows[0];
  res.json({
    onlinePaymentsEnabled: row.online_payments_enabled ?? false,
    advanceRequired: row.advance_required ?? false,
    advanceType: row.advance_type ?? "fixed",
    advanceValue: Number(row.advance_value ?? 0),
    accountStatus: row.account_status,
    settlementEligible: row.settlement_eligible,
    providerFeatureEnabled: Boolean(paymentConfig.customerOnlinePaymentsEnabled
      && paymentConfig.razorpayRouteEnabled),
  });
}));

app.patch("/api/salons/:salonId/payment-settings", get(async (req, res) => {
  await authorizeSalon(req, req.params.salonId, ["owner"]);
  assert(typeof req.body.onlinePaymentsEnabled === "boolean"
    && typeof req.body.advanceRequired === "boolean"
    && ["fixed", "percent"].includes(req.body.advanceType),
  "Valid online payment settings are required", 400);
  const advanceValue = Number(req.body.advanceValue);
  assert(Number.isFinite(advanceValue) && advanceValue >= 0
    && Math.abs(advanceValue * 100 - Math.round(advanceValue * 100)) < 1e-8
    && (req.body.advanceType !== "percent" || advanceValue <= 100),
  "Advance value must be non-negative and percentages cannot exceed 100", 400);
  if (!postgresMode) return res.status(503).json({ error: "Payment settings require PostgreSQL storage" });
  if (req.body.advanceRequired && advanceValue <= 0) {
    return res.status(400).json({ error: "A required advance must be greater than zero" });
  }
  const result = await pgRepositories.pool.query(
    `INSERT INTO salon_payment_settings(
       salon_id,online_payments_enabled,advance_required,advance_type,advance_value,updated_by,updated_at
     ) VALUES($1,$2,$3,$4,$5,$6,now())
     ON CONFLICT(salon_id) DO UPDATE SET
       online_payments_enabled=EXCLUDED.online_payments_enabled,
       advance_required=EXCLUDED.advance_required,
       advance_type=EXCLUDED.advance_type,
       advance_value=EXCLUDED.advance_value,
       updated_by=EXCLUDED.updated_by,
       updated_at=now()
     RETURNING online_payments_enabled,advance_required,advance_type,advance_value`,
    [req.params.salonId, req.body.onlinePaymentsEnabled, req.body.advanceRequired,
      req.body.advanceType, advanceValue, req.auth.id],
  );
  res.json({
    onlinePaymentsEnabled: result.rows[0].online_payments_enabled,
    advanceRequired: result.rows[0].advance_required,
    advanceType: result.rows[0].advance_type,
    advanceValue: Number(result.rows[0].advance_value),
  });
}));

app.get("/api/salons/:salonId/payments", get(async (req, res) => {
  await authorizeSalon(req, req.params.salonId, ["owner"]);
  if (!postgresMode) return res.json([]);
  const result = await pgRepositories.pool.query(
    `SELECT p.id,p.branch_id,p.visit_id,p.customer_id,p.amount_inr,p.amount_paise,p.currency,
            p.status,p.payment_type,p.payment_method,p.provider_ref,p.created_at,
            a.service_total_paise,a.remaining_paise,t.settlement_status,t.amount_paise AS transfer_paise,
            t.status AS transfer_status,t.updated_at AS transfer_updated_at
     FROM payments p
     LEFT JOIN payment_attempts a ON a.id=p.payment_attempt_id AND a.salon_id=p.salon_id
     LEFT JOIN payment_transfers t ON t.payment_id=p.id AND t.salon_id=p.salon_id
     WHERE p.salon_id=$1 ORDER BY p.created_at DESC`,
    [req.params.salonId],
  );
  res.json(apiRows(result.rows));
}));

app.get("/api/subscription-plans", get(async (_req, res) => {
  if (!postgresMode) return res.json([]);
  const result = await pgRepositories.pool.query(
    `SELECT id,name,price_paise,billing_interval,trial_duration_days,grace_period_days,
            max_branches,beta_access,
            (beta_access AND EXISTS(SELECT 1 FROM platform_payment_settings WHERE id=1 AND beta_access_enabled)) AS beta_available,
            (recurring_enabled AND $1::boolean) AS recurring_enabled,recurring_total_count
     FROM subscription_plans WHERE active=true ORDER BY price_paise,id`,
    [paymentConfig.razorpaySubscriptionsEnabled],
  );
  res.json(apiRows(result.rows));
}));

app.get("/api/salons/:salonId/subscription", get(async (req, res) => {
  await authorizeSalon(req, req.params.salonId, ["owner"]);
  if (!postgresMode) return res.json({ subscription: null, transactions: [] });
  const subscription = await pgRepositories.pool.query(
    `SELECT subscription.id,subscription.salon_id,subscription.plan_id,subscription.status,
            subscription.starts_at,subscription.ends_at,subscription.auto_renew,
            subscription.provider_subscription_id,subscription.provider_authorization_url,
            subscription.cancelled_at,subscription.cancel_at_cycle_end,subscription.grace_ends_at,
            subscription.consented_at,subscription.updated_at,plan.name AS plan_name,
            plan.price_paise,plan.billing_interval,plan.grace_period_days
     FROM subscriptions subscription
     LEFT JOIN subscription_plans plan ON plan.id=subscription.plan_id
     WHERE subscription.salon_id=$1
     ORDER BY subscription.ends_at DESC NULLS FIRST,subscription.starts_at DESC NULLS LAST
     LIMIT 1`,
    [req.params.salonId],
  );
  const transactions = await pgRepositories.pool.query(
    `SELECT id,subscription_id,payment_attempt_id,amount_paise,currency,status,provider_payment_id,created_at
     FROM subscription_transactions WHERE salon_id=$1 ORDER BY created_at DESC LIMIT 100`,
    [req.params.salonId],
  );
  const { rows: [settings] } = await pgRepositories.pool.query(
    "SELECT beta_access_enabled, subscription_enforcement_enabled FROM platform_payment_settings WHERE id=1",
  );
  res.json({
    subscription: apiRow(subscription.rows[0] || null), transactions: apiRows(transactions.rows),
    betaAccess: Boolean(settings?.beta_access_enabled),
    enforcement: Boolean(paymentConfig.subscriptionEnforcementEnabled && settings?.subscription_enforcement_enabled),
    checkoutEnabled: Boolean(paymentConfig.enabled && paymentConfig.ownerSubscriptionsEnabled),
  });
}));

app.post("/api/subscriptions/orders", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  if (!paymentService) return res.status(503).json({ error: "Subscriptions are unavailable" });
  assert(await paymentService.consumeRateLimit(req.auth.id, "subscription_order", {
    limit: 10, windowSeconds: 300,
  }), "Too many subscription attempts. Please wait before trying again.", 429);
  assert(typeof req.body.salonId === "string" && typeof req.body.planId === "string",
    "salonId and planId are required", 400);
  await authorizeSalon(req, req.body.salonId, ["owner"]);
  const result = await paymentService.createSubscriptionOrder({
    customerId: req.auth.id,
    salonId: req.body.salonId,
    planId: req.body.planId,
    idempotencyKey: req.get("Idempotency-Key"),
  });
  res.status(result.betaAccess ? 200 : 201).json(result);
}));

app.post("/api/subscriptions/recurring", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  if (!paymentService) return res.status(503).json({ error: "Subscriptions are unavailable" });
  assert(await paymentService.consumeRateLimit(req.auth.id, "subscription_order", {
    limit: 10, windowSeconds: 300,
  }), "Too many subscription attempts. Please wait before trying again.", 429);
  assert(typeof req.body.salonId === "string" && typeof req.body.planId === "string"
    && req.body.autoRenew === true && req.body.consentVersion === "recurring-v1",
  "Explicit recurring billing consent is required", 400);
  await authorizeSalon(req, req.body.salonId, ["owner"]);
  const result = await paymentService.createRecurringSubscription({
    customerId: req.auth.id,
    salonId: req.body.salonId,
    planId: req.body.planId,
    idempotencyKey: req.get("Idempotency-Key"),
    autoRenew: req.body.autoRenew,
    consentVersion: req.body.consentVersion,
  });
  res.status(result.duplicate ? 200 : 201).json(result);
}));

app.post("/api/subscriptions/:id/verify", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  if (!paymentService) return res.status(503).json({ error: "Subscription verification is unavailable" });
  const { salonId, providerSubscriptionId, paymentId, signature } = req.body;
  assert(typeof salonId === "string" && typeof providerSubscriptionId === "string"
    && typeof paymentId === "string" && typeof signature === "string",
  "Subscription verification details are required", 400);
  await authorizeSalon(req, salonId, ["owner"]);
  res.json(await paymentService.verifyRecurringAuthorization({
    subscriptionId: req.params.id,
    salonId,
    actorId: req.auth.id,
    providerSubscriptionId,
    paymentId,
    signature,
  }));
}));

app.post("/api/subscriptions/:id/reconcile", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  if (!paymentService) return res.status(503).json({ error: "Subscription reconciliation is unavailable" });
  assert(typeof req.body.salonId === "string", "salonId is required", 400);
  await authorizeSalon(req, req.body.salonId, ["owner"]);
  res.json(await paymentService.reconcileRecurringSubscription({
    subscriptionId: req.params.id,
    salonId: req.body.salonId,
    actorId: req.auth.id,
  }));
}));

app.post("/api/subscriptions/:id/cancel", get(async (req, res) => {
  assert(req.auth.role === "owner", "Forbidden", 403);
  if (!paymentService) return res.status(503).json({ error: "Subscription cancellation is unavailable" });
  assert(typeof req.body.salonId === "string" && typeof req.body.cancelAtCycleEnd === "boolean",
    "salonId and cancellation timing are required", 400);
  await authorizeSalon(req, req.body.salonId, ["owner"]);
  res.json(await paymentService.cancelRecurringSubscription({
    subscriptionId: req.params.id,
    salonId: req.body.salonId,
    actorId: req.auth.id,
    cancelAtCycleEnd: req.body.cancelAtCycleEnd,
  }));
}));

app.get("/api/admin/subscription-plans", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (!postgresMode) return res.json([]);
  const result = await pgRepositories.pool.query(
    `SELECT id,name,price_paise,billing_interval,trial_duration_days,grace_period_days,
            max_branches,beta_access,active,recurring_enabled,recurring_total_count,razorpay_plan_id
     FROM subscription_plans ORDER BY id`,
  );
  res.json(apiRows(result.rows));
}));

app.get("/api/admin/payment-settings", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (!postgresMode) return res.json({ betaAccessEnabled: false });
  const result = await pgRepositories.pool.query(
    "SELECT beta_access_enabled,subscription_enforcement_enabled,platform_commission_enabled,platform_commission_basis_points FROM platform_payment_settings WHERE id=1",
  );
  if (!result.rowCount) return res.status(503).json({ error: "Platform payment settings are not initialized" });
  res.json(apiRow(result.rows[0]));
}));

app.patch("/api/admin/payment-settings", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(postgresMode, "Platform payment settings require PostgreSQL storage", 503);
  assert(typeof req.body.betaAccessEnabled === "boolean", "betaAccessEnabled must be a boolean", 400);
  const client = await pgRepositories.pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    result = await client.query(
      `UPDATE platform_payment_settings
       SET beta_access_enabled=$1,updated_by=$2,updated_at=now()
       WHERE id=1
       RETURNING beta_access_enabled,subscription_enforcement_enabled,
                 platform_commission_enabled,platform_commission_basis_points`,
      [req.body.betaAccessEnabled, req.auth.id],
    );
    if (!result.rowCount) {
      const error = new Error("Platform payment settings are not initialized");
      error.status = 503;
      throw error;
    }
    await client.query(
      `INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details)
       VALUES(gen_random_uuid(),$1,'platform_beta_access_updated','platform_payment_settings','1',$2)`,
      [req.auth.id, { betaAccessEnabled: req.body.betaAccessEnabled }],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  res.json(apiRow(result.rows[0]));
}));

app.post("/api/admin/subscription-plans", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(postgresMode, "Subscription plans require PostgreSQL storage", 503);
  const {
    name, pricePaise, billingInterval, trialDurationDays, gracePeriodDays,
    maxBranches, betaAccess, recurringEnabled = false, razorpayPlanId = null,
    recurringTotalCount = 999,
  } = req.body;
  assert(typeof name === "string" && name.trim().length >= 2 && name.trim().length <= 80
    && Number.isSafeInteger(pricePaise) && pricePaise >= 0 && pricePaise <= 999999999999
    && ["month", "year"].includes(billingInterval)
    && Number.isInteger(trialDurationDays) && trialDurationDays >= 0 && trialDurationDays <= 365
    && Number.isInteger(gracePeriodDays) && gracePeriodDays >= 0 && gracePeriodDays <= 365
    && (maxBranches === null || (Number.isInteger(maxBranches) && maxBranches > 0))
    && typeof betaAccess === "boolean"
    && typeof recurringEnabled === "boolean"
    && (razorpayPlanId === null || typeof razorpayPlanId === "string")
    && Number.isInteger(recurringTotalCount) && recurringTotalCount >= 1 && recurringTotalCount <= 999,
  "Invalid subscription plan details", 400);
  const normalizedRazorpayPlanId = typeof razorpayPlanId === "string" ? razorpayPlanId.trim() || null : null;
  assert(recurringEnabled
    ? pricePaise > 0 && !betaAccess && /^plan_[A-Za-z0-9]{6,64}$/.test(normalizedRazorpayPlanId || "")
    : normalizedRazorpayPlanId === null,
  "Recurring plans require a paid plan and a valid Razorpay plan ID", 400);
  const result = await pgRepositories.pool.query(
    `INSERT INTO subscription_plans(
       name,price_inr,price_paise,billing_interval,trial_duration_days,grace_period_days,
       max_branches,beta_access,active,recurring_enabled,recurring_total_count,razorpay_plan_id
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,$11) RETURNING *`,
    [name.trim(), (pricePaise / 100).toFixed(2), pricePaise, billingInterval,
      trialDurationDays, gracePeriodDays, maxBranches, betaAccess,
      recurringEnabled, recurringTotalCount, normalizedRazorpayPlanId],
  );
  await pgRepositories.pool.query(
    `INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details)
     VALUES(gen_random_uuid(),$1,'subscription_plan_created','subscription_plan',$2,$3)`,
    [req.auth.id, result.rows[0].id, { name: name.trim(), pricePaise, billingInterval, recurringEnabled }],
  );
  res.status(201).json(apiRow(result.rows[0]));
}));

app.patch("/api/admin/subscription-plans/:id", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(postgresMode, "Subscription plans require PostgreSQL storage", 503);
  const {
    name, pricePaise, billingInterval, trialDurationDays, gracePeriodDays,
    maxBranches, betaAccess, active,
  } = req.body;
  assert(typeof name === "string" && name.trim().length >= 2 && name.trim().length <= 80
    && Number.isSafeInteger(pricePaise) && pricePaise >= 0 && pricePaise <= 999999999999
    && ["month", "year"].includes(billingInterval)
    && Number.isInteger(trialDurationDays) && trialDurationDays >= 0 && trialDurationDays <= 365
    && Number.isInteger(gracePeriodDays) && gracePeriodDays >= 0 && gracePeriodDays <= 365
    && (maxBranches === null || (Number.isInteger(maxBranches) && maxBranches > 0))
    && typeof betaAccess === "boolean" && typeof active === "boolean",
  "Invalid subscription plan details", 400);
  const currentPlan = await pgRepositories.pool.query(
    "SELECT recurring_enabled,recurring_total_count,razorpay_plan_id FROM subscription_plans WHERE id=$1",
    [req.params.id],
  );
  if (!currentPlan.rowCount) return res.status(404).json({ error: "Subscription plan not found" });
  const recurringEnabled = Object.hasOwn(req.body, "recurringEnabled")
    ? req.body.recurringEnabled : currentPlan.rows[0].recurring_enabled;
  const razorpayPlanId = Object.hasOwn(req.body, "razorpayPlanId")
    ? req.body.razorpayPlanId : currentPlan.rows[0].razorpay_plan_id;
  const recurringTotalCount = Object.hasOwn(req.body, "recurringTotalCount")
    ? req.body.recurringTotalCount : currentPlan.rows[0].recurring_total_count;
  assert(typeof recurringEnabled === "boolean"
    && (razorpayPlanId === null || typeof razorpayPlanId === "string")
    && Number.isInteger(recurringTotalCount) && recurringTotalCount >= 1 && recurringTotalCount <= 999,
  "Invalid recurring subscription plan details", 400);
  const normalizedRazorpayPlanId = typeof razorpayPlanId === "string" ? razorpayPlanId.trim() || null : null;
  assert(recurringEnabled
    ? pricePaise > 0 && !betaAccess && /^plan_[A-Za-z0-9]{6,64}$/.test(normalizedRazorpayPlanId || "")
    : normalizedRazorpayPlanId === null,
  "Recurring plans require a paid plan and a valid Razorpay plan ID", 400);
  const result = await pgRepositories.pool.query(
    `UPDATE subscription_plans SET name=$2,price_inr=$3,price_paise=$4,billing_interval=$5,
       trial_duration_days=$6,grace_period_days=$7,max_branches=$8,beta_access=$9,active=$10,
       recurring_enabled=$11,recurring_total_count=$12,razorpay_plan_id=$13
     WHERE id=$1 RETURNING *`,
    [req.params.id, name.trim(), (pricePaise / 100).toFixed(2), pricePaise,
      billingInterval, trialDurationDays, gracePeriodDays, maxBranches, betaAccess, active,
      recurringEnabled, recurringTotalCount, normalizedRazorpayPlanId],
  );
  await pgRepositories.pool.query(
    `INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details)
     VALUES(gen_random_uuid(),$1,'subscription_plan_updated','subscription_plan',$2,$3)`,
    [req.auth.id, req.params.id, { name: name.trim(), pricePaise, billingInterval, active, recurringEnabled }],
  );
  res.json(apiRow(result.rows[0]));
}));

app.get("/api/admin/payments", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (!postgresMode) return res.json({ attempts: [], transfers: [] });
  const [attempts, transfers] = await Promise.all([
    pgRepositories.pool.query(
      `SELECT id,salon_id,branch_id,customer_id,purpose,amount_paise,currency,status,
              provider_order_id,provider_payment_id,expires_at,created_at
       FROM payment_attempts ORDER BY created_at DESC LIMIT 200`,
    ),
    pgRepositories.pool.query(
      `SELECT id,payment_id,salon_id,provider_transfer_id,amount_paise,currency,status,
              settlement_status,provider_settlement_id,failure_code,created_at,updated_at
       FROM payment_transfers ORDER BY created_at DESC LIMIT 200`,
    ),
  ]);
  res.json({ attempts: apiRows(attempts.rows), transfers: apiRows(transfers.rows) });
}));

app.get("/api/admin/payment-reconciliation", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (!postgresMode) return res.json([]);
  const cases = await pgRepositories.pool.query(
    `SELECT id,payment_attempt_id,salon_id,customer_id,amount_paise,provider_payment_id,
            reason,status,attempt_count,refund_status,provider_refund_id,last_error_code,
            created_at,updated_at,resolved_at
     FROM payment_reconciliation_cases
     WHERE status <> 'resolved'
       AND (status IN ('pending','processing','refund_pending','manual_review')
         OR refund_status IN ('pending','reconciliation_required'))
     ORDER BY created_at DESC LIMIT 200`,
  );
  res.json(apiRows(cases.rows));
}));

app.post("/api/admin/payment-reconciliation/:id/reconcile", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (!paymentService) return res.status(503).json({ error: "Payment reconciliation is unavailable" });
  res.json(await paymentService.reconcilePaymentCase({
    caseId: req.params.id,
    actorId: req.auth.id,
  }));
}));

app.post("/api/admin/payment-reconciliation/:id/refund", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (!paymentService) return res.status(503).json({ error: "Payment refunds are unavailable" });
  res.status(202).json(await paymentService.refundReconciliationCase({
    caseId: req.params.id,
    actorId: req.auth.id,
  }));
}));

app.patch("/api/barbers/:id", get(async (req, res) => {
  assert(req.auth.role === "owner", "Salon owner access required", 403);
  assert(req.body?.active === false, "A barber can only be removed from the active team", 400);
  if (postgresMode) {
    const found = await pgRepositories.pool.query(
      "SELECT salon_id,branch_id FROM barbers WHERE id=$1",
      [req.params.id],
    );
    assert(found.rowCount, "Barber not found", 404);
    await authorizeSalon(req, found.rows[0].salon_id, ["owner"], found.rows[0].branch_id || null);
    const removed = await pgRepositories.barbers.deactivate(req.params.id, req.auth.id);
    await refreshPgSalonReadiness(found.rows[0].salon_id);
    return res.json(apiRow(removed));
  }

  const removed = await mutate(async () => {
    const data = await readData();
    const barber = (data.barbers || []).find(item => item.id === req.params.id);
    assert(barber, "Barber not found", 404);
    await authorizeSalon(req, barber.salonId, ["owner"], barber.branchId || null);
    assert(barber.active !== false, "Barber is already removed from the team", 409);
    const appointment = (data.appointments || []).find(item =>
      item.salonId === barber.salonId && item.barberId === barber.id
      && !TERMINAL_VISIT_STATUSES.includes(item.status)
      && Date.parse(item.startsAt || item.startAt || item.starts_at) > Date.now());
    assert(!appointment, "Reassign or cancel this barber's future appointments before removing them", 409);
    const visit = (data.visits || []).find(item =>
      item.salonId === barber.salonId && item.assignedBarberId === barber.id
      && ACTIVE_VISIT_STATUSES.includes(item.status));
    assert(!visit, "Complete or reassign this barber's active visits before removing them", 409);
    barber.active = false;
    barber.updatedAt = now();
    data.salonMembers = (data.salonMembers || []).filter(item =>
      !(item.salonId === barber.salonId && item.userId === barber.userId && item.role === "barber"));
    audit(data, req.auth.id, "barber_removed", "barber", barber.id, { historyPreserved: true });
    refreshJsonSalonReadiness(data, barber.salonId);
    await writeData(data);
    return { id: barber.id, active: false };
  });
  res.json(removed);
}));

if (!postgresMode) {
  for (const collection of ["salons", "services", "barbers"]) {
    app.get(`/api/${collection}`, get(async (req,res)=>{
      const data=await readData();
      const visible=data[collection].filter(item=>{
        const id=collection==="salons"?item.id:item.salonId;
        if(req.query.salonId && id!==req.query.salonId)return false;
        const salon=data.salons.find(s=>s.id===id);
        const branch=item.branchId && data.branches?.find(b=>b.id===item.branchId && b.salonId===id);
        if(!salon || (item.branchId && !branch))return false;
        return req.auth?.role==="super_admin" || !!req.auth && data.salonMembers?.some(m=>m.userId===req.auth?.id && m.salonId===id &&
          ["owner","staff"].includes(m.role) && (!m.branchId || m.branchId===item.branchId)) ||
          (salon.status==="active" && (includeDemoSalons || !salon.demoTestId) && item.active!==false &&
            (!branch || (branch.active!==false && (!branch.status || branch.status==="active"))));
      });
      res.set("Cache-Control","private, no-store").json(visible.map(item=>publicRecord(collection,item)));
    }));
  }
  for (const collection of ["visits", "appointments", "notifications", "payments", "subscriptions", "reviews", "complaints", "auditLogs"]) {
    app.get(`/api/${collection}`, get(async (req, res) => res.json(await listJsonResource(req, collection))));
  }
  app.post("/api/salons", get(async (req, res) => {
    assert(["owner", "super_admin"].includes(req.auth.role), "Forbidden", 403);
    const ownerId = req.auth.role === "owner" ? req.auth.id : req.body.ownerId;
    const coordinates = validateCoordinates(req.body.latitude, req.body.longitude);
    const data = await readData();
    const item = { id: id(), createdAt: now(), ...req.body, ...(coordinates || {}), ownerId,
      status: req.auth.role==="owner" ? "pending" : req.body.status || "active" };
    data.salons.push(item);
    if (ownerId && req.auth.role === "owner") {
      data.salonMembers.push({ salonId: item.id, userId: ownerId, role: "owner" });
    }
    audit(data, req.auth.id, "admin_salon_created", "salon", item.id, {});
    await writeData(data);
    res.status(201).json(item);
  }));
  app.patch("/api/me/salons/:salonId/profile", get(async (req, res) => {
    assert(req.auth.role === "owner", "Salon owner access required", 403);
    const updates = normalizeSalonProfile(req.body);
    await authorizeSalon(req, req.params.salonId, ["owner"]);
    const updated = await mutate(async () => {
      const data = await readData();
      const salon = (data.salons || []).find((item) => item.id === req.params.salonId);
      assert(salon, "Salon not found", 404);
      salon.name = updates.name;
      if (updates.description !== undefined) salon.description = updates.description;
      if (updates.businessPhone !== undefined) salon.businessPhone = updates.businessPhone;
      if (updates.businessEmail !== undefined) salon.businessEmail = updates.businessEmail;
      salon.updatedAt = now();
      audit(data, req.auth.id, "salon_profile_updated", "salon", salon.id,
        { changedFields: Object.keys(updates) });
      await writeData(data);
      return salon;
    });
    res.json(updated);
  }));
  for (const collection of ["services", "barbers"]) {
    app.post(`/api/${collection}`, get(async (req, res) => {
      await authorizeSalon(req, req.body.salonId, ["owner", "staff"], req.body.branchId || null);
      if (collection === "barbers" && req.body.userId) {
        return res.status(400).json({error:"Barber accounts must be provisioned and linked through the trusted onboarding process"});
      }
      if (collection === "services") {
        const {name}=normalizeServiceUpdate(req.body);
        assert(name,"Service name is required",400);
        const {salonId,branchId}=req.body;
        return mutate(async()=>{
          const data=await readData();
          assert(!branchId || data.branches.some(b=>b.id===branchId && b.salonId===salonId),"Invalid branch",400);
          const key=value=>value.trim().replace(/\s+/g," ").toLowerCase();
          assert(!data.services.some(item=>item.salonId===salonId && (!branchId||!item.branchId||item.branchId===branchId)
            && key(item.name)===key(name)),"Service already exists. Check inactive services too.",409);
          return create(collection,req,res,{name});
        });
      }
      if (collection === "barbers") {
        const {name, salonId, branchId, serviceIds = []} = req.body;
        assert(typeof name === "string" && name.trim() && Array.isArray(serviceIds), "Valid name and skills required",400);
        return mutate(async () => {
          const data = await readData();
          assert(!branchId || data.branches.some(b=>b.id===branchId && b.salonId===salonId),"Invalid branch",400);
          assert(!data.barbers.some(b=>b.salonId===salonId && (b.branchId||null)===(branchId||null)
            && b.name.trim().toLowerCase()===name.trim().toLowerCase()),"Duplicate barber",409);
          assert(serviceIds.every(id=>data.services.some(item=>item.id===id && item.salonId===salonId && item.active!==false
            && (!item.branchId || item.branchId===branchId))),"Invalid service for barber",400);
          const details=await staffDetails(req.body);
          assert(!details.contactPhone||!data.barbers.some(b=>b.salonId===salonId&&b.contactPhone===details.contactPhone),"Duplicate barber",409);
          if(details.useBusinessHours)details.schedules=data.salonWorkingHours.filter(h=>h.salonId===salonId&&h.branchId===branchId).map(h=>({weekday:h.weekday,startsAt:h.opensAt,endsAt:h.closesAt}));
          req.body={...req.body,name:name.trim(),salonId,branchId,serviceIds,...details};
          return create(collection,req,res);
        });
      }
      await create(collection, req, res);
    }));
  }
  app.patch("/api/services/:id",get(async(req,res)=>{
    const updates=normalizeServiceUpdate(req.body);
    const updated=await mutate(async()=>{
      const data=await readData();
      const service=(data.services||[]).find((item)=>item.id===req.params.id);
      assert(service,"Service not found",404);
      await authorizeSalon(req,service.salonId,["owner","staff"],service.branchId||null);
      if(updates.name){
        const key=value=>value.trim().replace(/\s+/g," ").toLowerCase();
        assert(!data.services.some(s=>s.id!==service.id&&s.salonId===service.salonId&&(!service.branchId||!s.branchId||s.branchId===service.branchId)&&key(s.name)===key(updates.name)),"Service already exists",409);
      }
      for(const row of [...data.appointments,...data.visits]){
        if(row.salonId===service.salonId&&(row.serviceIds||[row.serviceId]).includes(service.id))captureServiceTerms(data,row);
      }
      if(updates.description!==undefined)service.description=updates.description;
      if (updates.name!==undefined) service.name=updates.name;
      if (updates.durationMinutes!==undefined) {
        service.duration=updates.durationMinutes;
        service.durationMinutes=updates.durationMinutes;
      }
      if (updates.priceInr!==undefined) {
        service.price=updates.priceInr;
        service.priceInr=updates.priceInr;
      }
      if (updates.active!==undefined) service.active=updates.active;
      if (Object.hasOwn(updates,"categoryId")) service.categoryId=updates.categoryId;
      service.updatedAt=now();
      audit(data,req.auth.id,"service_updated","service",service.id,{changedFields:Object.keys(updates)});
      refreshJsonSalonReadiness(data, service.salonId);
      await writeData(data);
      return service;
    });
    res.json(updated);
  }));
  for (const collection of ["notifications", "subscriptions", "complaints"]) {
    app.post(`/api/${collection}`, get(async (req, res) => {
      if(collection==="notifications") assert(!["support_case_update","salon_created"].includes(req.body.type),"Reserved notification",403);
      if (collection === "complaints") {
        assert(req.body.type!=="owner_support","Use owner support",403);
        assert(req.auth.role === "customer", "Forbidden", 403);
        req.body.customerId = req.auth.id;
      } else {
        assert(["owner", "staff", "super_admin"].includes(req.auth.role), "Forbidden", 403);
        if (req.body.salonId) await authorizeSalon(req, req.body.salonId, ["owner", "staff"]);
      }
      await create(collection, req, res);
    }));
  }
} else {
  for (const collection of ["salons","services","barbers"]) {
    const salon=collection==="salons";
    const columns=collection==="barbers"?"r.id,r.salon_id,r.branch_id,r.name,COALESCE((SELECT id FROM image_assets WHERE barber_id=r.id),CASE WHEN r.avatar IS NOT NULL THEN r.id END) AS photo_id,r.active,r.created_at,r.updated_at,ARRAY(SELECT bs.service_id FROM barber_services bs WHERE bs.barber_id=r.id) AS service_ids":"r.*";
    const source=salon?"salons r JOIN salons s ON s.id=r.id":
      `${collection} r JOIN salons s ON s.id=r.salon_id LEFT JOIN salon_branches b ON b.id=r.branch_id AND b.salon_id=s.id`;
    app.get("/api/"+collection,get(async(req,res)=>{
      const result=await pgRepositories.pool.query(
        `SELECT ${columns} FROM ${source}
         WHERE ($1::text IS NULL OR s.id::text=$1)
         ${salon?"":"AND (r.branch_id IS NULL OR b.id IS NOT NULL)"}
         AND (($2::boolean OR EXISTS (SELECT 1 FROM salon_members m WHERE m.salon_id=s.id AND m.user_id=$3
                AND m.role IN ('owner','staff') ${salon?"":"AND (m.branch_id IS NULL OR m.branch_id=r.branch_id)"}))
            OR (s.status='active' AND ($4 OR to_jsonb(s)->>'demo_test_id' IS NULL)
                ${salon?"":"AND r.active AND COALESCE(to_jsonb(b)->>'status','active')='active' AND COALESCE(to_jsonb(b)->>'active','true')='true'"}))
         ORDER BY r.name`,[req.query.salonId||null,req.auth?.role==="super_admin",req.auth?.id||null,!!includeDemoSalons]);
      res.set("Cache-Control","private, no-store").json(apiRows(result.rows).map(row=>publicRecord(collection,row)));
    }));
  }
  app.post("/api/salons", get(async (req,res) => {
    assert(["owner", "super_admin"].includes(req.auth.role), "Forbidden", 403);
    const coordinates = validateCoordinates(req.body.latitude, req.body.longitude);
    const client = await pgRepositories.pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      result = await client.query(
        `INSERT INTO salons(id,name,address,timezone,status,latitude,longitude,locality,city,pin_code,created_at)
         VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11,now())) RETURNING *`,
        [req.body.id || "", req.body.name, req.body.address || null, req.body.timezone || "Asia/Kolkata",
          req.auth.role==="owner" ? "pending" : req.body.status || "pending", coordinates?.latitude ?? null, coordinates?.longitude ?? null,
          req.body.locality || null, req.body.city || null, req.body.pinCode || null, req.body.createdAt || null],
      );
      if (req.auth.role === "owner") {
        await client.query("INSERT INTO salon_members(salon_id,user_id,role) VALUES($1,$2,'owner')", [result.rows[0].id, req.auth.id]);
      }
      await client.query("INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'admin_salon_created','salon',$2,'{}')",[req.auth.id,result.rows[0].id]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    if (!result.rowCount) return res.status(409).json({error:"Duplicate salon"});
    res.status(201).json(apiRow(result.rows[0]));
  }));
  app.patch("/api/me/salons/:salonId/profile", get(async (req, res) => {
    assert(req.auth.role === "owner", "Salon owner access required", 403);
    const updates = normalizeSalonProfile(req.body);
    await authorizeSalon(req, req.params.salonId, ["owner"]);
    const client = await pgRepositories.pool.connect();
    let updated;
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE salons SET
           name=$1,
           description=COALESCE($2,description),
           business_phone=CASE WHEN $3 THEN $4 ELSE business_phone END,
           business_email=CASE WHEN $5 THEN $6 ELSE business_email END,
           updated_at=now()
         WHERE id=$7 RETURNING *`,
        [updates.name, updates.description ?? null,
          Object.hasOwn(updates, "businessPhone"), updates.businessPhone ?? null,
          Object.hasOwn(updates, "businessEmail"), updates.businessEmail ?? null,
          req.params.salonId],
      );
      assert(result.rowCount, "Salon not found", 404);
      updated = result.rows[0];
      await client.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         VALUES(gen_random_uuid(),$1,$2,'salon_profile_updated','salon',$1,$3)`,
        [req.params.salonId, req.auth.id, { changedFields: Object.keys(updates) }],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    res.json(apiRow(updated));
  }));
  app.post("/api/services", get(async (req,res) => {
    await authorizeSalon(req, req.body.salonId, ["owner", "staff"], req.body.branchId || null);
    const {name}=normalizeServiceUpdate(req.body);
    assert(name,"Service name is required",400);
    const result=await pgRepositories.services.create({...req.body,name});
    if (!result.rowCount) return res.status(409).json({error:"Duplicate service"});
    await pgRepositories.pool.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'admin_service_created','service',$3,'{}')",[req.body.salonId,req.auth.id,result.rows[0].id]);
    await refreshPgSalonReadiness(req.body.salonId);
    res.status(201).json(apiRow(result.rows[0]));
  }));
  app.patch("/api/services/:id",get(async(req,res)=>{
    const found=await pgRepositories.pool.query("SELECT salon_id,branch_id FROM services WHERE id=$1",[req.params.id]);
    if (!found.rowCount) return res.status(404).json({error:"Service not found"});
    await authorizeSalon(req,found.rows[0].salon_id,["owner","staff"],found.rows[0].branch_id||null);
    const updated=await pgRepositories.services.update(req.params.id,normalizeServiceUpdate(req.body),req.auth.id);
    await refreshPgSalonReadiness(found.rows[0].salon_id);
    res.json(apiRow(updated.rows[0]));
  }));
  app.post("/api/barbers", get(async (req,res) => {
    await authorizeSalon(req, req.body.salonId, ["owner", "staff"], req.body.branchId || null);
    if (req.body.userId) return res.status(400).json({error:"Barber accounts must be provisioned and linked through the trusted onboarding process"});
    assert(typeof req.body.name==="string" && req.body.name.trim() && Array.isArray(req.body.serviceIds ?? []),"Valid name and skills required",400);
    if(req.body.avatar)limitUpload(req.auth.id);
    const result=await pgRepositories.barbers.create({...req.body,actor:req.auth.id,...await staffDetails(req.body),name:req.body.name.trim()});
    if (!result.rowCount) return res.status(409).json({error:"Duplicate barber"});
    await pgRepositories.pool.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'admin_barber_created','barber',$3,'{}')",[req.body.salonId,req.auth.id,result.rows[0].id]);
    await refreshPgSalonReadiness(req.body.salonId);
    res.status(201).json(apiRow(result.rows[0]));
  }));
  app.get("/api/visits", get(async (req,res) => res.json(apiRows(await listPgResource(req, "visits")))));
  app.get("/api/appointments", get(async (req,res) => res.json(apiRows(await listPgResource(req, "appointments")))));
  app.get("/api/reviews", get(async (req,res) => res.json(apiRows(await listPgResource(req, "reviews")))));
  app.get("/api/payments", get(async (req,res) => res.json(apiRows(await listPgResource(req, "payments")))));
  app.post("/api/appointments", get(async (req,res) => {
    assert(req.auth.role === "customer", "Forbidden", 403);
    assert(req.body.customer && req.body.salonId && req.body.startAt
      && (req.body.serviceId || req.body.serviceIds?.length), "customer, salonId, service and startAt are required", 400);
    const serviceIds=req.body.serviceIds||(req.body.serviceId?[req.body.serviceId]:[]);
    res.status(201).json(apiRow(await pgRepositories.appointments.create({
      salonId:req.body.salonId,branchId:req.body.branchId||null,barberId:req.body.barberId||null,
      customer:req.body.customer,serviceIds,startAt:req.body.startAt,status:"requested",
      offerId:req.body.offerId||null,customerId:req.auth.id,actorId:req.auth.id,
    })));
  }));
  app.post("/api/engine/appointments", get(async (req,res) => {
    assert(["owner","staff"].includes(req.auth.role),"Forbidden",403);
    const serviceIds=req.body.serviceIds||(req.body.serviceId?[req.body.serviceId]:[]);
    assert(typeof req.body.customer==="string"&&req.body.customer.trim()&&req.body.salonId&&req.body.startAt&&serviceIds.length,
      "customer, salonId, service and startAt are required",400);
    await authorizeSalon(req,req.body.salonId,["owner","staff"],req.body.branchId||null);
    res.status(201).json(apiRow(await pgRepositories.appointments.create({
      salonId:req.body.salonId,branchId:req.body.branchId||null,barberId:req.body.barberId||null,
      customer:req.body.customer.trim(),serviceIds,startAt:req.body.startAt,customerId:null,actorId:req.auth.id,
    })));
  }));
  app.patch("/api/appointments/:id/reschedule", get(async (req,res) => {
    const found=await pgRepositories.appointments.find(req.params.id);
    if (!found.rowCount) return res.status(404).json({error:"Appointment not found"});
    const appointment=found.rows[0];
    if (req.auth.role==="customer") assert(appointment.customer_id===req.auth.id,"Forbidden",403);
    else await authorizeSalon(req,appointment.salon_id,["owner","staff"],appointment.branch_id||null);
    res.json(apiRow(await pgRepositories.appointments.reschedule(req.params.id,req.body,req.auth.id)));
  }));
  app.patch("/api/appointments/:id/status", get(async (req,res) => {
    const found = await pgRepositories.appointments.find(req.params.id);
    if (!found.rowCount) return res.status(404).json({ error: "Appointment not found" });
    const appointment = found.rows[0];
    assert(["requested","confirmed","cancelled","no_show","completed"].includes(req.body.status),"Invalid appointment status",400);
    if (req.auth.role === "customer") {
      assert(appointment.customer_id === req.auth.id && req.body.status === "cancelled", "Forbidden", 403);
    } else {
      await authorizeSalon(req, appointment.salon_id, ["owner", "staff", "barber"], appointment.branch_id || null);
    }
    if (req.body.status === "cancelled") {
      if (postgresMode && appointment.status === "payment_pending") {
        if (!paymentService) return res.status(503).json({ error: "The pending payment reservation cannot be safely cancelled" });
        const pendingAttempt = await pgRepositories.pool.query(
          "SELECT id,customer_id,purpose FROM payment_attempts WHERE appointment_id=$1",
          [req.params.id],
        );
        if (pendingAttempt.rows[0]?.purpose === "booking") {
          const cancelledPayment = await paymentService.cancelPaymentAttempt({
            attemptId: pendingAttempt.rows[0].id,
            customerId: pendingAttempt.rows[0].customer_id,
          });
          if (!cancelledPayment.cancelled) {
            return res.status(409).json({ error: "Payment was already captured; the appointment cannot be cancelled from this screen" });
          }
        }
      }
      return res.json(apiRow(await pgRepositories.appointments.cancel(req.params.id,req.auth.id)));
    }
    res.json(apiRow(await pgRepositories.appointments.setStatus(req.params.id,req.body.status,req.auth.id)));
  }));
  app.patch("/api/visits/:id/status", get(async (req,res) => {
    const found = await pgRepositories.visits.find(req.params.id);
    if (!found.rowCount) return res.status(404).json({ error: "Visit not found" });
    const visit = found.rows[0];
    assert(["requested","on_the_way","checked_in","waiting","assigned","serving","paused","completed","cancelled","no_show"].includes(req.body.status),"Invalid visit status",400);
    if (req.auth.role === "customer") {
      assert(visit.customer_id === req.auth.id && req.body.status === "cancelled", "Forbidden", 403);
    } else {
      await authorizeVisit(req, visit);
    }
    res.json(apiRow(await pgScheduling.setVisitStatus(req.params.id,req.body.status,req.auth.id)));
  }));
  for (const [collection,table] of [["notifications","notifications"],["subscriptions","subscriptions"],["complaints","complaints"]]) {
    app.get(`/api/${collection}`, get(async (req,res) => res.json(apiRows(await listPgResource(req, collection)))));
    app.post(`/api/${collection}`, get(async (req,res) => {
      if(collection==="notifications") assert(!["support_case_update","salon_created"].includes(req.body.type),"Reserved notification",403);
      if (collection === "complaints") {
        assert(req.body.type!=="owner_support","Use owner support",403);
        assert(req.auth.role === "customer", "Forbidden", 403);
        req.body.customerId = req.auth.id;
      } else {
        assert(["owner", "staff", "super_admin"].includes(req.auth.role), "Forbidden", 403);
        if (req.body.salonId) await authorizeSalon(req, req.body.salonId, ["owner", "staff"]);
      }
      const repositoryByTable={notifications:pgRepositories.notifications,payments:pgRepositories.payments,subscriptions:pgRepositories.subscriptions,reviews:pgRepositories.reviews,complaints:pgRepositories.complaints};
      const result=await repositoryByTable[table].create(req.body);
      if (req.body.salonId) await pgRepositories.pool.query(
        "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'{}')",
        [req.body.salonId,req.auth.id,`api_${collection}_created`,collection,result.rows[0].id],
      );
      res.status(201).json(apiRow(result.rows[0]));
    }));
  }
}

app.get("/api/me/saved-salons", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  if (postgresMode) {
    const result = await pgRepositories.savedSalons.listByUser(req.auth.id);
    return res.json(result.rows.map((row) => publicRecord("salons", apiRow(row))));
  }
  const data = await readData();
  const saved = (data.savedSalons || []).filter((item) => item.userId === req.auth.id);
  const salonsById = new Map(data.salons.map((salon) => [salon.id, salon]));
  return res.json(saved.flatMap((item) => {
    const salon = salonsById.get(item.salonId);
    return salon ? [{ ...publicRecord("salons", salon), savedAt: item.createdAt }] : [];
  }));
}));

app.put("/api/me/saved-salons/:salonId", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  if (postgresMode) {
    assert(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(req.params.salonId), "Invalid salon id", 400);
    await pgRepositories.savedSalons.saveForUser(req.auth.id, req.params.salonId);
  } else {
    await mutate(async () => {
      const data = await readData();
      if (!data.salons.some((salon) => salon.id === req.params.salonId)) {
        assert(false, "Salon not found", 404);
      }
      data.savedSalons ||= [];
      if (!data.savedSalons.some((item) => item.userId === req.auth.id && item.salonId === req.params.salonId)) {
        data.savedSalons.push({ userId: req.auth.id, salonId: req.params.salonId, createdAt: now() });
      }
      await writeData(data);
    });
  }
  res.status(204).end();
}));

app.delete("/api/me/saved-salons/:salonId", get(async (req, res) => {
  assert(req.auth.role === "customer", "Forbidden", 403);
  if (postgresMode) {
    assert(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(req.params.salonId), "Invalid salon id", 400);
    await pgRepositories.savedSalons.removeForUser(req.auth.id, req.params.salonId);
  } else {
    await mutate(async () => {
      const data = await readData();
      data.savedSalons ||= [];
      data.savedSalons = data.savedSalons.filter((item) =>
        item.userId !== req.auth.id || item.salonId !== req.params.salonId);
      await writeData(data);
    });
  }
  res.status(204).end();
}));

if (!postgresMode) {
  app.post("/api/visits", get(async (req, res) => {
    if (!req.body.customer || !req.body.salonId) return res.status(400).json({ error: "customer and salonId are required" });
    assert(req.auth.role === "customer", "Forbidden", 403);
    const visit=await mutate(async()=>{
      const data=await readData();
      const salon=data.salons.find((item)=>item.id===req.body.salonId);
      assert(salon,"Salon not found",404);
      const serviceIds=req.body.serviceIds||(req.body.serviceId?[req.body.serviceId]:[]);
      assert(serviceIds.length>0,"At least one service is required",400);
      assert(new Set(serviceIds).size===serviceIds.length,"Duplicate services are not allowed",400);
      const selectedServices=serviceIds.map((serviceId)=>data.services.find((service)=>service.id===serviceId&&service.salonId===req.body.salonId&&service.active!==false));
      assert(selectedServices.every(Boolean),"Invalid service",400);
      const serviceBranches=[...new Set(selectedServices.map((service)=>service.branchId).filter(Boolean))];
      assert(serviceBranches.length<=1&&(!serviceBranches.length||selectedServices.every((service)=>service.branchId)),"Services span multiple branches",400);
      const branchId=req.body.branchId||serviceBranches[0]||null;
      if (branchId) {
        assert((data.branches||data.salonBranches||[]).some((branch)=>branch.id===branchId&&branch.salonId===req.body.salonId),"Branch not found in salon",400);
        assert(!serviceBranches.length||serviceBranches[0]===branchId,"Service is not available at this branch",400);
      }
      if (req.body.preferredBarberId) {
        const barber=data.barbers.find((item)=>item.id===req.body.preferredBarberId&&item.salonId===req.body.salonId&&item.active!==false);
        assert(barber,"Barber not found in salon",400);
        assert(!barber.branchId||!branchId||barber.branchId===branchId,"Barber is assigned to another branch",409);
        assert(serviceIds.every((serviceId)=>hasSkill(barber,serviceId)),"Barber lacks requested skill",409);
      }
      assert(!data.visits.some((item)=>item.salonId===req.body.salonId
        && sameVisitCustomer(item,req.auth.id,req.body.customer)
        && ACTIVE_VISIT_STATUSES.includes(item.status)),"Customer already has an active visit",409);
      const item={
        id:id(),salonId:req.body.salonId,branchId,
        customer:req.body.customer.trim(),customerId:req.auth.id,
        channel:req.body.channel==="qr"?"qr":"walk_in",serviceIds:[...serviceIds],serviceId:serviceIds[0],
        preferredBarberId:req.body.preferredBarberId||null,status:"checked_in",
        physicalCheckedIn:true,createdAt:now(),updatedAt:now(),
      };
      captureServiceTerms(data,item,[]);
      data.visits.push(item);
      audit(data,req.auth.id,"visit_created","visit",item.id,{channel:item.channel});
      await writeData(data);
      return item;
    });
    res.status(201).json(visit);
  }));
} else {
  app.post("/api/visits", get(async (req,res) => {
    if (!req.body.customer || !req.body.salonId) return res.status(400).json({error:"customer and salonId are required"});
    assert(req.auth.role === "customer", "Forbidden", 403);
    const result=await pgScheduling.createVisit({...req.body,customerId:req.auth.id,actorId:req.auth.id,status:"checked_in",physicalCheckedIn:true});
    res.status(201).json(apiRow(result));
  }));
}

app.patch("/api/visits/:id/status", get(async (req, res) => {
  if (postgresMode) return;
  const data = await readData();
  const visit = data.visits.find((item) => item.id === req.params.id);
  if (!visit) return res.status(404).json({ error: "Visit not found" });
  assert(["requested","on_the_way","checked_in","waiting","assigned","serving","paused","completed","cancelled","no_show"].includes(req.body.status),"Invalid visit status",400);
  if (req.auth.role === "customer") {
    assert(visit.customerId === req.auth.id && req.body.status === "cancelled", "Forbidden", 403);
  } else {
    await authorizeVisit(req, visit);
  }
  const updated=await mutate(async()=>{
    const currentData=await readData();
    const current=currentData.visits.find((item)=>item.id===req.params.id);
    assert(current,"Visit not found",404);
    validateTransition(current,req.body.status);
    current.status=req.body.status;
    if (current.status==="serving") current.startedAt ||= now();
    checkJsonVisit(currentData,current);
    if (req.body.status==="checked_in") {
      current.physicalCheckedIn=true;
      current.checkedInAt=now();
    }
    current.updatedAt=now();
    if (current.appointmentId&&["completed","cancelled","no_show"].includes(req.body.status)) {
      const appointment=currentData.appointments.find((item)=>item.id===current.appointmentId);
      if (appointment) {
        appointment.status=req.body.status;
        appointment.updatedAt=now();
      }
    }
    audit(currentData,req.auth.id,`status_${req.body.status}`,"visit",current.id);
    await writeData(currentData);
    return current;
  });
  res.json(updated);
}));

async function createJsonAppointment(req,res,staffCreated=false) {
  const {customer,salonId,startAt}=req.body;
  const serviceIds=req.body.serviceIds||(req.body.serviceId?[req.body.serviceId]:[]);
  assert(typeof customer==="string"&&customer.trim()&&salonId&&startAt&&serviceIds.length,
    "customer, salonId, service and startAt are required",400);
  if (staffCreated) {
    assert(["owner","staff"].includes(req.auth.role),"Forbidden",403);
    await authorizeSalon(req,salonId,["owner","staff"],req.body.branchId||null);
  } else assert(req.auth.role==="customer","Forbidden",403);
  const parsedStart=new Date(startAt);
  assert(!Number.isNaN(parsedStart.getTime())&&parsedStart.getTime()>Date.now(),"A future startAt is required",400);
  const customerId=staffCreated?null:req.auth.id;
  const appointment=await mutate(async()=>{
    const data=await readData();
    const salon=data.salons.find((item)=>item.id===salonId);
    assert(salon,"Salon not found",404);
    const branch=req.body.branchId&&(data.branches||data.salonBranches||[]).find((item)=>
      item.id===req.body.branchId&&item.salonId===salonId);
    assert(!req.body.branchId||branch,"Branch not found in salon",400);
    const availability=buildJsonAppointmentAvailability(data,{
      salonId,branchId:req.body.branchId||null,serviceIds,barberId:req.body.barberId||null,
      date:localDateAt(parsedStart,branch?.timezone||salon.timezone||"Asia/Kolkata"),
    });
    const slot=availability.slots.find((item)=>new Date(item.startAt).getTime()===parsedStart.getTime());
    assert(slot,"Appointment slot is unavailable or outside the barber schedule",409);
    assert(!data.visits.some((visit)=>visit.salonId===salonId
      && sameVisitCustomer(visit,customerId,customer.trim())
      && ACTIVE_VISIT_STATUSES.includes(visit.status)),"Customer already has an active visit",409);
    const record={
      id:id(),salonId,branchId:availability.branchId,customerId,customer:customer.trim(),
      serviceIds:[...serviceIds],serviceId:serviceIds[0],barberId:slot.barberId,
      startAt:slot.startAt,endsAt:slot.endAt,status:"requested",createdAt:now(),
    };
    if (req.body.offerId) {
      const offer=(data.offers||[]).find((item)=>item.id===req.body.offerId
        && item.salonId===salonId
        && ((item.branchId||null)===null || item.branchId===availability.branchId));
      const today=new Date().toISOString().slice(0,10);
      assert(offer && offer.active!==false && (!offer.validFrom||offer.validFrom<=today)
        && (!offer.validUntil||offer.validUntil>=today),"This combo offer is unavailable",409);
      assert(offer.serviceIds.length===serviceIds.length
        && offer.serviceIds.every((serviceId)=>serviceIds.includes(serviceId)),
      "The combo offer does not match the selected services",409);
      record.offerId=offer.id;
      record.offerPriceInr=Number(offer.offerPriceInr);
      record.offerSnapshot={
        id:offer.id,name:offer.name,category:offer.category,serviceIds:[...offer.serviceIds],
        offerPriceInr:Number(offer.offerPriceInr),
      };
    }
    const visit={
      id:id(),salonId,branchId:availability.branchId,appointmentId:record.id,customerId,
      customer:record.customer,serviceIds:[...serviceIds],channel:"appointment",status:"requested",
      offerId:record.offerId||null,offerPriceInr:record.offerPriceInr||null,
      offerSnapshot:record.offerSnapshot||null,
      assignedBarberId:slot.barberId,appointmentAt:slot.startAt,physicalCheckedIn:false,
      createdAt:now(),updatedAt:now(),
    };
    captureServiceTerms(data,record);
    if (record.offerSnapshot) {
      const regularPriceInr=record.serviceSnapshot.reduce((sum,service)=>sum+Number(service.priceInr||0),0);
      assert(record.offerPriceInr>0&&record.offerPriceInr<regularPriceInr,
        "This combo offer no longer has a discount; contact the salon",409);
      record.offerSnapshot.regularPriceInr=Number(regularPriceInr.toFixed(2));
    }
    captureServiceTerms(data,visit,record.serviceSnapshot);
    data.appointments.push(record);
    data.visits.push(visit);
    audit(data,req.auth.id,"appointment_created","appointment",record.id,{visitId:visit.id,barberId:slot.barberId});
    await writeData(data);
    return record;
  });
  res.status(201).json(appointment);
}

if (!postgresMode) {
  app.post("/api/appointments",get(async(req,res)=>createJsonAppointment(req,res)));
  app.post("/api/engine/appointments",get(async(req,res)=>createJsonAppointment(req,res,true)));
}

if (!postgresMode) app.patch("/api/appointments/:id/reschedule", get(async (req,res) => {
  const appointments=await readData();
  const found=appointments.appointments.find((item)=>item.id===req.params.id);
  if (!found) return res.status(404).json({error:"Appointment not found"});
  if (req.auth.role==="customer") assert(found.customerId===req.auth.id,"Forbidden",403);
  else await authorizeSalon(req,found.salonId,["owner","staff"],found.branchId||null);
  const startAt=req.body.startAt||req.body.startsAt;
  const parsedStart=new Date(startAt);
  assert(startAt && !Number.isNaN(parsedStart.getTime()) && parsedStart.getTime()>Date.now(),"A future start time is required",400);
  const appointment=await mutate(async()=>{
    const data=await readData();
    const current=data.appointments.find((item)=>item.id===req.params.id);
    assert(current,"Appointment not found",404);
    assert(!["cancelled","completed","no_show"].includes(current.status),"Terminal appointments cannot be rescheduled",409);
    const linkedVisits=(data.visits||[]).filter((visit)=>visit.appointmentId===current.id);
    assert(!linkedVisits.some((visit)=>visit.physicalCheckedIn||!["requested","on_the_way"].includes(visit.status)),
      "An arrived or active visit cannot be rescheduled",409);
    const serviceIds=req.body.serviceIds||current.serviceIds||(current.serviceId?[current.serviceId]:[]);
    const salon=(data.salons||[]).find((item)=>item.id===current.salonId);
    assert(salon,"Salon not found",404);
    const branchId=req.body.branchId||current.branchId||null;
    const branch=branchId&&(data.branches||data.salonBranches||[]).find((item)=>item.id===branchId&&item.salonId===current.salonId);
    assert(!branchId||branch,"Branch not found in salon",400);
    const availability=buildJsonAppointmentAvailability(data,{
      salonId:current.salonId,branchId,serviceIds,
      barberId:Object.hasOwn(req.body,"barberId")?req.body.barberId||null:current.barberId||null,
      date:localDateAt(parsedStart,branch?.timezone||salon.timezone||"Asia/Kolkata"),
      excludeAppointmentId:current.id,
    });
    const slot=availability.slots.find((item)=>new Date(item.startAt).getTime()===parsedStart.getTime());
    assert(slot,"Appointment slot is unavailable or outside the barber schedule",409);
    const previousStartAt=current.startAt||current.startsAt;
    Object.assign(current,{
      branchId:availability.branchId,barberId:slot.barberId,startAt:slot.startAt,endsAt:slot.endAt,
      serviceIds:[...serviceIds],serviceId:serviceIds[0],updatedAt:now(),
    });
    captureServiceTerms(data,current);
    for (const visit of linkedVisits) {
      Object.assign(visit,{serviceSnapshot:current.serviceSnapshot,
        branchId:availability.branchId,assignedBarberId:slot.barberId,appointmentAt:slot.startAt,
        serviceIds:[...serviceIds],updatedAt:now(),
      });
    }
    audit(data,req.auth.id,"appointment_rescheduled","appointment",current.id,{
      previousStartAt,newStartAt:slot.startAt,barberId:slot.barberId,
    });
    await writeData(data);
    return current;
  });
  res.json(appointment);
}));

app.patch("/api/appointments/:id/status", get(async (req, res) => {
  if (postgresMode) return;
  const data = await readData();
  const appointment = data.appointments.find((item) => item.id === req.params.id);
  if (!appointment) return res.status(404).json({ error: "Appointment not found" });
  if (req.auth.role === "customer") {
    assert(appointment.customerId === req.auth.id && req.body.status === "cancelled", "Forbidden", 403);
  } else {
    await authorizeSalon(req, appointment.salonId, ["owner", "staff", "barber"], appointment.branchId || null);
  }
  assert(["requested","confirmed","cancelled","no_show","completed"].includes(req.body.status),"Invalid appointment status",400);
  const updated=await mutate(async()=>{
    const currentData=await readData();
    const current=currentData.appointments.find((item)=>item.id===req.params.id);
    assert(current,"Appointment not found",404);
    assert(!TERMINAL_VISIT_STATUSES.includes(current.status),"Appointment is terminal",409);
    current.status=req.body.status;
    current.updatedAt=now();
    if (["cancelled","no_show","completed"].includes(req.body.status)) {
      for (const visit of (currentData.visits||[]).filter((item)=>item.appointmentId===current.id)) {
        assert(!TERMINAL_VISIT_STATUSES.includes(visit.status),"Visit is terminal",409);
        visit.status=req.body.status;
        visit.updatedAt=now();
      }
    }
    audit(currentData,req.auth.id,`appointment_${req.body.status}`,"appointment",current.id);
    await writeData(currentData);
    return current;
  });
  res.json(updated);
}));

function actor(req) {
  return req.auth;
}

async function salonMembership(userId, salonId) {
  if (postgresMode) {
    const membership = await pgRepositories.pool.query(
      "SELECT role,branch_id FROM salon_members WHERE user_id=$1 AND salon_id=$2",
      [userId, salonId],
    );
    if (membership.rowCount) return membership.rows[0];
    const barber = await pgRepositories.pool.query(
      "SELECT 'barber'::text AS role,NULL::uuid AS branch_id FROM barbers WHERE user_id=$1 AND salon_id=$2 AND active=true",
      [userId, salonId],
    );
    return barber.rows[0] || null;
  }
  const data = await readData();
  const membership = (data.salonMembers || []).find((item) => item.userId === userId && item.salonId === salonId);
  if (membership) return { role: membership.role, branch_id: membership.branchId || null };
  const barber = (data.barbers || []).find((item) => item.userId === userId && item.salonId === salonId && item.active !== false);
  return barber ? { role: "barber", branch_id: barber.branchId || null } : null;
}

async function authorizeSalon(req, salonId, allowedRoles = ["owner", "staff"], branchId = null) {
  if (req.auth.role === "super_admin") return { role: "super_admin", branch_id: null };
  const membership = await salonMembership(req.auth.id, salonId);
  assert(membership && allowedRoles.includes(membership.role), "Forbidden for salon", 403);
  if (membership.branch_id) assert(branchId && membership.branch_id === branchId, "Forbidden for branch", 403);
  return membership;
}

async function authorizeBarberSelf(req, barber) {
  const salonId = barber.salon_id || barber.salonId;
  const branchId = barber.branch_id || barber.branchId || null;
  const membership = await authorizeSalon(req, salonId, ["owner", "staff", "barber"], branchId);
  if (membership.role === "barber") {
    assert((barber.user_id || barber.userId) === req.auth.id, "Forbidden for barber", 403);
  }
  return membership;
}

async function authorizeVisit(req, visit, { customerActions = false, barberRoles = ["barber", "staff", "owner"] } = {}) {
  if (req.auth.role === "super_admin") return { role: "super_admin", branch_id: null };
  const salonId = visit.salon_id || visit.salonId;
  const customerId = visit.customer_id || visit.customerId;
  const assignedBarberId = visit.assigned_barber_id || visit.assignedBarberId;
  const branchId = visit.branch_id || visit.branchId || null;
  if (req.auth.role === "customer" && customerActions && customerId === req.auth.id) {
    return { role: "customer", branch_id: null };
  }
  const membership = await authorizeSalon(req, salonId, barberRoles, branchId);
  if (membership.role === "barber") {
    let barberId;
    if (postgresMode) {
      const barber = await pgRepositories.pool.query("SELECT id FROM barbers WHERE user_id=$1 AND salon_id=$2", [req.auth.id, salonId]);
      barberId = barber.rows[0]?.id;
    } else {
      barberId = (await readData()).barbers.find((item) => item.userId === req.auth.id && item.salonId === salonId)?.id;
    }
    assert(barberId && assignedBarberId === barberId, "Forbidden for visit", 403);
  }
  return membership;
}

async function listAccessibleMemberships(req) {
  if (req.auth.role === "super_admin") return null;
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      `SELECT salon_id,role,branch_id FROM salon_members WHERE user_id=$1
       UNION ALL
       SELECT b.salon_id,'barber'::text,b.branch_id FROM barbers b
       WHERE b.user_id=$1 AND b.active=true
         AND NOT EXISTS (SELECT 1 FROM salon_members sm WHERE sm.user_id=$1 AND sm.salon_id=b.salon_id)`,
      [req.auth.id],
    );
    return result.rows;
  }
  const data = await readData();
  const memberships = (data.salonMembers || []).filter((item) => item.userId === req.auth.id)
    .map((item) => ({ salon_id: item.salonId, role: item.role, branch_id: item.branchId || null }));
  for (const barber of (data.barbers || []).filter((item) => item.userId === req.auth.id && item.active !== false)) {
    if (!memberships.some((item) => item.salon_id === barber.salonId)) memberships.push({ salon_id: barber.salonId, role: "barber", branch_id: barber.branchId || null });
  }
  return memberships;
}

async function listJsonResource(req, collection) {
  const data = await readData();
  const rows = data[collection] || [];
  if (req.auth.role === "super_admin") return rows;
  if (req.auth.role === "customer") {
    if (collection === "visits" || collection === "appointments" || collection === "payments" || collection === "reviews" || collection === "complaints") {
      const owned=rows.filter((item)=>(item.customerId||item.customer_id)===req.auth.id);
      if (collection!=="visits") return owned;
      return owned.map((visit)=>{
        const queue=sortedQueue(data,visit.salonId||visit.salon_id);
        const position=queue.findIndex((entry)=>entry.id===visit.id);
        return position<0?visit:{
          ...visit,
          position:position+1,
          estimatedWaitMinutes:waitingEstimate(data,visit),
        };
      });
    }
    if (collection === "notifications") return rows.filter((item) => (item.userId || item.user_id) === req.auth.id);
    return [];
  }
  if (["owner","staff","barber"].includes(req.auth.role) && collection === "notifications") {
    return rows.filter((item) => (item.userId || item.user_id) === req.auth.id);
  }
  if (req.auth.role === "barber" && !["visits", "appointments"].includes(collection)) return [];
  const memberships = await listAccessibleMemberships(req);
  return rows.filter((item) => {
    if(collection==="complaints" && item.type==="owner_support" && item.customerId!==req.auth.id)return false;
    const salonId = item.salonId || item.salon_id;
    const membership = memberships.find((entry) => entry.salon_id === salonId);
    if (!membership) return false;
    if (membership.branch_id) return (item.branchId || item.branch_id) === membership.branch_id;
    if (membership.role === "barber" && collection === "visits") return (item.assignedBarberId || item.assigned_barber_id) === (data.barbers || []).find((barber) => barber.userId === req.auth.id && barber.salonId === salonId)?.id;
    if (membership.role === "barber" && collection === "appointments") return (item.barberId || item.barber_id) === (data.barbers || []).find((barber) => barber.userId === req.auth.id && barber.salonId === salonId)?.id;
    return true;
  });
}

  async function queueRows(db,salonId,branchId){
    return db.query(
      `WITH policy AS (
         SELECT COALESCE(policy->>'type','hybrid') AS type,
                COALESCE((policy->>'appointmentPriorityMinutes')::integer,30) AS priority_minutes
         FROM salon_policies WHERE salon_id=$1
         UNION ALL
         SELECT 'hybrid',30 WHERE NOT EXISTS(SELECT 1 FROM salon_policies WHERE salon_id=$1)
       ),
       queue_source AS (
         SELECT v.*,q.position AS stored_position,service_totals.service_ids,service_totals.service_snapshot,
           COALESCE(service_totals.minutes,30)+v.duration_extension_minutes AS service_minutes,
           CASE
             WHEN v.metadata->'lifecycle' ? 'deferredAt' THEN 1
             WHEN policy.type='appointment_priority' AND v.channel='appointment' THEN 0
             WHEN policy.type='hybrid' AND v.channel='appointment'
                  AND v.appointment_at>=now()
                  AND v.appointment_at<=now()+policy.priority_minutes*interval '1 minute' THEN 0
             ELSE 1
           END AS priority_group
         FROM visits v JOIN queue_entries q ON q.visit_id=v.id
         LEFT JOIN LATERAL (
           SELECT SUM(COALESCE((vs.booked_service->>'durationMinutes')::int,s.duration_minutes))::integer AS minutes, array_agg(vs.service_id ORDER BY vs.service_id) AS service_ids,jsonb_agg(vs.booked_service ORDER BY vs.service_id) AS service_snapshot
           FROM visit_services vs JOIN services s ON s.id=vs.service_id
           WHERE vs.visit_id=v.id
         ) service_totals ON true
         CROSS JOIN policy
         WHERE v.salon_id=$1 AND ($2::uuid IS NULL OR v.branch_id=$2)
           AND v.status IN ('requested','waiting','checked_in','assigned','on_the_way','serving','paused')
       ),
       queue AS (
         SELECT queue_source.*,
                ROW_NUMBER() OVER (
                  ORDER BY priority_group,
                           CASE WHEN priority_group=0 THEN appointment_at END NULLS LAST,
                           stored_position,created_at,id
                ) AS position,
                COALESCE(SUM(service_minutes) OVER (
                  ORDER BY priority_group,
                           CASE WHEN priority_group=0 THEN appointment_at END NULLS LAST,
                           stored_position,created_at,id
                  ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                ),0) AS minutes_ahead
         FROM queue_source
       ), capacity AS (
         SELECT GREATEST(count(*),1) AS active_barbers
         FROM barbers WHERE salon_id=$1 AND active=true
           AND ($2::uuid IS NULL OR branch_id IS NULL OR branch_id=$2)
       )
       SELECT queue.*,CEIL(queue.minutes_ahead/capacity.active_barbers::numeric)::integer AS estimated_wait_minutes
       FROM queue CROSS JOIN capacity ORDER BY queue.position`,
      [salonId,branchId]);
  }
  function inLiveWindow(v) {
    return !v.appointment_id || v.physical_checked_in || Date.parse(v.appointment_at)<=Date.now()+30*60000;
  }
  async function forecast(db,salon,branch,extra){
    const rows=(await queueRows(db,salon,branch)).rows.filter(inLiveWindow);
    if(extra)rows.push(extra);
    await plan(db,salon,branch,rows);
    return rows;
  }
async function listPgResource(req, collection) {
  const table = { visits: "visits", appointments: "appointments", notifications: "notifications", payments: "payments", subscriptions: "subscriptions", reviews: "reviews", complaints: "complaints" }[collection];
  if (req.auth.role === "super_admin") {
    const result = await pgRepositories.pool.query(`SELECT * FROM ${table} ORDER BY created_at DESC`);
    return result.rows;
  }
  if (req.auth.role === "customer") {
    if (collection === "visits") {
      const visits=(await pgRepositories.pool.query(
        `WITH queue_source AS (
           SELECT visit.id,visit.salon_id,visit.branch_id,visit.appointment_at,queue.position AS stored_position,
                  COALESCE((SELECT SUM(COALESCE((link.booked_service->>'durationMinutes')::int,service.duration_minutes))::integer
                            FROM visit_services link
                            JOIN services service ON service.id=link.service_id
                            WHERE link.visit_id=visit.id),30) AS service_minutes,
                  CASE
                    WHEN visit.metadata->'lifecycle' ? 'deferredAt' THEN 1
                    WHEN COALESCE(policy.policy->>'type','hybrid')='appointment_priority'
                         AND visit.channel='appointment' THEN 0
                    WHEN COALESCE(policy.policy->>'type','hybrid')='hybrid'
                         AND visit.channel='appointment'
                         AND visit.appointment_at>=now()
                         AND visit.appointment_at<=now()+COALESCE((policy.policy->>'appointmentPriorityMinutes')::integer,30)*interval '1 minute'
                      THEN 0
                    ELSE 1
                  END AS priority_group
           FROM visits visit
           JOIN queue_entries queue ON queue.visit_id=visit.id
           LEFT JOIN salon_policies policy ON policy.salon_id=visit.salon_id
           WHERE visit.status IN ('requested','waiting','checked_in','assigned','on_the_way','serving','paused')
         ),
         ranked_queue AS (
           SELECT queue_source.id,
                  ROW_NUMBER() OVER (
                    PARTITION BY queue_source.salon_id,queue_source.branch_id
                    ORDER BY queue_source.priority_group,
                             CASE WHEN queue_source.priority_group=0 THEN queue_source.appointment_at END NULLS LAST,
                             queue_source.stored_position
                  ) AS position,
                  COALESCE(SUM(queue_source.service_minutes) OVER (
                    PARTITION BY queue_source.salon_id,queue_source.branch_id
                    ORDER BY queue_source.priority_group,
                             CASE WHEN queue_source.priority_group=0 THEN queue_source.appointment_at END NULLS LAST,
                             queue_source.stored_position
                    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                  ),0) AS minutes_ahead
           FROM queue_source
         )
         SELECT visit.*,
                (SELECT jsonb_agg(vs.booked_service ORDER BY vs.service_id) FROM visit_services vs WHERE vs.visit_id=visit.id) AS service_snapshot,
                ARRAY(SELECT link.service_id::text
                      FROM visit_services link
                      WHERE link.visit_id=visit.id
                      ORDER BY link.service_id) AS service_ids,
                ranked_queue.position,
                CASE WHEN visit.physical_checked_in THEN
                  CEIL(ranked_queue.minutes_ahead/GREATEST((
                    SELECT COUNT(*) FROM barbers barber
                    WHERE barber.salon_id=visit.salon_id AND barber.active=true
                      AND (barber.branch_id IS NULL OR barber.branch_id IS NOT DISTINCT FROM visit.branch_id)
                  ),1)::numeric)::integer
                ELSE NULL END AS estimated_wait_minutes
         FROM visits visit
         LEFT JOIN ranked_queue ON ranked_queue.id=visit.id
         WHERE visit.customer_id=$1
         ORDER BY visit.created_at DESC`,
        [req.auth.id],
      )).rows;
      for(const v of visits){
        if(!v.branch_id||!["requested","waiting","checked_in","assigned","on_the_way","serving","paused"].includes(v.status))continue;
        const rows=await forecast(pgRepositories.pool,v.salon_id,v.branch_id);
        const waiting=rows.filter(r=>!["serving","paused"].includes(r.status));
        const current=rows.find(r=>r.id===v.id);
        v.estimated_wait_minutes=current?.estimated_wait_minutes??null;
        v.position=current?waiting.indexOf(current)+1||null:null;
      }
      return visits;
    }
    if (collection === "notifications") {
      return (await pgRepositories.pool.query("SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC", [req.auth.id])).rows;
    }
    if (collection === "appointments") {
      return (await pgRepositories.pool.query(
        `SELECT a.*, p.id AS booking_payment_id, p.status AS booking_payment_status
         FROM appointments a LEFT JOIN LATERAL (
           SELECT id,status FROM payment_attempts WHERE appointment_id=a.id AND customer_id=$1
             AND purpose='booking' ORDER BY created_at DESC LIMIT 1
         ) p ON true WHERE a.customer_id=$1 ORDER BY a.created_at DESC`, [req.auth.id])).rows;
    }
    if (["visits", "payments", "reviews", "complaints"].includes(collection)) {
      return (await pgRepositories.pool.query(`SELECT * FROM ${table} WHERE customer_id=$1 ORDER BY created_at DESC`, [req.auth.id])).rows;
    }
    return [];
  }
  if (["owner","staff","barber"].includes(req.auth.role) && collection === "notifications") {
    return (await pgRepositories.pool.query("SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC", [req.auth.id])).rows;
  }
  if (req.auth.role === "barber" && !["visits", "appointments"].includes(collection)) return [];
  const memberships = await listAccessibleMemberships(req);
  const salonIds = memberships.map((item) => item.salon_id);
  if (!salonIds.length) return [];
  const result = await pgRepositories.pool.query(
    `SELECT * ${collection==="visits"?`,ARRAY(SELECT service_id FROM visit_services WHERE visit_id=visits.id ORDER BY service_id) service_ids,
      (SELECT jsonb_agg(booked_service ORDER BY service_id) FROM visit_services WHERE visit_id=visits.id) service_snapshot`:""} FROM ${table} WHERE salon_id=ANY($1::uuid[]) ORDER BY created_at DESC`,
    [salonIds],
  );
  const rows = result.rows;
  if (req.auth.role === "barber") {
    const barberIds = postgresMode ? (await pgRepositories.pool.query("SELECT id FROM barbers WHERE user_id=$1", [req.auth.id])).rows.map((row) => row.id) : [];
    if (collection === "visits") return rows.filter((row) => barberIds.includes(row.assigned_barber_id));
    if (collection === "appointments") return rows.filter((row) => barberIds.includes(row.barber_id));
  }
  return rows.filter((row) => {
    if(collection==="complaints" && row.source_json?.type==="owner_support" && row.customer_id!==req.auth.id)return false;
    const membership = memberships.find((item) => item.salon_id === row.salon_id);
    return membership && (!membership.branch_id || membership.branch_id === row.branch_id);
  });
}

if (postgresMode) {
  app.post("/api/engine/visits", get(async (req,res) => {
    if (!req.body.customer || !req.body.salonId) return res.status(400).json({error:"customer and salonId are required"});
    if (req.auth.role==="customer") {
      assert(["walk_in","qr"].includes(req.body.channel||"walk_in"),"Customers may only enroll a walk-in visit",403);
    } else await authorizeSalon(req, req.body.salonId, ["owner", "staff"], req.body.branchId||null);
    const result=await pgScheduling.createVisit({
      ...req.body,
      customerId:req.auth.role==="customer"?req.auth.id:req.body.customerId,
      channel:req.auth.role==="customer"?(req.body.channel||"walk_in"):req.body.channel,
      actorId:req.auth.id,
      status:req.auth.role==="customer"?(req.body.remote===true&&req.body.channel==="walk_in"?"requested":"checked_in"):req.body.channel==="appointment"?"requested":req.body.status||"checked_in",
      physicalCheckedIn:!(req.auth.role==="customer"&&req.body.remote===true&&req.body.channel==="walk_in")&&req.body.channel!=="appointment" && req.body.channel!=="on_the_way",
    });
    res.status(201).json(apiRow(result));
  }));
  app.post("/api/engine/visits/:id/assign", get(async (req,res) => {
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    await authorizeSalon(req,visit.rows[0].salon_id,["owner","staff"],visit.rows[0].branch_id);
    res.json(apiRow(await pgScheduling.assignBarber(req.params.id,req.body.barberId,req.auth.id,developmentEnvironment ? req.body.at : null)));
  }));
  app.post("/api/engine/visits/:id/on-the-way", get(async (req,res) => {
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    await authorizeVisit(req,visit.rows[0],{customerActions:true,barberRoles:["owner","staff"]});
    res.json(apiRow(await pgScheduling.markOnTheWay(req.params.id,req.auth.id)));
  }));
  app.post("/api/engine/visits/:id/arrival",get(async(req,res)=>{
    const {rows:[v]}=await pgRepositories.visits.find(req.params.id);
    assert(v?.appointment_id,"Appointment not found",404);
    const kind=req.body?.kind;
    assert(["late","extend","resolve"].includes(kind),"Unknown arrival action",400);
    if (kind==="late") assert(req.auth.role==="customer" && req.auth.id===v.customer_id,"Forbidden",403);
    else await authorizeSalon(req,v.salon_id,["owner"],v.branch_id);
    await pgRepositories.transaction(db=>reconcileSalon(db,v.salon_id,new Date(),{
      kind,id:v.id,branchId:v.branch_id,actor:req.auth.id,
    }));
    res.json({ok:true});
  }));
  app.post("/api/engine/visits/:id/check-in", get(async (req,res) => {
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    await authorizeVisit(req,visit.rows[0],{customerActions:true,barberRoles:["owner","staff","barber"]});
    res.json(apiRow(await pgScheduling.checkIn(req.params.id,req.auth.id)));
  }));
  app.post("/api/engine/visits/:id/extend", get(async (req,res) => {
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    await authorizeVisit(req,visit.rows[0],{barberRoles:["owner","staff","barber"]});
    const minutes=Number(req.body.minutes);
    if (!Number.isFinite(minutes)||minutes<0) return res.status(400).json({error:"minutes must be non-negative"});
    res.json(apiRow(await pgScheduling.extendVisit(req.params.id,minutes,req.auth.id)));
  }));
  app.patch("/api/engine/visits/:id/status", get(async (req,res) => {
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    assert(["requested","on_the_way","checked_in","waiting","assigned","serving","paused","completed","cancelled","no_show"].includes(req.body.status),"Invalid visit status",400);
    await authorizeVisit(req,visit.rows[0],{barberRoles:["owner","staff","barber"]});
    res.json(apiRow(await pgScheduling.setVisitStatus(req.params.id,req.body.status,req.auth.id)));
  }));
  app.post("/api/engine/visits/:id/services", get(async (req,res) => {
    if (!Array.isArray(req.body.serviceIds) || !req.body.serviceIds.length) return res.status(400).json({error:"serviceIds are required"});
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    await authorizeVisit(req,visit.rows[0],{barberRoles:["owner","staff","barber"]});
    res.json(apiRow(await pgRepositories.visits.addServices(req.params.id,req.body.serviceIds,req.auth.id)));
  }));
  app.put("/api/engine/salons/:salonId/policy", get(async (req,res) => {
    await authorizeSalon(req,req.params.salonId,["owner"]);
    const policy=normalizePolicy(req.body);
    assert(Number.isFinite(policy.graceMinutes) && policy.graceMinutes>=0,"Invalid grace period",400);
    await pgRepositories.salonPolicies.set(req.params.salonId,policy);
    res.json(policy);
  }));
  app.post("/api/engine/barbers/:barberId/unavailability", get(async (req,res) => {
    const barber=await pgRepositories.pool.query("SELECT salon_id,branch_id,user_id FROM barbers WHERE id=$1",[req.params.barberId]);
    if (!barber.rowCount) return res.status(404).json({error:"Barber not found"});
    await authorizeBarberSelf(req,barber.rows[0]);
    if (req.body.action==="resume") return res.json(await pgRepositories.schedules.resumeBreak(req.params.barberId,req.auth.id));
    if (!(Date.parse(req.body.start)<Date.parse(req.body.end))) return res.status(400).json({error:"Valid start and end required"});
    const result=await pgRepositories.schedules.addLeave(req.params.barberId,req.body,req.auth.id);
    res.status(201).json(apiRow(result.rows[0]));
  }));
  const signVisit = payload => crypto.createHmac("sha256",authSecret).update("visit-share:"+payload).digest("base64url");
  app.post("/api/engine/visits/:id/share",get(async(req,res)=>{
    const {rows:[v]}=await pgRepositories.pool.query("SELECT id,salon_id,branch_id FROM visits WHERE id=$1",[req.params.id]);
    assert(v?.branch_id,"Visit unavailable",404);
    await authorizeSalon(req,v.salon_id,["owner","staff"],v.branch_id);
    const payload=v.id+"."+(Date.now()+86400000);
    res.set("Cache-Control","no-store").json({token:payload+"."+signVisit(payload)});
  }));
  app.post("/api/public/visit-token",get(async(req,res)=>{
    const match=/^([a-f0-9-]{36})\.(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(String(req.body?.token));
    assert(match&&Number(match[2])>Date.now()&&crypto.timingSafeEqual(Buffer.from(match[3]),Buffer.from(signVisit(match[1]+"."+match[2]))),"Link invalid or expired",403);
    const db=pgRepositories.pool;
    const {rows:[v]}=await db.query("SELECT salon_id,branch_id,token_number,status FROM visits WHERE id=$1",[match[1]]);
    assert(v,"Visit unavailable",404);
    const row=(await forecast(db,v.salon_id,v.branch_id)).find(r=>r.id===match[1]);
    res.set("Cache-Control","no-store").json({token:v.token_number,status:row?.status||v.status,minutes:row?.estimated_wait_minutes??null,at:Date.now()});
  }));
  app.get("/api/engine/salons/:salonId/live",get(async(req,res)=>{
    const salon=req.params.salonId,branch=req.query.branchId||null;
    const owner=["owner","staff"].includes(req.auth.role);
    if(owner)await authorizeSalon(req,salon,["owner","staff"],branch);
    else assert(req.auth.role==="customer","Forbidden",403);
    const db=pgRepositories.pool;
    const info=await db.query(`SELECT s.name,b.name branch,b.address,b.latitude,b.longitude,
      (SELECT count(*)::integer FROM barbers barber WHERE barber.salon_id=s.id AND barber.active=true
        AND (barber.branch_id IS NULL OR barber.branch_id=b.id)) AS "barberCount",
      EXISTS(SELECT 1 FROM salon_working_hours h CROSS JOIN LATERAL (VALUES(local_time::date),(local_time::date-1)) dates(d)
        WHERE h.branch_id=b.id AND h.weekday=extract(dow FROM d)
        AND local_time>=d+h.opens_at AND local_time<d+h.closes_at+(h.closes_at<h.opens_at)::int*interval '1 day') AS open,
      coalesce(c.last_number,0)+1 AS preview
      FROM salons s JOIN salon_branches b ON b.salon_id=s.id
      CROSS JOIN LATERAL (SELECT now() AT TIME ZONE coalesce(b.timezone,s.timezone) local_time) t
      LEFT JOIN queue_token_counters c ON c.scope_id=b.id AND c.business_day=(now() AT TIME ZONE 'Asia/Kolkata')::date
      WHERE s.id=$1 AND b.id=$2 AND s.status='active' AND coalesce(to_jsonb(b)->>'status','active')='active'
      AND coalesce(to_jsonb(b)->>'active','true')='true'`,[salon,branch]);
    assert(info.rowCount,"Branch unavailable",404);
    const barberRows=await db.query(`SELECT barber.id,barber.name,
      EXISTS(SELECT 1 FROM barber_breaks period WHERE period.barber_id=barber.id
        AND period.starts_at<=now() AND period.ends_at>now()) AS on_break,
      EXISTS(SELECT 1 FROM barber_leaves period WHERE period.barber_id=barber.id
        AND period.starts_at<=now() AND period.ends_at>now() AND lower(coalesce(period.reason,''))='break') AS leave_break,
      EXISTS(SELECT 1 FROM barber_leaves period WHERE period.barber_id=barber.id
        AND period.starts_at<=now() AND period.ends_at>now() AND lower(coalesce(period.reason,''))<>'break') AS on_leave
      FROM barbers barber WHERE barber.salon_id=$1 AND barber.active=true
        AND (barber.branch_id IS NULL OR barber.branch_id=$2)
      ORDER BY barber.name,barber.id`,[salon,branch]);
    const ids=String(req.query.services||"").split(",").filter(Boolean);
    const services=await db.query("SELECT id,duration_minutes FROM services WHERE salon_id=$1 AND (branch_id=$2 OR branch_id IS NULL) AND active AND (cardinality($3::uuid[])=0 OR id=ANY($3)) ORDER BY duration_minutes",[salon,branch,ids]);
    assert(!ids.length||services.rowCount===ids.length,"Invalid service",400);
    const extra={service_ids:ids.length?ids:services.rows.slice(0,1).map(s=>s.id),service_minutes:ids.length?services.rows.reduce((n,s)=>n+s.duration_minutes,0):services.rows[0]?.duration_minutes||30,preferred_barber_id:req.query.barber||null};
    const rows=await forecast(db,salon,branch,extra);
    rows.pop();
    const serving=[],waiting=[];
    let mine=null;
    for(const r of rows){
      const ongoing=["serving","paused"].includes(r.status);
      const entry={token:r.token_number,minutes:r.estimated_wait_minutes,status:r.status,
        barberId:r.assigned_barber_id,startedAt:r.started_at,durationMinutes:r.service_minutes};
      if(r.customer_id===req.auth.id){
        mine={...entry,id:r.id,ahead:ongoing?0:waiting.length,status:r.status,called:r.called_at,delayed:r.delayed_at,items:r.service_snapshot};
        if(!ongoing&&entry.minutes!=null){
          await db.query(`WITH changed AS (
            UPDATE visits SET last_eta=now()+$2::int*interval '1 minute',
            turn_alert_at=CASE WHEN $2<=10 THEN coalesce(turn_alert_at,now()) ELSE turn_alert_at END
            WHERE id=$1 AND (last_eta IS NULL OR abs(extract(epoch from last_eta-now())-60*$2)>=600 OR ($2<=10 AND turn_alert_at IS NULL))
            AND status IN ('waiting','requested','on_the_way','checked_in','assigned')
            RETURNING customer_id,salon_id,id,turn_alert_at)
            INSERT INTO notifications(id,user_id,salon_id,type,payload)
            SELECT gen_random_uuid(),customer_id,salon_id,'queue_eta',jsonb_build_object('visitId',id,'message',
              CASE WHEN $2<=10 THEN 'Your turn is coming up soon.' ELSE 'Your estimated wait is now '||$2::text||' minutes.' END)
            FROM changed WHERE ($2<=10 AND turn_alert_at=now()) OR $3::boolean`,[r.id,entry.minutes,r.last_eta!=null&&Date.parse(r.last_eta)+600000<=Date.now()+entry.minutes*60000]);
        }
      }
      (ongoing?serving:waiting).push(entry);
    }
    const barbers=barberRows.rows.map(barber=>{
      const active=serving.find(item=>item.barberId===barber.id);
      return {
        id:barber.id,name:barber.name,
        status:barber.on_break||barber.leave_break?"break":barber.on_leave?"leave":
          active?.status==="paused"?"paused":active?"serving":"available",
        token:active?.token??null,startedAt:active?.startedAt??null,
        durationMinutes:active?.durationMinutes??null,
      };
    });
    const {preview,...location}=info.rows[0];
    res.set("Cache-Control","private, no-store").json({...location,preview:owner?preview:undefined,barbers,waiting,serving,mine,minutes:services.rowCount?extra.estimated_wait_minutes:null,at:Date.now()});
  }));
  app.post("/api/engine/visits/:id/delay",get(async(req,res)=>{
    const v=(await pgRepositories.visits.find(req.params.id)).rows[0];
    assert(v,"Unknown visit",404);
    await authorizeSalon(req,v.salon_id,["owner","staff"],v.branch_id);
    const changed=await pgRepositories.pool.query("UPDATE visits SET delayed_at=now() WHERE id=$1 AND delayed_at IS NULL AND status IN ('requested','on_the_way','checked_in','waiting','assigned')",[v.id]);
    assert(changed.rowCount,"Visit has changed",409);
    res.json({delayed:true});
  }));
  app.post("/api/engine/salons/:salonId/queue/call",get(async(req,res)=>{
    const {salonId}=req.params,branch=req.body.branchId||null;
    await authorizeSalon(req,salonId,["owner","staff"],branch);
    await pgRepositories.transaction(async db=>{
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",["salon:"+salonId+":queue"]);
      const candidates=(await queueRows(db,salonId,branch)).rows.filter(inLiveWindow);
      if(branch)await plan(db,salonId,branch,candidates);
      const first=candidates.find(v=>["checked_in","waiting","assigned"].includes(v.status)&&!v.delayed_at
        &&(v.channel!=="appointment"||v.physical_checked_in)&&v.estimated_wait_minutes!=null);
      assert(first&&!first.called_at&&first.id===req.body.visitId,"Queue changed. Refresh before calling.",409);
      const changed=await db.query("UPDATE visits SET called_at=now() WHERE id=$1 AND called_at IS NULL AND status IN ('waiting','checked_in','assigned')",[first.id]);
      assert(changed.rowCount,"Customer already called or unavailable",409);
      if(first.customer_id)await db.query("INSERT INTO notifications(id,user_id,salon_id,type,payload) VALUES(gen_random_uuid(),$1,$2,'queue_called',$3)",[first.customer_id,salonId,{visitId:first.id,message:"Your turn is ready. Please see the salon team."}]);
    });
    res.json({called:true});
  }));
  app.get("/api/engine/salons/:salonId/queue", get(async (req,res) => {
    const membership=await authorizeSalon(req,req.params.salonId,["owner","staff","barber"],req.query.branchId || null);
    const branchId=membership.branch_id||req.query.branchId||null;
    const result=await queueRows(pgRepositories.pool,req.params.salonId,branchId);
    let rows=result.rows;
    if(req.query.today==="1"&&["owner","staff"].includes(membership.role)){
      rows=rows.filter(inLiveWindow);
      if(branchId)await plan(pgRepositories.pool,req.params.salonId,branchId,rows);
      const completed=await pgRepositories.pool.query(`SELECT v.*,array_agg(l.service_id) AS service_ids,jsonb_agg(l.booked_service) AS service_snapshot
        FROM visits v LEFT JOIN visit_services l ON l.visit_id=v.id
        WHERE v.salon_id=$1 AND ($2::uuid IS NULL OR v.branch_id=$2) AND v.status='completed'
        AND v.updated_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
        GROUP BY v.id ORDER BY v.updated_at DESC`,[req.params.salonId,branchId]);
      rows.push(...completed.rows);
    }
    if (membership.role==="barber") {
      const barber=await pgRepositories.pool.query("SELECT id FROM barbers WHERE user_id=$1 AND salon_id=$2",[req.auth.id,req.params.salonId]);
      rows=rows.filter((entry)=>entry.assigned_barber_id===barber.rows[0]?.id);
    }
    res.json(apiRows(rows));
  }));
}

app.get("/api/engine/barbers/:barberId/availability-now", get(async (req,res) => {
  if (postgresMode) {
    const barber=await pgRepositories.pool.query("SELECT salon_id,branch_id,user_id FROM barbers WHERE id=$1",[req.params.barberId]);
    if (!barber.rowCount) return res.status(404).json({error:"Barber not found"});
    await authorizeBarberSelf(req,barber.rows[0]);
    const [breakRow,leaveRow,busyRow] = await Promise.all([
      pgRepositories.pool.query(
        "SELECT id FROM barber_breaks WHERE barber_id=$1 AND starts_at<=now() AND ends_at>now() LIMIT 1",
        [req.params.barberId],
      ),
      pgRepositories.pool.query(
        "SELECT id FROM barber_leaves WHERE barber_id=$1 AND starts_at<=now() AND ends_at>now() LIMIT 1",
        [req.params.barberId],
      ),
      pgRepositories.pool.query(
        "SELECT id FROM visits WHERE assigned_barber_id=$1 AND status IN ('assigned','serving','paused') LIMIT 1",
        [req.params.barberId],
      ),
    ]);
    const status=breakRow.rowCount?"break":leaveRow.rowCount?"break":busyRow.rowCount?"busy":"free";
    if (req.query.periods==="1") {
      const periods=await pgRepositories.pool.query("SELECT starts_at AS start_time,ends_at AS end_time,reason='Break' AS is_break FROM barber_leaves WHERE barber_id=$1 AND ends_at>now() UNION ALL SELECT starts_at,ends_at,false FROM barber_breaks WHERE barber_id=$1 AND ends_at>now() ORDER BY 1",[req.params.barberId]);
      return res.json({barberId:req.params.barberId,status,periods:apiRows(periods.rows)});
    }
    return res.json({ barberId:req.params.barberId,status });
  }
  const data=await readData();
  const barber=(data.barbers||[]).find((item)=>item.id===req.params.barberId);
  if (!barber) return res.status(404).json({error:"Barber not found"});
  await authorizeBarberSelf(req,barber);
  const now=Date.now();
  const activePeriod=(periods=[])=>periods.some((period)=>{
    const start=new Date(period.start||period.startsAt||period.starts_at).getTime();
    const end=new Date(period.end||period.endsAt||period.ends_at).getTime();
    return Number.isFinite(start)&&Number.isFinite(end)&&start<=now&&end>now;
  });
  const busy=(data.visits||[]).some((visit)=>["assigned","serving","paused"].includes(visit.status)
    && (visit.assignedBarberId||visit.assigned_barber_id)===barber.id);
  const status=activePeriod(barber.breaks)||activePeriod(barber.unavailability)
    ?"break":busy?"busy":"free";
  if (req.query.periods==="1") return res.json({barberId:barber.id,status,periods:[...(barber.unavailability||[]),...(barber.breaks||[])].filter(row=>Date.parse(row.end||row.endsAt)>now).map(row=>({startTime:row.start||row.startsAt,endTime:row.end||row.endsAt,isBreak:row.reason==="Break"}))});
  return res.json({barberId:barber.id,status});
}));

app.get("/api/engine/barbers/:barberId/schedule", get(async (req,res) => {
  if (postgresMode) {
    const barber=await pgRepositories.pool.query("SELECT salon_id,branch_id,user_id FROM barbers WHERE id=$1",[req.params.barberId]);
    if (!barber.rowCount) return res.status(404).json({error:"Barber not found"});
    await authorizeBarberSelf(req,barber.rows[0]);
    return res.json(apiRows((await pgRepositories.schedules.listBarber(req.params.barberId)).rows));
  }
  const data=await readData();
  const barber=(data.barbers||[]).find((item)=>item.id===req.params.barberId);
  if (!barber) return res.status(404).json({error:"Barber not found"});
  await authorizeBarberSelf(req,barber);
  const schedules=[...(barber.schedules||[]),...(data.schedules||data.barberSchedules||[]).filter((item)=>item.barberId===barber.id)];
  res.json(schedules.map((item)=>({
    ...item,
    startsAt:item.startsAt||item.start,
    endsAt:item.endsAt||item.end,
  })));
}));

app.put("/api/engine/barbers/:barberId/schedule", get(async (req,res) => {
  const periods=normalizeWeeklySchedule(req.body.schedules);
  if (postgresMode) {
    const barber=await pgRepositories.pool.query("SELECT salon_id,branch_id,user_id FROM barbers WHERE id=$1",[req.params.barberId]);
    if (!barber.rowCount) return res.status(404).json({error:"Barber not found"});
    await authorizeBarberSelf(req,barber.rows[0]);
    return res.json(apiRows((await pgRepositories.schedules.replaceWeekly(req.params.barberId,periods,req.auth.id)).rows));
  }
  const data=await readData();
  const barber=(data.barbers||[]).find((item)=>item.id===req.params.barberId);
  if (!barber) return res.status(404).json({error:"Barber not found"});
  await authorizeBarberSelf(req,barber);
  const updated=await mutate(async()=>{
    const currentData=await readData();
    const currentBarber=currentData.barbers.find((item)=>item.id===req.params.barberId);
    assert(currentBarber,"Barber not found",404);
    const salon=currentData.salons.find((item)=>item.id===currentBarber.salonId);
    const branch=(currentData.branches||currentData.salonBranches||[]).find((item)=>item.id===currentBarber.branchId);
    const timeZone=branch?.timezone||salon?.timezone||"Asia/Kolkata";
    const futureAppointments=(currentData.appointments||[]).filter((appointment)=>
      appointment.barberId===currentBarber.id
      && !["cancelled","no_show","completed"].includes(appointment.status)
      && new Date(appointment.startAt||appointment.startsAt).getTime()>Date.now());
    for (const appointment of futureAppointments) {
      const startAt=appointment.startAt||appointment.startsAt;
      const serviceIds=appointment.serviceIds||(appointment.serviceId?[appointment.serviceId]:[]);
      const duration=(currentData.services||[]).filter((service)=>serviceIds.includes(service.id))
        .reduce((total,service)=>total+Number(service.durationMinutes??service.duration??30),0)||30;
      const endAt=appointment.endsAt||new Date(new Date(startAt).getTime()+duration*60000).toISOString();
      const localStartDate=localDateAt(startAt,timeZone);
      const localEndDate=localDateAt(endAt,timeZone);
      const weekday=new Date(`${localStartDate}T00:00:00.000Z`).getUTCDay();
      const minuteAt=(instant)=>{
        const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{
          timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23",
        }).formatToParts(new Date(instant)).filter((part)=>part.type!=="literal").map((part)=>[part.type,Number(part.value)]));
        return parts.hour*60+parts.minute;
      };
      const startMinute=minuteAt(startAt);
      const endMinute=minuteAt(endAt);
      const covered=localStartDate===localEndDate&&periods.some((period)=>{
        const parse=(value)=>Number(value.slice(0,2))*60+Number(value.slice(3,5));
        return period.weekday===weekday&&parse(period.startsAt)<=startMinute&&parse(period.endsAt)>=endMinute;
      });
      assert(covered,"Schedule change conflicts with a future appointment",409);
    }
    currentData.schedules=(currentData.schedules||currentData.barberSchedules||[])
      .filter((schedule)=>schedule.barberId!==currentBarber.id);
    currentData.schedules.push(...periods.map((period)=>({...period,barberId:currentBarber.id})));
    delete currentData.barberSchedules;
    currentBarber.schedules=[];
    audit(currentData,req.auth.id,"barber_schedule_updated","barber",currentBarber.id,{periodCount:periods.length});
    await writeData(currentData);
    return periods.map((period)=>({...period,barberId:currentBarber.id}));
  });
  res.json(updated);
}));

app.post("/api/engine/visits", get(async (req, res) => {
  if (postgresMode) return;
  const body = req.body;
  assert(body.customer && body.salonId, "customer and salonId are required", 400);
 if (req.auth.role==="customer") assert(["walk_in","qr"].includes(body.channel||"walk_in"),"Customers may only enroll a walk-in visit",403);
 else await authorizeSalon(req, body.salonId, ["owner", "staff"], body.branchId||null);
  const result = await mutate(async () => {
    const data = await readData();
    const salon = data.salons.find((item) => item.id === body.salonId);
    assert(salon, "Salon not found", 404);
   const customerId=req.auth.role==="customer"?req.auth.id:body.customerId||null;
   assert(!data.visits.some((visit)=>visit.salonId===body.salonId
     && sameVisitCustomer(visit,customerId,body.customer)
     && ACTIVE_VISIT_STATUSES.includes(visit.status)), "Customer already has an active visit");
    const visit = {
      id: id(),
      salonId: body.salonId,
      customer: body.customer,
      customerId,
      channel: req.auth.role==="customer"?(body.channel||"walk_in"):body.channel||"walk_in",
      serviceIds: body.serviceIds || (body.serviceId ? [body.serviceId] : []),
      branchId: body.branchId || null,
      preferredBarberId: body.preferredBarberId || null,
      assignedBarberId: null,
      status: req.auth.role==="customer"?"checked_in":body.channel === "appointment" ? "requested" : "checked_in",
      appointmentAt: body.appointmentAt || null,
      appointmentId: body.appointmentId || null,
      physicalCheckedIn: body.channel !== "appointment" && body.channel !== "on_the_way",
      createdAt: now(),
      updatedAt: now(),
      durationExtensionMinutes: 0,
    };
    assert(visit.serviceIds.length>0&&new Set(visit.serviceIds).size===visit.serviceIds.length,"Unique services are required",400);
    const visitServices=visit.serviceIds.map((serviceId)=>data.services.find((service)=>service.id===serviceId&&service.salonId===body.salonId&&service.active!==false));
    assert(visitServices.every(Boolean),"Invalid service",400);
    const serviceBranches=[...new Set(visitServices.map((service)=>service.branchId).filter(Boolean))];
    assert(serviceBranches.length<=1&&(!serviceBranches.length||visitServices.every((service)=>service.branchId)),"Services span multiple branches",400);
    if (visit.branchId) {
      assert((data.branches||data.salonBranches||[]).some((branch)=>branch.id===visit.branchId&&branch.salonId===body.salonId),"Branch not found in salon",400);
      assert(!serviceBranches.length||serviceBranches[0]===visit.branchId,"Service is not available at this branch",400);
    }
    visit.branchId=visit.branchId||serviceBranches[0]||null;
    if (body.preferredBarberId) {
      const barber = data.barbers.find((item) => item.id === body.preferredBarberId && item.salonId === body.salonId);
      assert(barber, "Invalid barber", 400);
      assert(!barber.branchId||!visit.branchId||barber.branchId===visit.branchId,"Barber is assigned to another branch",409);
      visit.branchId=visit.branchId||barber.branchId||null;
      assert(barber.active !== false && (!barber.branchId || barber.branchId===visit.branchId),"Barber unavailable",409);
      assert(visit.serviceIds.every((serviceId) => hasSkill(barber, serviceId)), "Barber lacks requested skill", 409);
    }
    if(visit.appointmentId)assert(visit.channel==="appointment"&&data.appointments.some(a=>a.id===visit.appointmentId&&a.salonId===visit.salonId&&(a.branchId||null)===visit.branchId&&!TERMINAL_VISIT_STATUSES.includes(a.status))&&!data.visits.some(v=>v.appointmentId===visit.appointmentId),"Invalid or linked appointment",409);
    captureServiceTerms(data,visit,data.appointments.find(a=>a.id===visit.appointmentId)?.serviceSnapshot||[]);
    data.visits.push(visit);
    audit(data, actor(req).id, "visit_created", "visit", visit.id, { channel: visit.channel, salonId: visit.salonId });
    await writeData(data);
    return visit;
  });
  res.status(201).json(result);
}));

app.post("/api/engine/visits/:id/on-the-way", get(async (req, res) => {
  const result = await mutate(async () => {
    const data = await readData();
    const visit = data.visits.find((item) => item.id === req.params.id);
    assert(visit, "Visit not found", 404);
    await authorizeVisit(req, visit, { customerActions: true, barberRoles: ["owner", "staff"] });
    validateTransition(visit,"on_the_way");
    visit.status = "on_the_way";
    visit.physicalCheckedIn = false;
    visit.updatedAt = now();
    audit(data, actor(req).id, "on_the_way", "visit", visit.id, {});
    await writeData(data);
    return visit;
  });
  res.json(result);
}));

app.post("/api/engine/visits/:id/check-in", get(async (req, res) => {
  const result = await mutate(async () => {
    const data = await readData();
    const visit = data.visits.find((item) => item.id === req.params.id);
    assert(visit, "Visit not found", 404);
    await authorizeVisit(req, visit, { customerActions: true, barberRoles: ["owner", "staff", "barber"] });
    assert(!TERMINAL_VISIT_STATUSES.includes(visit.status), "Visit is terminal", 409);
    assert(["requested","on_the_way","checked_in","waiting"].includes(visit.status),"Invalid check-in",409);
    if (visit.appointmentAt) {
      const policy = normalizePolicy((data.salonPolicies || []).find((policy) => policy.salonId === visit.salonId)?.policy);
      const minutesFromAppointment = (new Date(req.body.at || now()).getTime() - new Date(visit.appointmentAt).getTime()) / 60000;
      visit.arrivalClassification = minutesFromAppointment < -policy.graceMinutes ? "early"
        : minutesFromAppointment > policy.lateMinutes ? "late"
        : minutesFromAppointment > policy.graceMinutes ? "late_grace"
        : "on_time";
    }
    visit.status = "checked_in";
    visit.physicalCheckedIn = true;
    visit.checkedInAt = now();
    visit.updatedAt = now();
    audit(data, actor(req).id, "checked_in", "visit", visit.id, {});
    await writeData(data);
    return visit;
  });
  res.json(result);
}));

app.post("/api/engine/visits/:id/assign", get(async (req, res) => {
  const result = await mutate(async () => {
    const data = await readData();
    const visit = data.visits.find((item) => item.id === req.params.id);
    assert(visit, "Visit not found", 404);
    await authorizeSalon(req, visit.salonId, ["owner", "staff"]);
    const barber = data.barbers.find((item) => item.id === req.body.barberId && item.salonId === visit.salonId);
    assert(barber, "Barber not found", 404);
    validateAssignment(visit);
    assert(barber.active !== false && (!barber.branchId || barber.branchId===visit.branchId),"Barber unavailable",409);
    assert(visit.serviceIds.every((serviceId) => hasSkill(barber, serviceId)), "Barber lacks requested skill", 409);
    assert(!barberIsUnavailable(barber, req.body.at || now()), "Barber is unavailable", 409);
    assert(!barberHasConflict(data, barber.id, req.body.at || now(), new Date(new Date(req.body.at || now()).getTime() + visitDuration(data, visit) * 60000).toISOString()), "Barber is already assigned", 409);
    assert(!data.visits.some((item) => item.id !== visit.id && item.assignedBarberId === barber.id && ["assigned", "serving", "paused"].includes(item.status)), "Barber has an active assignment", 409);
    const policy = normalizePolicy((data.salonPolicies || []).find((policy) => policy.salonId === visit.salonId)?.policy);
    const requestedAt = new Date(req.body.at || now()).getTime();
    assert(jsonCapacity(data,visit.salonId,visit.branchId||barber.branchId,visit.appointmentId,visit.id)(requestedAt,requestedAt+visitDuration(data,visit)*60000),"No available chairs",409);
    const protectedAppointment = (data.visits || []).find((item) =>
      item.id !== visit.id && item.salonId === visit.salonId &&
      item.channel === "appointment" && item.appointmentAt &&
      ["requested", "checked_in", "on_the_way", "waiting", "assigned"].includes(item.status) &&
      (item.assignedBarberId ? item.assignedBarberId === barber.id : true) &&
      (!item.branchId || !visit.branchId || item.branchId===visit.branchId) &&
      Date.parse(item.appointmentAt) < requestedAt + (visitDuration(data,visit)+policy.appointmentProtectedMinutes)*60000 &&
      Date.parse(item.appointmentAt)+Math.max(visitDuration(data,item),policy.appointmentProtectedMinutes)*60000 > requestedAt);
    assert(!protectedAppointment || visit.channel === "appointment", "Time window is protected for a confirmed appointment", 409);
    visit.assignedBarberId = barber.id;
    visit.branchId ||= barber.branchId || null;
    visit.status = "assigned";
    visit.startedAt = null;
    visit.updatedAt = now();
    audit(data, actor(req).id, "barber_assigned", "visit", visit.id, { barberId: barber.id });
    await writeData(data);
    return visit;
  });
  res.json(result);
}));

app.post("/api/engine/visits/:id/extend", get(async (req, res) => {
  const result = await mutate(async () => {
    const data = await readData();
    const visit = data.visits.find((item) => item.id === req.params.id);
    assert(visit, "Visit not found", 404);
    await authorizeVisit(req, visit, { barberRoles: ["owner", "staff", "barber"] });
    assert(!TERMINAL_VISIT_STATUSES.includes(visit.status),"Visit is terminal",409);
    const minutes = Number(req.body.minutes);
    assert(Number.isFinite(minutes) && minutes >= 0, "minutes must be non-negative", 400);
    visit.durationExtensionMinutes = (visit.durationExtensionMinutes || 0) + minutes;
    checkJsonVisit(data,visit);
    visit.updatedAt = now();
    audit(data, actor(req).id, "duration_extended", "visit", visit.id, { minutes });
    await writeData(data);
    return visit;
  });
  res.json(result);
}));

app.post("/api/engine/visits/:id/services", get(async (req, res) => {
  const result = await mutate(async () => {
    const data = await readData();
    const visit = data.visits.find((item) => item.id === req.params.id);
    assert(visit, "Visit not found", 404);
    await authorizeVisit(req, visit, { barberRoles: ["owner", "staff", "barber"] });
    const serviceIds = Array.isArray(req.body.serviceIds) ? req.body.serviceIds : [];
    assert(serviceIds.length, "serviceIds are required", 400);
    assert(!TERMINAL_VISIT_STATUSES.includes(visit.status),"Visit is terminal",409);
    const assigned = data.barbers.find(b=>b.id===visit.assignedBarberId && b.salonId===visit.salonId && b.active!==false && (!b.branchId || b.branchId===visit.branchId));
    assert(serviceIds.every(id=>data.services.some(service=>service.id===id && service.salonId===visit.salonId &&
      service.active!==false && (!service.branchId || service.branchId===visit.branchId)) &&
      (!visit.assignedBarberId || (assigned && hasSkill(assigned,id)))), "Invalid service",400);
    visit.serviceIds = [...new Set([...(visit.serviceIds || []), ...serviceIds])];
    captureServiceTerms(data,visit);
    checkJsonVisit(data,visit);
    visit.updatedAt = now();
    audit(data, actor(req).id, "services_added", "visit", visit.id, { serviceIds });
    await writeData(data);
    return visit;
  });
  res.json(result);
}));

app.patch("/api/engine/visits/:id/status", get(async (req, res) => {
  const result = await mutate(async () => {
    const data = await readData();
    const visit = data.visits.find((item) => item.id === req.params.id);
    assert(visit, "Visit not found", 404);
    if (req.auth.role === "customer") {
      assert(visit.customerId === req.auth.id && req.body.status === "cancelled", "Forbidden", 403);
    } else {
      await authorizeVisit(req, visit, { barberRoles: ["owner", "staff", "barber"] });
    }
    const allowed = [...ACTIVE_VISIT_STATUSES, ...TERMINAL_VISIT_STATUSES];
    assert(allowed.includes(req.body.status), "Invalid status", 400);
    validateTransition(visit,req.body.status);
    visit.status = req.body.status;
    if (visit.status==="serving") visit.startedAt ||= now();
    checkJsonVisit(data,visit);
    if (req.body.status==="checked_in") {
      visit.physicalCheckedIn=true;
      visit.checkedInAt=now();
    }
    visit.updatedAt = now();
    if (visit.appointmentId&&TERMINAL_VISIT_STATUSES.includes(req.body.status)) {
      const appointment=data.appointments.find((item)=>item.id===visit.appointmentId);
      if (appointment) {
        appointment.status=req.body.status;
        appointment.updatedAt=now();
      }
    }
    audit(data, actor(req).id, "status_changed", "visit", visit.id, { status: req.body.status });
    await writeData(data);
    return visit;
  });
  res.json(result);
}));

app.put("/api/engine/salons/:salonId/policy", get(async (req, res) => {
  const result = await mutate(async () => {
    await authorizeSalon(req, req.params.salonId, ["owner"]);
    const data = await readData();
    data.salonPolicies ||= [];
    const policy = normalizePolicy(req.body);
    const existing = data.salonPolicies.find((item) => item.salonId === req.params.salonId);
    if (existing) existing.policy = policy;
    else data.salonPolicies.push({ salonId: req.params.salonId, policy });
    audit(data, actor(req).id, "policy_updated", "salon", req.params.salonId, policy);
    await writeData(data);
    return policy;
  });
  res.json(result);
}));

app.post("/api/engine/barbers/:barberId/unavailability", get(async (req, res) => {
  const result = await mutate(async () => {
    const data = await readData();
    const barber = data.barbers.find((item) => item.id === req.params.barberId);
    assert(barber, "Barber not found", 404);
    await authorizeBarberSelf(req, barber);
    if (req.body.action==="resume") {
      const active = (barber.unavailability || []).find(item=>item.reason==="Break" && Date.parse(item.start)<Date.now() && Date.parse(item.end)>Date.now());
      assert(active,"No active break",409);
      active.end=now();
      audit(data,actor(req).id,"barber_resumed","barber",barber.id,{});
      await writeData(data);
      return {resumed:true};
    }
    const period = { start: req.body.start, end: req.body.end, reason: req.body.reason || "unavailable" };
    assert(period.start && period.end && new Date(period.start) < new Date(period.end), "Valid start and end required", 400);
    barber.unavailability ||= [];
    const overlaps = item=>Date.parse(item.start || item.startsAt || item.startAt)<Date.parse(period.end)
      && Date.parse(item.end || item.endsAt)>Date.parse(period.start);
    assert(![...barber.unavailability,...(barber.breaks||[])].some(overlaps),"Already unavailable during this time",409);
    assert(!data.appointments.some(a=>a.barberId===barber.id && !["completed","cancelled","no_show"].includes(a.status) && overlaps(a)),"Conflicts with an existing appointment",409);
    barber.unavailability.push(period);
    audit(data, actor(req).id, "barber_unavailable", "barber", barber.id, period);
    await writeData(data);
    return barber;
  });
  res.json(result);
}));

if(!postgresMode)app.get("/api/engine/salons/:salonId/live",get(async(req,res)=>{
  const {salonId}=req.params;
  const branchId=req.query.branchId||null;
  if(!["customer","owner","staff"].includes(req.auth.role))return res.status(403).json({error:"Forbidden"});
  const data=await readData();
  const salon=(data.salons||[]).find(item=>item.id===salonId);
  const branch=(data.branches||data.salonBranches||[]).find(item=>
    item.id===branchId&&item.salonId===salonId);
  assert(salon&&branch&&salon.status==="active"&&branch.active!==false&&branch.status!=="inactive",
    "Branch unavailable",404);
  if(req.auth.role!=="customer")await authorizeSalon(req,salonId,["owner","staff"],branchId);
  const ids=String(req.query.services||"").split(",").filter(Boolean);
  const branchServices=(data.services||[]).filter(service=>
    service.salonId===salonId&&service.active!==false&&(!service.branchId||service.branchId===branchId));
  const selectedServices=ids.length
    ?branchServices.filter(service=>ids.includes(service.id))
    :branchServices.slice().sort((a,b)=>
      Number(a.durationMinutes??a.duration??30)-Number(b.durationMinutes??b.duration??30)).slice(0,1);
  assert(!ids.length||selectedServices.length===ids.length,"Invalid service",400);
  const visits=sortedQueue({...data,visits:(data.visits||[]).filter(visit=>
    (visit.branchId||null)===branchId)},salonId);
  const branchBarbers=(data.barbers||[]).filter(barber=>
    barber.salonId===salonId&&barber.active!==false&&(!barber.branchId||barber.branchId===branchId));
  const queueData={...data,visits,barbers:branchBarbers};
  const waiting=[],serving=[];
  let mine=null;
  for(const visit of visits){
    const ongoing=["serving","paused"].includes(visit.status);
    const entry={token:visit.tokenNumber,minutes:waitingEstimate(queueData,visit),
      status:visit.status,barberId:visit.assignedBarberId||null,
      startedAt:visit.startedAt||null,durationMinutes:visitDuration(queueData,visit)};
    if(visit.customerId===req.auth.id){
      mine={...entry,id:visit.id,ahead:ongoing?0:waiting.length,status:visit.status,
        called:visit.calledAt,delayed:visit.delayedAt,items:visit.serviceSnapshot};
    }
    (ongoing?serving:waiting).push(entry);
  }
  const activePeriod=(periods,barberId)=>{
    const period=periods.find(item=>{
      if(item.barberId&&item.barberId!==barberId)return false;
      const start=Date.parse(item.start||item.startsAt||item.starts_at||"");
      const end=Date.parse(item.end||item.endsAt||item.ends_at||"");
      return Number.isFinite(start)&&Number.isFinite(end)&&start<=Date.now()&&end>Date.now();
    });
    return period||null;
  };
  const barbers=branchBarbers.map(barber=>{
    const breakPeriod=activePeriod([
      ...(barber.breaks||[]),
      ...(data.barberBreaks||[]).filter(period=>period.barberId===barber.id),
    ],barber.id);
    const leavePeriod=activePeriod([
      ...(barber.leaves||[]),
      ...(barber.unavailability||[]),
      ...(data.barberLeaves||[]).filter(period=>period.barberId===barber.id),
    ],barber.id);
    const isLeaveBreak=String(leavePeriod?.reason||"").toLowerCase()==="break";
    const active=serving.find(item=>item.barberId===barber.id);
    return {
      id:barber.id,name:barber.name||"Barber",
      status:breakPeriod||isLeaveBreak?"break":leavePeriod?"leave":
        active?.status==="paused"?"paused":active?"serving":"available",
      token:active?.token??null,startedAt:active?.startedAt??null,
      durationMinutes:active?.durationMinutes??null,
    };
  });
  const plannedServices=selectedServices.map(service=>({
    id:service.id,name:service.name,priceInr:Number(service.priceInr??service.price??0),
    durationMinutes:Number(service.durationMinutes??service.duration??30),
  }));
  const extra={id:"__live_queue_preview__",salonId,branchId,status:"checked_in",
    channel:"walk_in",serviceIds:plannedServices.map(service=>service.id),
    serviceSnapshot:plannedServices,createdAt:now()};
  const previewData={...queueData,visits:[...visits,extra]};
  const weekdayNames=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const localParts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{
    timeZone:branch.timezone||salon.timezone||"Asia/Kolkata",
    weekday:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23",
  }).formatToParts(new Date()).filter(part=>part.type!=="literal").map(part=>[part.type,part.value]));
  const weekday=weekdayNames.indexOf(localParts.weekday);
  const minute=Number(localParts.hour)*60+Number(localParts.minute);
  const hours=(data.salonWorkingHours||[]).filter(item=>
    item.salonId===salonId&&item.branchId===branchId);
  const open=hours.some(item=>{
    const start=Number(item.opensAt.slice(0,2))*60+Number(item.opensAt.slice(3,5));
    const end=Number(item.closesAt.slice(0,2))*60+Number(item.closesAt.slice(3,5));
    return start<=end
      ?item.weekday===weekday&&minute>=start&&minute<end
      :item.weekday===weekday&&minute>=start
        ||(item.weekday+1)%7===weekday&&minute<end;
  });
  const maximumToken=visits.reduce((maximum,visit)=>{
    const number=Number(String(visit.tokenNumber??"").replace(/^T-/i,""));
    return Number.isFinite(number)?Math.max(maximum,number):maximum;
  },0);
  res.set("Cache-Control","private, no-store").json({
    name:salon.name,branch:branch.name,address:branch.address||salon.address||"",
    latitude:branch.latitude??salon.latitude??null,longitude:branch.longitude??salon.longitude??null,
    open,preview:maximumToken+1,barberCount:branchBarbers.length,barbers,waiting,serving,mine,
    minutes:waitingEstimate(previewData,extra),at:Date.now(),
  });
}));

if(!postgresMode)app.post("/api/engine/salons/:salonId/queue/call",get(async(req,res)=>{
  const {salonId}=req.params,branch=req.body.branchId||null;
  await authorizeSalon(req,salonId,["owner","staff"],branch);
  await mutate(async()=>{
    const data=await readData();
    const first=sortedQueue(data,salonId).find(v=>(!branch||v.branchId===branch)
      &&["checked_in","waiting","assigned"].includes(v.status)&& (v.channel!=="appointment"||v.physicalCheckedIn));
    assert(first&&!first.calledAt&&first.id===req.body.visitId,"Queue changed. Refresh before calling.",409);
    first.calledAt=now();
    if(first.customerId)data.notifications.push({id:id(),userId:first.customerId,salonId,type:"queue_called",payload:{visitId:first.id,message:"Your turn is ready. Please see the salon team."},createdAt:now()});
    await writeData(data);
  });
  res.json({called:true});
}));

app.get("/api/engine/salons/:salonId/queue", get(async (req, res) => {
  const membership = await authorizeSalon(
    req,
    req.params.salonId,
    ["owner", "staff", "barber"],
    req.query.branchId || null,
  );
  const data = await readData();
  let visits = sortedQueue(data, req.params.salonId);
  const branchId = membership.branch_id || req.query.branchId || null;
  if (branchId) visits = visits.filter((visit) => (visit.branchId || null) === branchId);
  if (membership.role === "barber") {
    const barberId = data.barbers.find((item) => item.userId === req.auth.id && item.salonId === req.params.salonId)?.id;
    visits = visits.filter((visit) => visit.assignedBarberId === barberId);
  }
  const queue = visits.map((visit) => ({ ...visit, estimatedWaitMinutes: waitingEstimate(data, visit) }));
  if(req.query.today==="1"&&["owner","staff"].includes(membership.role))queue.push(...data.visits.filter(v=>v.salonId===req.params.salonId&&(!branchId||v.branchId===branchId)&&v.status==="completed"&&localDateAt(v.updatedAt,"Asia/Kolkata")===localDateAt(new Date(),"Asia/Kolkata")));
  res.json(queue);
}));

app.delete("/api/:collection/:id", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (!collections.includes(req.params.collection)) return res.status(404).json({ error: "Collection not found" });
  if (postgresMode) {
    const tableByCollection={users:"users",salons:"salons",services:"services",barbers:"barbers",visits:"visits",appointments:"appointments",notifications:"notifications",payments:"payments",subscriptions:"subscriptions",reviews:"reviews",complaints:"complaints",auditLogs:"audit_logs"};
    const table=tableByCollection[req.params.collection];
    if (!table) return res.status(404).json({error:"Collection not found"});
    const client=await pgRepositories.pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      result=await client.query(`DELETE FROM ${table} WHERE id=$1 RETURNING id`,[req.params.id]);
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({error:"Not found"});
      }
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,$3,$4,'{}')",
        [req.auth.id,`admin_${req.params.collection}_deleted`,req.params.collection,req.params.id],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(()=>{});
      throw error;
    } finally {
      client.release();
    }
    return res.status(204).send();
  }
  const data = await readData();
  const before = data[req.params.collection].length;
  data[req.params.collection] = data[req.params.collection].filter((item) => item.id !== req.params.id);
  if (before === data[req.params.collection].length) return res.status(404).json({ error: "Not found" });
  audit(data,req.auth.id,`admin_${req.params.collection}_deleted`,req.params.collection,req.params.id,{});
  await writeData(data);
  res.status(204).send();
}));

app.get("/api/admin/overview", get(async (_req, res) => {
  assert(_req.auth.role === "super_admin", "Forbidden", 403);
  if (postgresMode) {
    const tables=["users","salons","services","barbers","visits","appointments","notifications","payments","subscriptions","reviews","complaints","audit_logs"];
    const counts={};
    for (const table of tables) counts[table]=Number((await pgRepositories.pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
    return res.json(counts);
  }
  const data = await readData();
  res.json(Object.fromEntries(collections.map((collection) => [collection, data[collection].length])));
}));

const communicationAudiences = new Map([
  ["admin", ["super_admin"]], ["owners", ["owner"]], ["barbers", ["barber"]], ["customers", ["customer"]],
]);
function normalizeCommunicationDraft(input) {
  assert(input && typeof input === "object" && !Array.isArray(input), "Draft details are required", 400);
  const title = String(input.title || "").trim();
  const details = String(input.details || "").trim();
  const audience = String(input.audience || "");
  const kind = input.kind === "alert" ? "alert" : "announcement";
  assert(title.length >= 3 && title.length <= 160, "Title must be 3 to 160 characters", 400);
  assert(details.length >= 3 && details.length <= 4000, "Message must be 3 to 4000 characters", 400);
  assert(communicationAudiences.has(audience), "Audience is not supported", 400);
  return { title, details, audience, kind, status: "draft" };
}
async function communicationAudienceCount(executor, audience) {
  const roles = communicationAudiences.get(audience);
  const result = await executor.query("SELECT count(*) FROM users WHERE role=ANY($1::text[]) AND status='active'", [roles]);
  return Number(result.rows[0].count);
}

app.post("/api/admin/communications/drafts", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  const draft = normalizeCommunicationDraft(req.body);
  if (postgresMode) {
    const audienceCount = await communicationAudienceCount(pgRepositories.pool, draft.audience);
    const created = await pgRepositories.pool.query(
      "INSERT INTO notifications(id,type,payload) VALUES(gen_random_uuid(),$1,$2) RETURNING *",
      ["platform_communication", draft],
    );
    await pgRepositories.pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'communication_draft_created','notification',$2,$3)",
      [req.auth.id, created.rows[0].id, { audience: draft.audience, kind: draft.kind }],
    );
    return res.status(201).json({ notification: apiRow(created.rows[0]), audienceCount, deliveryConfigured: false });
  }
  const result = await mutate(async () => {
    const data = await readData();
    const audienceCount = (data.users || []).filter((user) => communicationAudiences.get(draft.audience).includes(user.role) && user.status !== "suspended").length;
    const notification = { id: id(), type: "platform_communication", payload: draft, createdAt: now() };
    data.notifications.push(notification);
    audit(data, req.auth.id, "communication_draft_created", "notification", notification.id, { audience: draft.audience, kind: draft.kind });
    await writeData(data);
    return { notification, audienceCount, deliveryConfigured: false };
  });
  res.status(201).json(result);
}));

app.patch("/api/admin/communications/drafts/:id", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  const draft = normalizeCommunicationDraft(req.body);
  if (postgresMode) {
    const audienceCount = await communicationAudienceCount(pgRepositories.pool, draft.audience);
    const updated = await pgRepositories.pool.query(
      "UPDATE notifications SET payload=$2,updated_at=now() WHERE id=$1 AND type='platform_communication' RETURNING *",
      [req.params.id, draft],
    );
    if (!updated.rowCount) return res.status(404).json({ error: "Draft not found" });
    await pgRepositories.pool.query("INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'communication_draft_updated','notification',$2,$3)",
      [req.auth.id, req.params.id, { audience: draft.audience, kind: draft.kind }]);
    return res.json({ notification: apiRow(updated.rows[0]), audienceCount, deliveryConfigured: false });
  }
  const result = await mutate(async () => {
    const data = await readData();
    const notification = data.notifications.find((item) => item.id === req.params.id && item.type === "platform_communication");
    assert(notification, "Draft not found", 404);
    notification.payload = draft;
    notification.updatedAt = now();
    audit(data, req.auth.id, "communication_draft_updated", "notification", notification.id, { audience: draft.audience, kind: draft.kind });
    await writeData(data);
    return { notification, audienceCount: (data.users || []).filter((user) => communicationAudiences.get(draft.audience).includes(user.role) && user.status !== "suspended").length, deliveryConfigured: false };
  });
  res.json(result);
}));

app.post("/api/admin/communications/:id/read", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (postgresMode) {
    const updated = await pgRepositories.pool.query("UPDATE notifications SET read_at=COALESCE(read_at,now()),updated_at=now() WHERE id=$1 RETURNING *", [req.params.id]);
    if (!updated.rowCount) return res.status(404).json({ error: "Alert not found" });
    return res.json(apiRow(updated.rows[0]));
  }
  const result = await mutate(async () => {
    const data = await readData();
    const notification = data.notifications.find((item) => item.id === req.params.id);
    assert(notification, "Alert not found", 404);
    notification.readAt ||= now();
    await writeData(data);
    return notification;
  });
  res.json(result);
}));

app.get("/api/admin/workspace", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (postgresMode) {
    const [
      users,
      salons,
      memberships,
      visits,
      appointments,
      payments,
      subscriptions,
      reviews,
      complaints,
      notifications,
      auditLogs,
      ownerApplications,
    ] = await Promise.all([
      pgRepositories.pool.query("SELECT id,phone,role,status,created_at FROM users ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM salons ORDER BY name"),
      pgRepositories.pool.query("SELECT * FROM salon_members ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM visits ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM appointments ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM payments ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM subscriptions ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM reviews ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM complaints ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM notifications ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM audit_logs ORDER BY created_at DESC"),
      pgRepositories.pool.query("SELECT * FROM owner_applications ORDER BY created_at DESC"),
    ]);
    const overview = {
      users: users.rowCount,
      salons: salons.rowCount,
      visits: visits.rowCount,
      appointments: appointments.rowCount,
      payments: payments.rowCount,
      subscriptions: subscriptions.rowCount,
      reviews: reviews.rowCount,
      complaints: complaints.rowCount,
      notifications: notifications.rowCount,
      auditLogs: auditLogs.rowCount,
      ownerApplications: ownerApplications.rowCount,
    };
    return res.json({
      overview,
      users: apiRows(users.rows),
      salons: apiRows(salons.rows),
      memberships: apiRows(memberships.rows),
      visits: apiRows(visits.rows),
      appointments: apiRows(appointments.rows),
      payments: apiRows(payments.rows),
      subscriptions: apiRows(subscriptions.rows),
      reviews: apiRows(reviews.rows),
      complaints: apiRows(complaints.rows),
      notifications: apiRows(notifications.rows),
      auditLogs: apiRows(auditLogs.rows),
      ownerApplications: apiRows(ownerApplications.rows),
      settings: {
        storage: "postgres",
        developmentAuth: devAuth,
        otpDeliveryConfigured: smsEnabled || stagingEmailEnabled,
        notificationDeliveryConfigured: false,
      },
    });
  }
  const data = await readData();
  const overview = Object.fromEntries(collections.map((collection) => [collection, data[collection].length]));
  return res.json({
    overview,
    users: data.users,
    salons: data.salons,
    memberships: data.salonMembers,
    visits: data.visits,
    appointments: data.appointments,
    payments: data.payments,
    subscriptions: data.subscriptions,
    reviews: data.reviews,
    complaints: data.complaints,
    notifications: data.notifications,
    auditLogs: data.auditLogs,
    ownerApplications: data.ownerApplications,
    settings: {
      storage: "json",
      developmentAuth: devAuth,
      otpDeliveryConfigured: smsEnabled || stagingEmailEnabled,
      notificationDeliveryConfigured: false,
      platformSettings: data.platformSettings || [],
    },
  });
}));

app.get("/api/admin/onboarding/applications", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      "SELECT * FROM owner_applications ORDER BY created_at DESC",
    );
    return res.json(apiRows(result.rows));
  }
  const data = await readData();
  res.json(data.ownerApplications || []);
}));

app.patch("/api/admin/onboarding/applications/:id/status", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(["approved", "rejected", "correction_requested"].includes(req.body?.status),
    "Invalid application status", 400);
  if (req.body.status !== "approved") {
    assert(typeof req.body?.reviewNotes === "string" && req.body.reviewNotes.trim(),
      "Review notes are required", 400);
  }
  if (postgresMode) {
    const client = await pgRepositories.pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT * FROM owner_applications WHERE id=$1 FOR UPDATE",
        [req.params.id],
      );
      if (!current.rowCount) {
        const error = new Error("Application not found");
        error.status = 404;
        throw error;
      }
      const application = current.rows[0];
      assert(["pending", "correction_requested"].includes(application.status),
        "Application review is already final", 409);
      let salonId = application.salon_id;
      if (req.body.status === "approved") {
        const salon = await client.query(
          `INSERT INTO salons(id,name,address,timezone,status,latitude,longitude,locality,city,pin_code,
                              business_phone,business_email,created_at)
           VALUES(gen_random_uuid(),$1,$2,'Asia/Kolkata','active',$3,$4,$5,$6,$7,$8,$9,now()) RETURNING id`,
          [application.salon_name, application.address, application.latitude,
            application.longitude, application.locality, application.city, application.pin_code,
            application.business_phone, application.business_email],
        );
        salonId = salon.rows[0].id;
        const branch = await client.query(
          `INSERT INTO salon_branches(id,salon_id,name,address,timezone,latitude,longitude,locality,city,pin_code,created_at)
           VALUES(gen_random_uuid(),$1,$2,$3,'Asia/Kolkata',$4,$5,$6,$7,$8,now()) RETURNING id`,
          [salonId, application.salon_name, application.address, application.latitude,
            application.longitude, application.locality, application.city, application.pin_code],
        );
        await client.query(
          "INSERT INTO salon_members(salon_id,user_id,role,branch_id) VALUES($1,$2,'owner',$3)",
          [salonId, application.applicant_user_id, branch.rows[0].id],
        );
        await client.query(
          "UPDATE users SET role='owner',updated_at=now() WHERE id=$1",
          [application.applicant_user_id],
        );
      }
      const result = await client.query(
        `UPDATE owner_applications
         SET status=$2,review_notes=$3,reviewed_by=$4,reviewed_at=now(),salon_id=$5,updated_at=now()
         WHERE id=$1 RETURNING *`,
        [req.params.id, req.body.status, req.body.reviewNotes || null, req.auth.id, salonId],
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'owner_application',$3,$4)",
        [req.auth.id, `owner_application_${req.body.status}`, req.params.id,
          { status: req.body.status, salonId }],
      );
      await client.query("COMMIT");
      return res.json(apiRow(result.rows[0]));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  const result = await mutate(async () => {
    const data = await readData();
    const application = (data.ownerApplications || []).find((item) => item.id === req.params.id);
    assert(application, "Application not found", 404);
    assert(["pending", "correction_requested"].includes(application.status),
      "Application review is already final", 409);
    if (req.body.status === "approved") {
      const salon = {
        id: id(),
        name: application.salonName,
        address: application.address,
        locality: application.locality,
        city: application.city,
        pinCode: application.pinCode,
        businessPhone: application.businessPhone || null,
        businessEmail: application.businessEmail || null,
        latitude: application.latitude,
        longitude: application.longitude,
        timezone: "Asia/Kolkata",
        status: "active",
        createdAt: now(),
        updatedAt: now(),
      };
      const branch = {
        id: id(),
        salonId: salon.id,
        name: application.salonName,
        address: application.address,
        locality: application.locality,
        city: application.city,
        pinCode: application.pinCode,
        latitude: application.latitude,
        longitude: application.longitude,
        timezone: "Asia/Kolkata",
        createdAt: now(),
      };
      data.salons.push(salon);
      data.branches ||= [];
      data.branches.push(branch);
      data.salonMembers.push({
        salonId: salon.id,
        userId: application.applicantUserId,
        role: "owner",
        branchId: branch.id,
      });
      const applicant = data.users.find((item) => item.id === application.applicantUserId);
      assert(applicant, "Applicant account not found", 404);
      applicant.role = "owner";
      applicant.updatedAt = now();
      application.salonId = salon.id;
    }
    application.status = req.body.status;
    application.reviewNotes = req.body.reviewNotes || null;
    application.reviewedBy = req.auth.id;
    application.reviewedAt = now();
    application.updatedAt = now();
    audit(data, req.auth.id, `owner_application_${req.body.status}`, "owner_application",
      application.id, { status: req.body.status, salonId: application.salonId || null });
    await writeData(data);
    return application;
  });
  res.json(result);
}));

app.patch("/api/admin/salons/:id/status", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(["pending", "active", "restricted"].includes(req.body?.status), "Invalid salon status", 400);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      "UPDATE salons SET status=$2,updated_at=now() WHERE id=$1 RETURNING *",
      [req.params.id, req.body.status],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Salon not found" });
    await pgRepositories.pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'admin_salon_status_changed','salon',$2,$3)",
      [req.auth.id, req.params.id, { status: req.body.status }],
    );
    return res.json(apiRow(result.rows[0]));
  }
  const result = await mutate(async () => {
    const data = await readData();
    const salon = data.salons.find((item) => item.id === req.params.id);
    assert(salon, "Salon not found", 404);
    salon.status = req.body.status;
    salon.updatedAt = now();
    audit(data, req.auth.id, "admin_salon_status_changed", "salon", salon.id, { status: salon.status });
    await writeData(data);
    return salon;
  });
  res.json(result);
}));

app.patch("/api/admin/users/:id/status", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(["active", "suspended"].includes(req.body?.status), "Invalid user status", 400);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      "UPDATE users SET status=$2,updated_at=now() WHERE id=$1 RETURNING *",
      [req.params.id, req.body.status],
    );
    if (!result.rowCount) return res.status(404).json({ error: "User not found" });
    await pgRepositories.pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'admin_user_status_changed','user',$2,$3)",
      [req.auth.id, req.params.id, { status: req.body.status }],
    );
    return res.json(apiRow(result.rows[0]));
  }
  const result = await mutate(async () => {
    const data = await readData();
    const user = data.users.find((item) => item.id === req.params.id);
    assert(user, "User not found", 404);
    user.status = req.body.status;
    user.updatedAt = now();
    audit(data, req.auth.id, "admin_user_status_changed", "user", user.id, { status: user.status });
    await writeData(data);
    return user;
  });
  res.json(result);
}));

app.patch("/api/admin/complaints/:id/status", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(["open", "review", "resolved", "closed"].includes(req.body?.status), "Invalid complaint status", 400);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      "UPDATE complaints SET status=$2,updated_at=now() WHERE id=$1 RETURNING *",
      [req.params.id, req.body.status],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Complaint not found" });
    await pgRepositories.pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'admin_complaint_status_changed','complaint',$2,$3)",
      [req.auth.id, req.params.id, { status: req.body.status }],
    );
    return res.json(apiRow(result.rows[0]));
  }
  const result = await mutate(async () => {
    const data = await readData();
    const complaint = data.complaints.find((item) => item.id === req.params.id);
    assert(complaint, "Complaint not found", 404);
    complaint.status = req.body.status;
    complaint.updatedAt = now();
    audit(data, req.auth.id, "admin_complaint_status_changed", "complaint", complaint.id, { status: complaint.status });
    await writeData(data);
    return complaint;
  });
  res.json(result);
}));

app.patch("/api/notifications/:id/read", get(async (req,res) => {
  if (postgresMode) {
    const result=await pgRepositories.pool.query(
      "UPDATE notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id,read_at",
      [req.params.id,req.auth.id]);
    assert(result.rowCount,"Notification not found",404);
    return res.json(apiRow(result.rows[0]));
  }
  const result=await mutate(async()=>{
    const data=await readData();
    const item=data.notifications.find(n=>n.id===req.params.id && (n.userId||n.user_id)===req.auth.id);
    assert(item,"Notification not found",404);
    item.readAt ||= now();
    await writeData(data);
    return {id:item.id,readAt:item.readAt};
  });
  res.json(result);
}));

async function ownerSupportScope(req) {
  assert(req.auth.role==="owner","Forbidden",403);
  await authorizeSalon(req,req.params.salonId,["owner"],req.query.branchId||null);
}

app.get("/api/me/salons/:salonId/support",get(async(req,res)=>{
  await ownerSupportScope(req);
  const salonId=req.params.salonId;
  if(postgresMode){
    const rows=await pgRepositories.pool.query(
      `SELECT c.id,c.details,c.created_at,c.status,
       ARRAY(SELECT n.payload->>'message' FROM notifications n WHERE n.user_id=c.customer_id
         AND n.salon_id=c.salon_id AND n.type='support_case_update'
         AND n.payload->>'complaintId'=c.id::text AND n.payload->>'action' IN ('reply','resolve') ORDER BY n.created_at) AS replies
       FROM complaints c WHERE c.salon_id=$1 AND c.customer_id=$2 AND c.source_json->>'type'='owner_support'
       ORDER BY c.created_at DESC`,[salonId,req.auth.id]);
    return res.json(apiRows(rows.rows));
  }
  const data=await readData();
  res.json(data.complaints.filter(c=>c.type==="owner_support"&&c.salonId===salonId&&c.customerId===req.auth.id)
    .reverse().map(({id,status,details,createdAt})=>({id,status,details,createdAt,
      replies:data.notifications.filter(n=>n.userId===req.auth.id&&n.salonId===salonId&&n.type==="support_case_update"&&
        n.payload?.complaintId===id&&["reply","resolve"].includes(n.payload.action)).map(n=>n.payload.message)})));
}));

app.post("/api/me/salons/:salonId/support",get(async(req,res)=>{
  await ownerSupportScope(req);
  const {subject,details}=req.body||{};
  assert(typeof subject==="string"&&subject.trim().length>=3&&subject.length<=100&&
    typeof details==="string"&&details.trim().length>=5&&details.length<=1800,"Check subject and description",400);
  const item={id:id(),salonId:req.params.salonId,customerId:req.auth.id,type:"owner_support",
    details:subject.trim()+"\n"+details.trim(),status:"open",createdAt:now()};
  if(postgresMode) await pgRepositories.complaints.create(item);
  else await mutate(async()=>{
    const data=await readData();
    data.complaints.push(item);
    await writeData(data);
  });
  res.status(201).json({id:item.id,status:item.status});
}));

app.get("/api/admin/complaints/:id/case", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  if (postgresMode) {
    const complaint = await pgRepositories.pool.query("SELECT * FROM complaints WHERE id=$1", [req.params.id]);
    if (!complaint.rowCount) return res.status(404).json({ error: "Complaint not found" });
    const events = await pgRepositories.pool.query(
      `SELECT event.*, profile.display_name AS actor_name
       FROM support_case_events event
       LEFT JOIN user_profiles profile ON profile.user_id=event.actor_id
       WHERE event.complaint_id=$1 ORDER BY event.created_at ASC`,
      [req.params.id],
    );
    return res.json({ complaint: apiRow(complaint.rows[0]), events: apiRows(events.rows) });
  }
  const data = await readData();
  const complaint = data.complaints.find((item) => item.id === req.params.id);
  assert(complaint, "Complaint not found", 404);
  return res.json({
    complaint,
    events: (data.supportCaseEvents || []).filter((event) => event.complaintId === complaint.id)
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)),
  });
}));

app.post("/api/admin/complaints/:id/actions", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  const action = req.body?.action;
  assert(["assign", "reply", "resolve", "reopen"].includes(action), "Invalid case action", 400);
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  assert(reason.length >= 3 && reason.length <= 2000, "A reason of 3 to 2000 characters is required", 400);
  const notify = req.body?.notify !== false;
  if (postgresMode) {
    const client = await pgRepositories.pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query("SELECT * FROM complaints WHERE id=$1 FOR UPDATE", [req.params.id]);
      if (!found.rowCount) { const error = new Error("Complaint not found"); error.status = 404; throw error; }
      const complaint = found.rows[0];
      const status = action === "resolve" ? "resolved" : action === "reopen" ? "open" : complaint.status;
      const assignedAdminId = action === "assign" ? req.auth.id : complaint.assigned_admin_id;
      await client.query(
        `UPDATE complaints SET status=$2, assigned_admin_id=$3,
          resolution_reason=CASE WHEN $4 THEN $5 ELSE resolution_reason END,
          resolved_at=CASE WHEN $4 THEN now() WHEN $6 THEN NULL ELSE resolved_at END, updated_at=now()
         WHERE id=$1`,
        [complaint.id, status, assignedAdminId, action === "resolve", reason, action === "reopen"],
      );
      const eventType = action === "assign" ? "assigned" : action === "reply" ? "reply" : "status_changed";
      await client.query(
        "INSERT INTO support_case_events(complaint_id,actor_id,event_type,body) VALUES($1,$2,$3,$4)",
        [complaint.id, req.auth.id, eventType, reason],
      );
      if (notify && complaint.customer_id) await client.query(
        "INSERT INTO notifications(id,user_id,salon_id,type,payload) VALUES(gen_random_uuid(),$1,$2,$3,$4)",
        [complaint.customer_id, complaint.salon_id, "support_case_update", { complaintId: complaint.id, action, message: reason }],
      );
      await client.query(
        "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,$3,'complaint',$4,$5)",
        [complaint.salon_id, req.auth.id, `admin_complaint_${action}`, complaint.id, { reason, notify }],
      );
      const updated = await client.query("SELECT * FROM complaints WHERE id=$1", [complaint.id]);
      const events = await client.query("SELECT * FROM support_case_events WHERE complaint_id=$1 ORDER BY created_at", [complaint.id]);
      await client.query("COMMIT");
      return res.json({ complaint: apiRow(updated.rows[0]), events: apiRows(events.rows) });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  const result = await mutate(async () => {
    const data = await readData();
    const complaint = data.complaints.find((item) => item.id === req.params.id);
    assert(complaint, "Complaint not found", 404);
    data.supportCaseEvents ||= [];
    if (action === "assign") complaint.assignedAdminId = req.auth.id;
    if (action === "resolve") { complaint.status = "resolved"; complaint.resolutionReason = reason; complaint.resolvedAt = now(); }
    if (action === "reopen") { complaint.status = "open"; complaint.resolvedAt = null; }
    complaint.updatedAt = now();
    data.supportCaseEvents.push({ id: id(), complaintId: complaint.id, actorId: req.auth.id,
      eventType: action === "assign" ? "assigned" : action === "reply" ? "reply" : "status_changed", body: reason, createdAt: now() });
    if (notify && complaint.customerId) data.notifications.push({ id: id(), userId: complaint.customerId,
      salonId: complaint.salonId || null, type: "support_case_update", payload: { complaintId: complaint.id, action, message: reason }, createdAt: now() });
    audit(data, req.auth.id, `admin_complaint_${action}`, "complaint", complaint.id, { reason, notify });
    await writeData(data);
    return { complaint, events: data.supportCaseEvents.filter((event) => event.complaintId === complaint.id) };
  });
  res.json(result);
}));

app.post("/api/admin/reviews/:id/moderation", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(typeof req.body?.verified === "boolean", "verified must be a boolean", 400);
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  assert(reason.length >= 3 && reason.length <= 2000, "A moderation reason of 3 to 2000 characters is required", 400);
  const notify = req.body?.notify !== false;
  if (postgresMode) {
    const client = await pgRepositories.pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query("SELECT * FROM reviews WHERE id=$1 FOR UPDATE", [req.params.id]);
      if (!found.rowCount) { const error = new Error("Review not found"); error.status = 404; throw error; }
      const review = found.rows[0];
      const updated = await client.query(
        "UPDATE reviews SET verified=$2,moderation_reason=$3,moderated_at=now(),moderated_by_user_id=$4,updated_at=now() WHERE id=$1 RETURNING *",
        [review.id, req.body.verified, reason, req.auth.id],
      );
      if (notify && review.customer_id) await client.query(
        "INSERT INTO notifications(id,user_id,salon_id,type,payload) VALUES(gen_random_uuid(),$1,$2,$3,$4)",
        [review.customer_id, review.salon_id, "review_moderation", { reviewId: review.id, verified: req.body.verified, reason }],
      );
      await client.query(
        "INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'admin_review_moderated','review',$3,$4)",
        [review.salon_id, req.auth.id, review.id, { verified: req.body.verified, reason, notify }],
      );
      await client.query("COMMIT");
      return res.json(apiRow(updated.rows[0]));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  const result = await mutate(async () => {
    const data = await readData();
    const review = data.reviews.find((item) => item.id === req.params.id);
    assert(review, "Review not found", 404);
    review.verified = req.body.verified;
    review.moderationReason = reason;
    review.moderatedAt = now();
    review.moderatedByUserId = req.auth.id;
    review.updatedAt = now();
    if (notify && review.customerId) data.notifications.push({ id: id(), userId: review.customerId,
      salonId: review.salonId || null, type: "review_moderation", payload: { reviewId: review.id, verified: review.verified, reason }, createdAt: now() });
    audit(data, req.auth.id, "admin_review_moderated", "review", review.id, { verified: review.verified, reason, notify });
    await writeData(data);
    return review;
  });
  res.json(result);
}));

app.patch("/api/admin/reviews/:id/verified", get(async (req, res) => {
  assert(req.auth.role === "super_admin", "Forbidden", 403);
  assert(typeof req.body?.verified === "boolean", "verified must be a boolean", 400);
  if (postgresMode) {
    const result = await pgRepositories.pool.query(
      "UPDATE reviews SET verified=$2,updated_at=now() WHERE id=$1 RETURNING *",
      [req.params.id, req.body.verified],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Review not found" });
    await pgRepositories.pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'admin_review_verification_changed','review',$2,$3)",
      [req.auth.id, req.params.id, { verified: req.body.verified }],
    );
    return res.json(apiRow(result.rows[0]));
  }
  const result = await mutate(async () => {
    const data = await readData();
    const review = data.reviews.find((item) => item.id === req.params.id);
    assert(review, "Review not found", 404);
    review.verified = req.body.verified;
    review.updatedAt = now();
    audit(data, req.auth.id, "admin_review_verification_changed", "review", review.id, { verified: review.verified });
    await writeData(data);
    return review;
  });
  res.json(result);
}));

// Express defaults can log request bodies and database error details.
app.use((error, req, res, _next) => {
  const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
  if (status >= 500) logServerError(req, res, error);
  if (!res.headersSent) res.status(status).json({ error: status === 500 ? "Internal server error" : "Invalid request" });
});

export async function closePersistence() {
  clearInterval(lifecycleTimer);
  if (pendingLifecycle) await pendingLifecycle;
  if (paymentExpiryTimer) clearInterval(paymentExpiryTimer);
  if (postgresMode) await Promise.all([pgRepositories.close(),pgScheduling.close()]);
}

export { app };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = process.env.PORT || (developmentEnvironment && process.env.TRIMTIME_DEV_PORT) || 3001;
  const bindAddress = runtimeConfig.isolated || (developmentEnvironment && devAuth) ? "127.0.0.1" : undefined;
  app.listen(port, bindAddress, () => console.log(`TrimTime API listening on ${port}`));
}
