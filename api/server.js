import express from "express";
import cors from "cors";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createRepositories } from "./repositories/index.js";
import { createPgScheduling } from "./pg-scheduling.js";
import { createAuthService } from "./auth.js";
import { validateRuntimeConfig } from "./config.js";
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

const app = express();
app.use(express.json({ limit: "1mb" }));

const runtimeConfig = validateRuntimeConfig(process.env);
const { postgresMode, developmentEnvironment, devAuth, databaseUrl, authSecret, allowedOrigins } = runtimeConfig;
const secureCookies = !developmentEnvironment;
const pgRepositories = postgresMode ? createRepositories(databaseUrl) : null;
const pgScheduling = postgresMode ? createPgScheduling(databaseUrl) : null;

const dataDir = path.join(process.cwd(), "data");
const dataFile = path.join(dataDir, "trimtime.json");
const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const collections = ["users", "salons", "services", "barbers", "visits", "appointments", "notifications", "payments", "subscriptions", "reviews", "complaints", "auditLogs", "salonPolicies"];
const dataCollections = [...collections, "salonMembers", "authSessions", "otpVerifications", "branches", "serviceCategories", "userProfiles"];
const camelKey = (key) => key.replace(/_([a-z])/g, (_match, letter) => letter.toUpperCase());
function apiRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const mapped=Object.fromEntries(Object.entries(row).map(([key,value])=>[camelKey(key),value]));
  if (mapped.customerName !== undefined) mapped.customer=mapped.customerName;
  if (mapped.durationMinutes !== undefined) mapped.duration=mapped.durationMinutes;
  if (mapped.priceInr !== undefined) mapped.price=mapped.priceInr;
  if (mapped.startsAt !== undefined) mapped.startAt=mapped.startsAt;
  return mapped;
}
const apiRows = (rows) => rows.map(apiRow);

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
  await fs.mkdir(dataDir, { recursive: true });
  const temporary = `${dataFile}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(data, null, 2));
  await fs.rename(temporary, dataFile);
}

const get = (handler) => async (req, res) => {
  try { await handler(req, res); }
  catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: status >= 500 ? "Internal server error" : error.message });
  }
};

async function create(collection, req, res, extra = {}) {
  const data = await readData();
  const item = { id: id(), createdAt: now(), ...req.body, ...extra };
  data[collection].push(item);
  audit(data, req.auth.id, `api_${collection}_created`, collection, item.id, { salonId: item.salonId || null });
  await writeData(data);
  res.status(201).json(item);
}

function publicRecord(collection, item) {
  if (collection === "salons") {
    const { ownerId, ownerUserId, ...safe } = item;
    return safe;
  }
  if (collection === "barbers") {
    const { userId, ...safe } = item;
    return safe;
  }
  return item;
}

const authService = createAuthService({
  pool: pgRepositories?.pool,
  readJson: readData,
  mutateJson: (operation) => mutate(async () => operation(await readData())),
  writeJson: writeData,
  secret: authSecret,
  devAuth,
  production: !developmentEnvironment,
  otpDeliveryUrl: process.env.OTP_DELIVERY_URL,
  otpDeliveryToken: process.env.OTP_DELIVERY_TOKEN,
});

app.use(cors({
  credentials: true,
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

function isPublicRequest(req) {
  const routePath = req.originalUrl.split("?")[0];
  if (req.method === "GET" && routePath === "/api/health") return true;
  if (req.method === "GET" && ["/api/salons", "/api/services", "/api/barbers"].includes(routePath)) return true;
  return req.method === "POST" && [
    "/api/auth/request-otp", "/api/auth/verify-otp", "/api/auth/refresh", "/api/auth/dev-login",
  ].includes(routePath);
}

app.use("/api", async (req, res, next) => {
  if (isPublicRequest(req)) return next();
  const authorization = req.get("authorization") || "";
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(authorization);
  if (!match) return res.status(401).json({ error: "Authentication required" });
  try {
    req.auth = await authService.authenticate(match[1]);
    return next();
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    return res.status(status).json({ error: status >= 500 ? "Internal server error" : error.message });
  }
});

function refreshCookie(value) {
  const secure = secureCookies ? "; Secure" : "";
  return `trimtime_refresh=${value}; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=${30 * 24 * 60 * 60}${secure}`;
}

function clearRefreshCookie() {
  const secure = secureCookies ? "; Secure" : "";
  return `trimtime_refresh=; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=0${secure}`;
}

function requestRefreshToken(req) {
  const cookie = (req.get("cookie") || "").split(";").map((part) => part.trim()).find((part) => part.startsWith("trimtime_refresh="));
  return req.body?.refreshToken || (cookie ? decodeURIComponent(cookie.slice("trimtime_refresh=".length)) : undefined);
}

app.get("/api/health", (_req, res) => res.json({ status: "ok", storage: postgresMode ? "postgres" : "json" }));
app.post("/api/auth/request-otp", get(async (req, res) => {
  const result = await authService.requestOtp(req.body.phone, req.ip);
  res.json(result);
}));
app.post("/api/auth/verify-otp", get(async (req, res) => {
  const result = await authService.verifyOtp(req.body.phone, req.body.code);
  res.setHeader("Set-Cookie", refreshCookie(result.refreshToken));
  res.json({ token: result.token, user: result.user });
}));
app.post("/api/auth/dev-login", get(async (req, res) => {
  const result = await authService.devLogin(req.body);
  res.setHeader("Set-Cookie", refreshCookie(result.refreshToken));
  res.json({ token: result.token, user: result.user });
}));
app.post("/api/auth/refresh", get(async (req, res) => {
  const token = requestRefreshToken(req);
  const result = await authService.refresh(token);
  res.setHeader("Set-Cookie", refreshCookie(result.refreshToken));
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

if (!postgresMode) {
  for (const collection of ["salons", "services", "barbers"]) {
    app.get(`/api/${collection}`, get(async (_req, res) => res.json((await readData())[collection].map((item) => publicRecord(collection, item)))));
  }
  for (const collection of ["visits", "appointments", "notifications", "payments", "subscriptions", "reviews", "complaints", "auditLogs"]) {
    app.get(`/api/${collection}`, get(async (req, res) => res.json(await listJsonResource(req, collection))));
  }
  app.post("/api/salons", get(async (req, res) => {
    assert(["owner", "super_admin"].includes(req.auth.role), "Forbidden", 403);
    const ownerId = req.auth.role === "owner" ? req.auth.id : req.body.ownerId;
    const data = await readData();
    const item = { id: id(), createdAt: now(), ...req.body, ownerId };
    data.salons.push(item);
    if (ownerId && req.auth.role === "owner") {
      data.salonMembers.push({ salonId: item.id, userId: ownerId, role: "owner" });
    }
    audit(data, req.auth.id, "admin_salon_created", "salon", item.id, {});
    await writeData(data);
    res.status(201).json(item);
  }));
  for (const collection of ["services", "barbers"]) {
    app.post(`/api/${collection}`, get(async (req, res) => {
      await authorizeSalon(req, req.body.salonId, ["owner", "staff"], req.body.branchId || null);
      if (collection === "barbers" && req.body.userId) {
        return res.status(400).json({error:"Barber accounts must be provisioned and linked through the trusted onboarding process"});
      }
      await create(collection, req, res);
    }));
  }
  for (const collection of ["notifications", "payments", "subscriptions", "reviews", "complaints"]) {
    app.post(`/api/${collection}`, get(async (req, res) => {
      if (collection === "reviews" || collection === "complaints") {
        assert(req.auth.role === "customer", "Forbidden", 403);
        req.body.customerId = req.auth.id;
      } else if (collection === "payments" && req.auth.role === "customer") {
        return res.status(501).json({error:"Payment creation requires a verified payment provider"});
      } else if (collection === "payments" && req.auth.role === "customer") {
        throw Object.assign(new Error("Payment creation requires a verified payment provider"), { status: 501 });
      } else {
        assert(["owner", "staff", "super_admin"].includes(req.auth.role), "Forbidden", 403);
        if (req.body.salonId) await authorizeSalon(req, req.body.salonId, ["owner", "staff"]);
      }
      await create(collection, req, res);
    }));
  }
} else {
  app.get("/api/salons", get(async (_req,res) => res.json(apiRows((await pgRepositories.salons.list()).rows).map((row)=>publicRecord("salons",row)))));
  app.post("/api/salons", get(async (req,res) => {
    assert(["owner", "super_admin"].includes(req.auth.role), "Forbidden", 403);
    const client = await pgRepositories.pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      result = await client.query(
        `INSERT INTO salons(id,name,address,timezone,status,created_at)
         VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,COALESCE($6,now())) RETURNING *`,
        [req.body.id || "", req.body.name, req.body.address || null, req.body.timezone || "Asia/Kolkata", req.body.status || "pending", req.body.createdAt || null],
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
  app.get("/api/services", get(async (req,res) => res.json(apiRows(req.query.salonId ? (await pgRepositories.services.listBySalon(req.query.salonId)).rows : (await pgRepositories.pool.query("SELECT * FROM services ORDER BY name")).rows))));
  app.post("/api/services", get(async (req,res) => {
    await authorizeSalon(req, req.body.salonId, ["owner", "staff"], req.body.branchId || null);
    const result=await pgRepositories.services.create(req.body);
    if (!result.rowCount) return res.status(409).json({error:"Duplicate service"});
    await pgRepositories.pool.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'admin_service_created','service',$3,'{}')",[req.body.salonId,req.auth.id,result.rows[0].id]);
    res.status(201).json(apiRow(result.rows[0]));
  }));
  app.get("/api/barbers", get(async (req,res) => {
    const result=req.query.salonId
      ? await pgRepositories.pool.query("SELECT id,salon_id,branch_id,name,active,created_at,updated_at FROM barbers WHERE salon_id=$1 ORDER BY name",[req.query.salonId])
      : await pgRepositories.pool.query("SELECT id,salon_id,branch_id,name,active,created_at,updated_at FROM barbers ORDER BY name");
    res.json(apiRows(result.rows));
  }));
  app.post("/api/barbers", get(async (req,res) => {
    await authorizeSalon(req, req.body.salonId, ["owner", "staff"], req.body.branchId || null);
    if (req.body.userId) return res.status(400).json({error:"Barber accounts must be provisioned and linked through the trusted onboarding process"});
    const result=await pgRepositories.barbers.create(req.body);
    if (!result.rowCount) return res.status(409).json({error:"Duplicate barber"});
    await pgRepositories.pool.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'admin_barber_created','barber',$3,'{}')",[req.body.salonId,req.auth.id,result.rows[0].id]);
    res.status(201).json(apiRow(result.rows[0]));
  }));
  app.get("/api/visits", get(async (req,res) => res.json(apiRows(await listPgResource(req, "visits")))));
  app.get("/api/appointments", get(async (req,res) => res.json(apiRows(await listPgResource(req, "appointments")))));
  app.post("/api/appointments", get(async (req,res) => {
    assert(req.auth.role === "customer", "Forbidden", 403);
    res.status(201).json(apiRow(await pgRepositories.appointments.create({ ...req.body, customerId: req.auth.id, actorId: req.auth.id })));
  }));
  app.patch("/api/appointments/:id/status", get(async (req,res) => {
    const found = await pgRepositories.appointments.find(req.params.id);
    if (!found.rowCount) return res.status(404).json({ error: "Appointment not found" });
    const appointment = found.rows[0];
    if (req.auth.role === "customer") {
      assert(appointment.customer_id === req.auth.id && req.body.status === "cancelled", "Forbidden", 403);
    } else {
      await authorizeSalon(req, appointment.salon_id, ["owner", "staff", "barber"], appointment.branch_id || null);
    }
    if (req.body.status === "cancelled") return res.json(apiRow(await pgRepositories.appointments.cancel(req.params.id,req.auth.id)));
    res.json(apiRow(await pgRepositories.appointments.setStatus(req.params.id,req.body.status,req.auth.id)));
  }));
  app.patch("/api/visits/:id/status", get(async (req,res) => {
    const found = await pgRepositories.visits.find(req.params.id);
    if (!found.rowCount) return res.status(404).json({ error: "Visit not found" });
    const visit = found.rows[0];
    if (req.auth.role === "customer") {
      assert(visit.customer_id === req.auth.id && req.body.status === "cancelled", "Forbidden", 403);
    } else {
      await authorizeVisit(req, visit);
    }
    res.json(apiRow(await pgScheduling.setVisitStatus(req.params.id,req.body.status,req.auth.id)));
  }));
  for (const [collection,table] of [["notifications","notifications"],["payments","payments"],["subscriptions","subscriptions"],["reviews","reviews"],["complaints","complaints"]]) {
    app.get(`/api/${collection}`, get(async (req,res) => res.json(apiRows(await listPgResource(req, collection)))));
    app.post(`/api/${collection}`, get(async (req,res) => {
      if (collection === "reviews" || collection === "complaints") {
        assert(req.auth.role === "customer", "Forbidden", 403);
        req.body.customerId = req.auth.id;
      } else if (collection === "payments" && req.auth.role === "customer") {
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

if (!postgresMode) {
  app.post("/api/visits", get(async (req, res) => {
    if (!req.body.customer || !req.body.salonId) return res.status(400).json({ error: "customer and salonId are required" });
    assert(req.auth.role === "customer", "Forbidden", 403);
    await create("visits", req, res, { status: "waiting", customerId: req.auth.id });
  }));
} else {
  app.post("/api/visits", get(async (req,res) => {
    if (!req.body.customer || !req.body.salonId) return res.status(400).json({error:"customer and salonId are required"});
    assert(req.auth.role === "customer", "Forbidden", 403);
    const result=await pgScheduling.createVisit({...req.body,customerId:req.auth.id,actorId:req.auth.id,status:"waiting",physicalCheckedIn:true});
    res.status(201).json(apiRow(result));
  }));
}

app.patch("/api/visits/:id/status", get(async (req, res) => {
  if (postgresMode) return;
  const data = await readData();
  const visit = data.visits.find((item) => item.id === req.params.id);
  if (!visit) return res.status(404).json({ error: "Visit not found" });
  if (req.auth.role === "customer") {
    assert(visit.customerId === req.auth.id && req.body.status === "cancelled", "Forbidden", 403);
  } else {
    await authorizeVisit(req, visit);
  }
  visit.status = req.body.status;
  visit.updatedAt = now();
  await writeData(data);
  res.json(visit);
}));

if (!postgresMode) app.post("/api/appointments", get(async (req, res) => {
  const { customer, salonId, serviceId, startAt } = req.body;
  if (!customer || !salonId || !serviceId || !startAt) return res.status(400).json({ error: "customer, salonId, serviceId and startAt are required" });
  assert(req.auth.role === "customer", "Forbidden", 403);
  await create("appointments", req, res, { status: "requested", customerId: req.auth.id });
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
  appointment.status = req.body.status;
  appointment.updatedAt = now();
  await writeData(data);
  res.json(appointment);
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
      return rows.filter((item) => (item.customerId || item.customer_id) === req.auth.id);
    }
    if (collection === "notifications") return rows.filter((item) => (item.userId || item.user_id) === req.auth.id);
    return [];
  }
  if (req.auth.role === "barber" && collection === "notifications") {
    return rows.filter((item) => (item.userId || item.user_id) === req.auth.id);
  }
  if (req.auth.role === "barber" && !["visits", "appointments"].includes(collection)) return [];
  const memberships = await listAccessibleMemberships(req);
  return rows.filter((item) => {
    const salonId = item.salonId || item.salon_id;
    const membership = memberships.find((entry) => entry.salon_id === salonId);
    if (!membership) return false;
    if (membership.branch_id) return (item.branchId || item.branch_id) === membership.branch_id;
    if (membership.role === "barber" && collection === "visits") return (item.assignedBarberId || item.assigned_barber_id) === (data.barbers || []).find((barber) => barber.userId === req.auth.id && barber.salonId === salonId)?.id;
    if (membership.role === "barber" && collection === "appointments") return (item.barberId || item.barber_id) === (data.barbers || []).find((barber) => barber.userId === req.auth.id && barber.salonId === salonId)?.id;
    return true;
  });
}

async function listPgResource(req, collection) {
  const table = { visits: "visits", appointments: "appointments", notifications: "notifications", payments: "payments", subscriptions: "subscriptions", reviews: "reviews", complaints: "complaints" }[collection];
  if (req.auth.role === "super_admin") {
    const result = await pgRepositories.pool.query(`SELECT * FROM ${table} ORDER BY created_at DESC`);
    return result.rows;
  }
  if (req.auth.role === "customer") {
    if (collection === "notifications") {
      return (await pgRepositories.pool.query("SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC", [req.auth.id])).rows;
    }
    if (["visits", "appointments", "payments", "reviews", "complaints"].includes(collection)) {
      return (await pgRepositories.pool.query(`SELECT * FROM ${table} WHERE customer_id=$1 ORDER BY created_at DESC`, [req.auth.id])).rows;
    }
    return [];
  }
  if (req.auth.role === "barber" && collection === "notifications") {
    return (await pgRepositories.pool.query("SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC", [req.auth.id])).rows;
  }
  if (req.auth.role === "barber" && !["visits", "appointments"].includes(collection)) return [];
  const memberships = await listAccessibleMemberships(req);
  const salonIds = memberships.map((item) => item.salon_id);
  if (!salonIds.length) return [];
  const result = await pgRepositories.pool.query(
    `SELECT * FROM ${table} WHERE salon_id=ANY($1::uuid[]) ORDER BY created_at DESC`,
    [salonIds],
  );
  const rows = result.rows;
  if (req.auth.role === "barber") {
    const barberIds = postgresMode ? (await pgRepositories.pool.query("SELECT id FROM barbers WHERE user_id=$1", [req.auth.id])).rows.map((row) => row.id) : [];
    if (collection === "visits") return rows.filter((row) => barberIds.includes(row.assigned_barber_id));
    if (collection === "appointments") return rows.filter((row) => barberIds.includes(row.barber_id));
  }
  return rows.filter((row) => {
    const membership = memberships.find((item) => item.salon_id === row.salon_id);
    return membership && (!membership.branch_id || membership.branch_id === row.branch_id);
  });
}

if (postgresMode) {
  app.post("/api/engine/visits", get(async (req,res) => {
    if (!req.body.customer || !req.body.salonId) return res.status(400).json({error:"customer and salonId are required"});
    await authorizeSalon(req, req.body.salonId, ["owner", "staff"]);
    const result=await pgScheduling.createVisit({...req.body,actorId:req.auth.id,status:req.body.channel==="appointment"?"requested":req.body.status||"checked_in",physicalCheckedIn:req.body.channel!=="appointment" && req.body.channel!=="on_the_way"});
    res.status(201).json(apiRow(result));
  }));
  app.post("/api/engine/visits/:id/assign", get(async (req,res) => {
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    await authorizeSalon(req,visit.rows[0].salon_id,["owner","staff"]);
    res.json(apiRow(await pgScheduling.assignBarber(req.params.id,req.body.barberId,req.auth.id)));
  }));
  app.post("/api/engine/visits/:id/on-the-way", get(async (req,res) => {
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    await authorizeVisit(req,visit.rows[0],{customerActions:true,barberRoles:["owner","staff"]});
    res.json(apiRow(await pgScheduling.markOnTheWay(req.params.id,req.auth.id)));
  }));
  app.post("/api/engine/visits/:id/check-in", get(async (req,res) => {
    const visit=await pgRepositories.visits.find(req.params.id);
    if (!visit.rowCount) return res.status(404).json({error:"Visit not found"});
    await authorizeVisit(req,visit.rows[0],{barberRoles:["owner","staff","barber"]});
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
    await pgRepositories.salonPolicies.set(req.params.salonId,policy);
    res.json(policy);
  }));
  app.post("/api/engine/barbers/:barberId/unavailability", get(async (req,res) => {
    const barber=await pgRepositories.pool.query("SELECT salon_id FROM barbers WHERE id=$1",[req.params.barberId]);
    if (!barber.rowCount) return res.status(404).json({error:"Barber not found"});
    await authorizeSalon(req,barber.rows[0].salon_id,["owner","staff"]);
    if (!req.body.start || !req.body.end || new Date(req.body.start)>=new Date(req.body.end)) return res.status(400).json({error:"Valid start and end required"});
    const result=await pgRepositories.schedules.addLeave(req.params.barberId,req.body);
    res.status(201).json(apiRow(result.rows[0]));
  }));
  app.get("/api/engine/salons/:salonId/queue", get(async (req,res) => {
    const membership=await authorizeSalon(req,req.params.salonId,["owner","staff","barber"],req.query.branchId || null);
    const result=await pgRepositories.pool.query(
      `WITH queue AS (
         SELECT v.*,q.position,
           COALESCE(SUM(COALESCE(service_totals.minutes,30)) OVER
             (ORDER BY q.position ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS minutes_ahead
         FROM visits v JOIN queue_entries q ON q.visit_id=v.id
         LEFT JOIN LATERAL (
           SELECT SUM(s.duration_minutes)::integer AS minutes
           FROM visit_services vs JOIN services s ON s.id=vs.service_id
           WHERE vs.visit_id=v.id
         ) service_totals ON true
         WHERE v.salon_id=$1 AND ($2::uuid IS NULL OR v.branch_id=$2)
           AND v.status IN ('requested','waiting','checked_in','assigned','on_the_way','serving','paused')
       ), capacity AS (
         SELECT GREATEST(count(*),1) AS active_barbers
         FROM barbers WHERE salon_id=$1 AND active=true AND ($2::uuid IS NULL OR branch_id=$2)
       )
       SELECT queue.*,CEIL(queue.minutes_ahead/capacity.active_barbers::numeric)::integer AS estimated_wait_minutes
       FROM queue CROSS JOIN capacity ORDER BY queue.position`,
      [req.params.salonId,membership.branch_id || null]);
    let rows=result.rows;
    if (membership.role==="barber") {
      const barber=await pgRepositories.pool.query("SELECT id FROM barbers WHERE user_id=$1 AND salon_id=$2",[req.auth.id,req.params.salonId]);
      rows=rows.filter((entry)=>entry.assigned_barber_id===barber.rows[0]?.id);
    }
    res.json(apiRows(rows));
  }));
}

app.post("/api/engine/visits", get(async (req, res) => {
  if (postgresMode) return;
  const body = req.body;
  assert(body.customer && body.salonId, "customer and salonId are required", 400);
  await authorizeSalon(req, body.salonId, ["owner", "staff"]);
  const result = await mutate(async () => {
    const data = await readData();
    const salon = data.salons.find((item) => item.id === body.salonId);
    assert(salon, "Salon not found", 404);
    assert(!activeVisitFor(data, body.salonId, body.customer), "Customer already has an active visit");
    const visit = {
      id: id(),
      salonId: body.salonId,
      customer: body.customer,
      customerId: body.customerId || null,
      channel: body.channel || "walk_in",
      serviceIds: body.serviceIds || (body.serviceId ? [body.serviceId] : []),
      preferredBarberId: body.preferredBarberId || null,
      assignedBarberId: null,
      status: body.channel === "appointment" ? "requested" : "checked_in",
      appointmentAt: body.appointmentAt || null,
      appointmentId: body.appointmentId || null,
      physicalCheckedIn: body.channel !== "appointment" && body.channel !== "on_the_way",
      createdAt: now(),
      updatedAt: now(),
      durationExtensionMinutes: 0,
    };
    for (const serviceId of visit.serviceIds) assert(data.services.some((service) => service.id === serviceId && service.salonId === body.salonId), "Invalid service", 400);
    if (body.preferredBarberId) {
      const barber = data.barbers.find((item) => item.id === body.preferredBarberId && item.salonId === body.salonId);
      assert(barber, "Invalid barber", 400);
      assert(visit.serviceIds.every((serviceId) => hasSkill(barber, serviceId)), "Barber lacks requested skill", 409);
    }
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
    assert(["requested", "checked_in"].includes(visit.status), "Invalid lifecycle transition", 409);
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
    await authorizeVisit(req, visit, { barberRoles: ["owner", "staff", "barber"] });
    assert(!TERMINAL_VISIT_STATUSES.includes(visit.status), "Visit is terminal", 409);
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
    assert(visit.serviceIds.every((serviceId) => hasSkill(barber, serviceId)), "Barber lacks requested skill", 409);
    assert(!barberIsUnavailable(barber, req.body.at || now()), "Barber is unavailable", 409);
    assert(!barberHasConflict(data, barber.id, req.body.at || now(), new Date(new Date(req.body.at || now()).getTime() + visitDuration(data, visit) * 60000).toISOString()), "Barber is already assigned", 409);
    assert(!data.visits.some((item) => item.id !== visit.id && item.assignedBarberId === barber.id && ["assigned", "serving", "paused"].includes(item.status)), "Barber has an active assignment", 409);
    const policy = normalizePolicy((data.salonPolicies || []).find((policy) => policy.salonId === visit.salonId)?.policy);
    const requestedAt = new Date(req.body.at || now()).getTime();
    const protectedAppointment = (data.visits || []).find((item) =>
      item.id !== visit.id && item.salonId === visit.salonId &&
      item.channel === "appointment" && item.appointmentAt &&
      ["requested", "checked_in", "on_the_way", "waiting", "assigned"].includes(item.status) &&
      (item.assignedBarberId ? item.assignedBarberId === barber.id : true) &&
      Math.abs(requestedAt - new Date(item.appointmentAt).getTime()) <= policy.appointmentProtectedMinutes * 60000);
    assert(!protectedAppointment || visit.channel === "appointment", "Time window is protected for a confirmed appointment", 409);
    visit.assignedBarberId = barber.id;
    visit.status = "assigned";
    visit.startedAt = req.body.at || now();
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
    const minutes = Number(req.body.minutes);
    assert(Number.isFinite(minutes) && minutes >= 0, "minutes must be non-negative", 400);
    visit.durationExtensionMinutes = (visit.durationExtensionMinutes || 0) + minutes;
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
    assert(serviceIds.every((serviceId) => data.services.some((service) => service.id === serviceId && service.salonId === visit.salonId)), "Invalid service", 400);
    visit.serviceIds = [...new Set([...(visit.serviceIds || []), ...serviceIds])];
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
    visit.status = req.body.status;
    visit.updatedAt = now();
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
    await authorizeSalon(req, barber.salonId, ["owner", "staff"]);
    const period = { start: req.body.start, end: req.body.end, reason: req.body.reason || "unavailable" };
    assert(period.start && period.end && new Date(period.start) < new Date(period.end), "Valid start and end required", 400);
    barber.unavailability ||= [];
    barber.unavailability.push(period);
    audit(data, actor(req).id, "barber_unavailable", "barber", barber.id, period);
    await writeData(data);
    return barber;
  });
  res.json(result);
}));

app.get("/api/engine/salons/:salonId/queue", get(async (req, res) => {
  const membership = await authorizeSalon(req, req.params.salonId, ["owner", "staff", "barber"]);
  const data = await readData();
  let visits = sortedQueue(data, req.params.salonId);
  if (membership.role === "barber") {
    const barberId = data.barbers.find((item) => item.userId === req.auth.id && item.salonId === req.params.salonId)?.id;
    visits = visits.filter((visit) => visit.assignedBarberId === barberId);
  }
  const queue = visits.map((visit) => ({ ...visit, estimatedWaitMinutes: waitingEstimate(data, visit) }));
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

export async function closePersistence() {
  if (postgresMode) await Promise.all([pgRepositories.close(),pgScheduling.close()]);
}

export { app };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = process.env.PORT || 3001;
  app.listen(port, () => console.log(`TrimTime API listening on ${port}`));
}
