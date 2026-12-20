import fs from "node:fs/promises";
import crypto from "node:crypto";
import pg from "pg";
import { databasePoolOptions, requireDataImportAuthorization } from "./config.js";

const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
requireDataImportAuthorization();
const source = process.env.JSON_SOURCE || "data/trimtime.json";
const data = JSON.parse(await fs.readFile(source, "utf8"));
const pool = new Pool(databasePoolOptions(databaseUrl));
const client = await pool.connect();
const db = { query: (...args) => client.query(...args) };
const collections = ["users","salons","branches","members","services","categories","barbers","schedules","breaks","leaves","salonWorkingHours","appointments","visits","queueEntries","queueEvents","notifications","payments","subscriptions","reviews","complaints","auditLogs","salonPolicies","savedSalons","ownerApplications"];
const report = {
  source, sourceCounts: {}, imported: {}, skipped: {}, rejected: {}, duplicates: {},
  relationshipErrors: [], reconciliation: {}, errors: []
};
for (const collection of collections) {
  report.imported[collection] = 0; report.skipped[collection] = 0;
  report.rejected[collection] = 0; report.duplicates[collection] = 0;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validUuid = (value) => typeof value === "string" && uuid.test(value);
const safeId = (record) => record?.id;
const first = (...values) => values.find((value) => value !== undefined && value !== null && value !== "");
const validDate = (value) => value && !Number.isNaN(new Date(value).getTime());
function coordinates(record) {
  const rawLatitude = first(record.latitude, record.lat);
  const rawLongitude = first(record.longitude, record.lng, record.lon);
  if (rawLatitude === undefined && rawLongitude === undefined) return { valid: true, latitude: null, longitude: null };
  const latitude = Number(rawLatitude);
  const longitude = Number(rawLongitude);
  const valid = rawLatitude !== undefined && rawLongitude !== undefined
    && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
  return { valid, latitude: valid ? latitude : null, longitude: valid ? longitude : null };
}
const validTime = (value) => typeof value === "string" && /^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value);

for (const collection of collections) {
  const jsonName = collection === "branches" ? "branches"
    : collection === "members" ? "salonMembers"
    : collection === "categories" ? "categories"
    : collection === "schedules" ? "barberSchedules"
    : collection === "breaks" ? "barberBreaks"
    : collection === "leaves" ? "barberLeaves"
    : collection === "queueEntries" ? "queueEntries"
    : collection === "queueEvents" ? "queueEvents"
    : collection === "auditLogs" ? "auditLogs"
    : collection === "salonPolicies" ? "salonPolicies"
    : collection === "ownerApplications" ? "ownerApplications"
    : collection === "salonWorkingHours" ? "salonWorkingHours" : collection;
  let records = data[jsonName];
  if (collection === "branches" && !Array.isArray(records)) records = data.salonBranches;
  if (collection === "members" && !Array.isArray(records)) records = data.salonMembers;
  if (collection === "categories" && !Array.isArray(records)) records = data.serviceCategories;
  if (collection === "schedules" && !Array.isArray(records)) records = data.schedules;
  if (collection === "breaks" && !Array.isArray(records)) records = data.barberBreaks;
  if (collection === "leaves" && !Array.isArray(records)) records = data.barberLeaves;
  const nestedCount=collection==="breaks"
    ? (data.barbers||[]).reduce((sum,barber)=>sum+(barber.breaks||[]).length,0)
    : collection==="leaves"
      ? (data.barbers||[]).reduce((sum,barber)=>sum+(barber.leaves||[]).length+(barber.unavailability||[]).length,0)
      : collection==="members"
        ? (data.salons||[]).filter((salon)=>first(salon.ownerId,salon.ownerUserId)).length
        : 0;
  report.sourceCounts[collection]=(Array.isArray(records)?records.length:0)+nestedCount;
}

try {
  await db.query("BEGIN");

  async function insert(table, columns, values, conflictColumns = "id") {
    const placeholders = values.map((_, index) => `$${index + 1}`).join(",");
    const sql = `INSERT INTO ${table} (${columns.join(",")}) VALUES (${placeholders}) ON CONFLICT (${conflictColumns}) DO NOTHING`;
    return db.query(sql, values);
  }

  for (const user of data.users || []) {
    if (!validUuid(user.id) || (user.role && !["customer","owner","barber","staff","super_admin"].includes(user.role))) { report.rejected.users++; report.relationshipErrors.push({ collection:"users", id:safeId(user), reason:"invalid id or role" }); continue; }
    const result = await insert("users", ["id","phone","email","role","status","created_at","updated_at"],
      [user.id, user.phone || null, user.email || null, user.role || "customer", user.status || "active", validDate(user.createdAt) ? user.createdAt : new Date(),validDate(user.updatedAt)?user.updatedAt:new Date()]);
    result.rowCount ? report.imported.users++ : report.duplicates.users++;
    if (result.rowCount) {
      await db.query("INSERT INTO user_profiles(user_id,display_name,locale,metadata) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [user.id,user.name || user.displayName || null,user.locale || null,user]);
      if ((user.role || "customer") === "customer") await db.query("INSERT INTO customer_profiles(user_id,phone,preferred_language,preferences) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [user.id,user.phone || null,user.preferredLanguage || null,user.preferences || {}]);
    }
  }

  for (const salon of data.salons || []) {
    if (!validUuid(salon.id) || !salon.name) { report.rejected.salons++; report.relationshipErrors.push({ collection:"salons", id:safeId(salon), reason:"missing/invalid id or name" }); continue; }
    const point = coordinates(salon);
    if (!point.valid) { report.rejected.salons++; report.relationshipErrors.push({ collection:"salons", id:safeId(salon), reason:"invalid coordinate pair" }); continue; }
    const result = await insert("salons", ["id","name","address","timezone","status","latitude","longitude","locality","city","pin_code","created_at","updated_at"],
      [salon.id, salon.name, salon.address || null, salon.timezone || "Asia/Kolkata", salon.status || "active",
        point.latitude, point.longitude, salon.locality || null, salon.city || null, salon.pinCode || salon.pin_code || null,
        validDate(salon.createdAt) ? salon.createdAt : new Date(),validDate(salon.updatedAt)?salon.updatedAt:new Date()]);
    result.rowCount ? report.imported.salons++ : report.duplicates.salons++;
  }

  for (const salon of data.salons || []) {
    const ownerId=first(salon.ownerId,salon.ownerUserId);
    if (validUuid(ownerId)) {
      const owner=await db.query("SELECT 1 FROM users WHERE id=$1",[ownerId]);
      if (owner.rowCount) {
        const result=await db.query("INSERT INTO salon_members(salon_id,user_id,role) VALUES($1,$2,'owner') ON CONFLICT(salon_id,user_id) DO NOTHING",[salon.id,ownerId]);
        result.rowCount?report.imported.members++:report.duplicates.members++;
      } else {
        report.relationshipErrors.push({collection:"members",id:salon.id,reason:"salon owner user not found"});
      }
    }
  }
  for (const member of data.salonMembers || []) {
    if (!validUuid(member.salonId)||!validUuid(member.userId)||!["owner","barber","staff"].includes(member.role)) { report.rejected.members++; continue; }
    const result=await db.query("INSERT INTO salon_members(salon_id,user_id,role,branch_id) SELECT $1,$2,$3,$4 WHERE EXISTS(SELECT 1 FROM salons WHERE id=$1) AND EXISTS(SELECT 1 FROM users WHERE id=$2) ON CONFLICT(salon_id,user_id) DO NOTHING",
      [member.salonId,member.userId,member.role,validUuid(member.branchId)?member.branchId:null]);
    result.rowCount?report.imported.members++:report.duplicates.members++;
  }

  for (const category of data.categories || data.serviceCategories || []) {
    if (!category.name) { report.rejected.categories++; continue; }
    const id = validUuid(category.id) ? category.id : crypto.randomUUID();
    const result = await insert("service_categories", ["id","name"], [id, category.name]);
    result.rowCount ? report.imported.categories++ : report.duplicates.categories++;
  }

  for (const branch of data.branches || data.salonBranches || []) {
    if (!validUuid(branch.id) || !validUuid(branch.salonId) || !branch.name) { report.rejected.branches++; report.relationshipErrors.push({ collection:"branches", id:safeId(branch), reason:"missing/invalid id, salonId or name" }); continue; }
    const point = coordinates(branch);
    if (!point.valid) { report.rejected.branches++; report.relationshipErrors.push({ collection:"branches", id:safeId(branch), reason:"invalid coordinate pair" }); continue; }
    const salon = await db.query("SELECT 1 FROM salons WHERE id=$1", [branch.salonId]);
    if (!salon.rowCount) { report.rejected.branches++; report.relationshipErrors.push({ collection:"branches", id:safeId(branch), reason:"salon relationship not found" }); continue; }
    const result = await insert("salon_branches", ["id","salon_id","name","address","timezone","latitude","longitude","locality","city","pin_code","created_at","updated_at"],
      [branch.id, branch.salonId, branch.name, branch.address || null, branch.timezone || "Asia/Kolkata",
        point.latitude, point.longitude, branch.locality || null, branch.city || null, branch.pinCode || branch.pin_code || null,
        validDate(branch.createdAt) ? branch.createdAt : new Date(),validDate(branch.updatedAt)?branch.updatedAt:new Date()]);
    result.rowCount ? report.imported.branches++ : report.duplicates.branches++;
  }

  for (const hours of data.salonWorkingHours || data.workingHours || []) {
    const weekday = Number(hours.weekday);
    const opensAt = first(hours.opensAt, hours.opens_at, hours.open);
    const closesAt = first(hours.closesAt, hours.closes_at, hours.close);
    const branchId = validUuid(hours.branchId || hours.branch_id) ? hours.branchId || hours.branch_id : null;
    if (!validUuid(hours.salonId || hours.salon_id) || !Number.isInteger(weekday) || weekday < 0 || weekday > 6
      || !validTime(opensAt) || !validTime(closesAt) || opensAt >= closesAt) {
      report.rejected.salonWorkingHours++;
      report.relationshipErrors.push({ collection:"salonWorkingHours", id:safeId(hours), reason:"invalid salon, weekday, or hours" });
      continue;
    }
    const salonId = hours.salonId || hours.salon_id;
    if (!(await db.query("SELECT 1 FROM salons WHERE id=$1",[salonId])).rowCount) {
      report.rejected.salonWorkingHours++;
      report.relationshipErrors.push({ collection:"salonWorkingHours", id:safeId(hours), reason:"salon relationship not found" });
      continue;
    }
    if (branchId && !(await db.query("SELECT 1 FROM salon_branches WHERE id=$1 AND salon_id=$2",[branchId,salonId])).rowCount) {
      report.rejected.salonWorkingHours++;
      report.relationshipErrors.push({ collection:"salonWorkingHours", id:safeId(hours), reason:"branch relationship not found" });
      continue;
    }
    const result = await db.query(
      `INSERT INTO salon_working_hours(salon_id,branch_id,weekday,opens_at,closes_at,source_json)
       VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [salonId,branchId,weekday,opensAt,closesAt,hours],
    );
    result.rowCount ? report.imported.salonWorkingHours++ : report.duplicates.salonWorkingHours++;
  }

  for (const service of data.services || []) {
    if (!validUuid(service.id) || !validUuid(service.salonId) || !service.name) { report.rejected.services++; report.relationshipErrors.push({ collection:"services", id:safeId(service), reason:"missing/invalid id, salonId or name" }); continue; }
    const salon = await db.query("SELECT 1 FROM salons WHERE id=$1", [service.salonId]);
    if (!salon.rowCount) { report.rejected.services++; report.relationshipErrors.push({ collection:"services", id:safeId(service), reason:"salon relationship not found" }); continue; }
    const duration = Number(first(service.duration, service.durationMinutes, 30));
    const price = Number(first(service.price, service.priceInr, 0));
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(price) || price < 0) { report.rejected.services++; report.relationshipErrors.push({ collection:"services", id:safeId(service), reason:"invalid duration or price" }); continue; }
    const branchId=validUuid(service.branchId)?service.branchId:null;
    if (branchId && !(await db.query("SELECT 1 FROM salon_branches WHERE id=$1 AND salon_id=$2",[branchId,service.salonId])).rowCount) {
      report.rejected.services++; report.relationshipErrors.push({collection:"services",id:service.id,reason:"branch relationship not found"}); continue;
    }
    const categoryId=validUuid(service.categoryId)?service.categoryId:null;
    if (categoryId && !(await db.query("SELECT 1 FROM service_categories WHERE id=$1",[categoryId])).rowCount) {
      report.rejected.services++; report.relationshipErrors.push({collection:"services",id:service.id,reason:"category relationship not found"}); continue;
    }
    const result = await insert("services", ["id","salon_id","branch_id","category_id","name","duration_minutes","price_inr","active","created_at","updated_at"],
      [service.id, service.salonId, branchId, categoryId, service.name, duration, price, service.active !== false, validDate(service.createdAt) ? service.createdAt : new Date(),validDate(service.updatedAt)?service.updatedAt:new Date()]);
    result.rowCount ? report.imported.services++ : report.duplicates.services++;
  }

  for (const barber of data.barbers || []) {
    if (!validUuid(barber.id) || !validUuid(barber.salonId) || !barber.name) { report.rejected.barbers++; report.relationshipErrors.push({ collection:"barbers", id:safeId(barber), reason:"missing/invalid id, salonId or name" }); continue; }
    const salon = await db.query("SELECT 1 FROM salons WHERE id=$1", [barber.salonId]);
    if (!salon.rowCount) { report.rejected.barbers++; report.relationshipErrors.push({ collection:"barbers", id:safeId(barber), reason:"salon relationship not found" }); continue; }
    const userId=validUuid(barber.userId)?barber.userId:null;
    if (userId && !(await db.query("SELECT 1 FROM users WHERE id=$1",[userId])).rowCount) { report.rejected.barbers++; report.relationshipErrors.push({collection:"barbers",id:barber.id,reason:"user relationship not found"}); continue; }
    const branchId=validUuid(barber.branchId)?barber.branchId:null;
    if (branchId && !(await db.query("SELECT 1 FROM salon_branches WHERE id=$1 AND salon_id=$2",[branchId,barber.salonId])).rowCount) {
      report.rejected.barbers++; report.relationshipErrors.push({collection:"barbers",id:barber.id,reason:"branch relationship not found"}); continue;
    }
    const result = await insert("barbers", ["id","salon_id","branch_id","user_id","name","active","created_at","updated_at"],
      [barber.id, barber.salonId, branchId, userId, barber.name, barber.active !== false, validDate(barber.createdAt) ? barber.createdAt : new Date(),validDate(barber.updatedAt)?barber.updatedAt:new Date()]);
    result.rowCount ? report.imported.barbers++ : report.duplicates.barbers++;
    for (const serviceId of barber.serviceIds || barber.skills || []) {
      if (!validUuid(serviceId)) { report.relationshipErrors.push({ collection:"barber_services", id:barber.id, reason:`invalid service id ${serviceId}` }); continue; }
      if (!(await db.query("SELECT 1 FROM services WHERE id=$1 AND salon_id=$2",[serviceId,barber.salonId])).rowCount) {
        report.relationshipErrors.push({ collection:"barber_services",id:barber.id,reason:`service ${serviceId} not found in barber salon`}); continue;
      }
      await db.query("INSERT INTO barber_services(barber_id,service_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [barber.id, serviceId]);
    }
  }

  const schedules=data.schedules || data.barberSchedules || [];
  for (const schedule of schedules) {
    if (!validUuid(schedule.barberId) || schedule.weekday === undefined || !schedule.start && !schedule.startsAt || !schedule.end && !schedule.endsAt) { report.rejected.schedules++; continue; }
    if (!(await db.query("SELECT 1 FROM barbers WHERE id=$1",[schedule.barberId])).rowCount) { report.rejected.schedules++; report.relationshipErrors.push({collection:"schedules",id:schedule.id||schedule.barberId,reason:"barber relationship not found"}); continue; }
    const start = schedule.start || schedule.startsAt;
    const end = schedule.end || schedule.endsAt;
    const sourceKey=`${schedule.barberId}:${Number(schedule.weekday)}:${start}:${end}`;
    const result=await db.query(
      "INSERT INTO barber_schedules(id,barber_id,weekday,starts_at,ends_at,source_key,updated_at) VALUES(COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7) ON CONFLICT(source_key) WHERE source_key IS NOT NULL DO NOTHING",
      [validUuid(schedule.id)?schedule.id:null,schedule.barberId,Number(schedule.weekday),start,end,sourceKey,validDate(schedule.updatedAt)?schedule.updatedAt:new Date()]);
    result.rowCount?report.imported.schedules++:report.duplicates.schedules++;
  }

  const breakRecords=[...(data.barberBreaks||[]),...(data.barbers||[]).flatMap((barber)=>(barber.breaks||[]).map((item)=>({...item,barberId:barber.id})))];
  for (const breakPeriod of breakRecords) {
    if (!validUuid(breakPeriod.barberId)||!validDate(breakPeriod.start)||!validDate(breakPeriod.end)) { report.rejected.breaks++; continue; }
    const result=await db.query("INSERT INTO barber_breaks(id,barber_id,starts_at,ends_at,updated_at) VALUES (COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5) ON CONFLICT DO NOTHING",[validUuid(breakPeriod.id)?breakPeriod.id:null,breakPeriod.barberId,breakPeriod.start,breakPeriod.end,validDate(breakPeriod.updatedAt)?breakPeriod.updatedAt:new Date()]);
    result.rowCount?report.imported.breaks++:report.duplicates.breaks++;
  }
  const leaveRecords=[...(data.barberLeaves||[]),...(data.barbers||[]).flatMap((barber)=>[...(barber.leaves||[]),...(barber.unavailability||[])].map((item)=>({...item,barberId:barber.id})))];
  for (const leave of leaveRecords) {
    if (!validUuid(leave.barberId)||!validDate(leave.start)||!validDate(leave.end)) { report.rejected.leaves++; continue; }
    const result=await db.query("INSERT INTO barber_leaves(id,barber_id,starts_at,ends_at,reason,updated_at) VALUES (COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",[validUuid(leave.id)?leave.id:null,leave.barberId,leave.start,leave.end,leave.reason||null,validDate(leave.updatedAt)?leave.updatedAt:new Date()]);
    result.rowCount?report.imported.leaves++:report.duplicates.leaves++;
  }

  for (const appointment of data.appointments || []) {
    if (!validUuid(appointment.id) || !validUuid(appointment.salonId)) { report.rejected.appointments++; continue; }
    const startAt = first(appointment.startAt, appointment.startsAt);
    if (!validDate(startAt)) { report.rejected.appointments++; report.relationshipErrors.push({ collection:"appointments", id:appointment.id, reason:"invalid start" }); continue; }
    if (!(await db.query("SELECT 1 FROM salons WHERE id=$1",[appointment.salonId])).rowCount) { report.rejected.appointments++; report.relationshipErrors.push({collection:"appointments",id:appointment.id,reason:"salon relationship not found"}); continue; }
    if (appointment.customerId && !(await db.query("SELECT 1 FROM users WHERE id=$1",[appointment.customerId])).rowCount) { report.rejected.appointments++; report.relationshipErrors.push({collection:"appointments",id:appointment.id,reason:"customer relationship not found"}); continue; }
    if (appointment.barberId && !(await db.query("SELECT 1 FROM barbers WHERE id=$1 AND salon_id=$2",[appointment.barberId,appointment.salonId])).rowCount) { report.rejected.appointments++; report.relationshipErrors.push({collection:"appointments",id:appointment.id,reason:"barber relationship not found"}); continue; }
    const appointmentServices=appointment.serviceIds || (appointment.serviceId?[appointment.serviceId]:[]);
    let invalidService=false;
    for (const serviceId of appointmentServices) if (!validUuid(serviceId) || !(await db.query("SELECT 1 FROM services WHERE id=$1 AND salon_id=$2",[serviceId,appointment.salonId])).rowCount) invalidService=true;
    if (invalidService) { report.rejected.appointments++; report.relationshipErrors.push({collection:"appointments",id:appointment.id,reason:"service relationship not found"}); continue; }
    const result = await insert("appointments", ["id","salon_id","customer_id","customer_name","barber_id","starts_at","ends_at","status","service_ids","created_at","updated_at","source_json"],
      [appointment.id,appointment.salonId,validUuid(appointment.customerId) ? appointment.customerId : null,appointment.customer || appointment.customerName || null,
       validUuid(appointment.barberId) ? appointment.barberId : null,startAt,validDate(appointment.endAt||appointment.endsAt)?appointment.endAt||appointment.endsAt:null,appointment.status || "requested",appointmentServices,validDate(appointment.createdAt) ? appointment.createdAt : new Date(),validDate(appointment.updatedAt)?appointment.updatedAt:new Date(),appointment]);
    result.rowCount ? report.imported.appointments++ : report.duplicates.appointments++;
  }

  for (const visit of data.visits || []) {
    if (!validUuid(visit.id) || !validUuid(visit.salonId)) { report.rejected.visits++; continue; }
    if (!(await db.query("SELECT 1 FROM salons WHERE id=$1",[visit.salonId])).rowCount) { report.rejected.visits++; report.relationshipErrors.push({collection:"visits",id:visit.id,reason:"salon relationship not found"}); continue; }
    if (visit.customerId && !(await db.query("SELECT 1 FROM users WHERE id=$1",[visit.customerId])).rowCount) { report.rejected.visits++; report.relationshipErrors.push({collection:"visits",id:visit.id,reason:"customer relationship not found"}); continue; }
    if (visit.appointmentId && !(await db.query("SELECT 1 FROM appointments WHERE id=$1 AND salon_id=$2",[visit.appointmentId,visit.salonId])).rowCount) { report.rejected.visits++; report.relationshipErrors.push({collection:"visits",id:visit.id,reason:"appointment relationship not found"}); continue; }
    if (visit.assignedBarberId && !(await db.query("SELECT 1 FROM barbers WHERE id=$1 AND salon_id=$2",[visit.assignedBarberId,visit.salonId])).rowCount) { report.rejected.visits++; report.relationshipErrors.push({collection:"visits",id:visit.id,reason:"assigned barber relationship not found"}); continue; }
    const result = await insert("visits", ["id","salon_id","appointment_id","customer_id","customer_name","channel","status","assigned_barber_id","preferred_barber_id","appointment_at","physical_checked_in","duration_extension_minutes","arrival_classification","started_at","checked_in_at","metadata","created_at","updated_at","source_json"],
      [visit.id,visit.salonId,validUuid(visit.appointmentId) ? visit.appointmentId : null,validUuid(visit.customerId) ? visit.customerId : null,visit.customer || visit.customerName || null,
       visit.channel || "walk_in",visit.status || "waiting",validUuid(visit.assignedBarberId) ? visit.assignedBarberId : null,validUuid(visit.preferredBarberId) ? visit.preferredBarberId : null,
       validDate(visit.appointmentAt) ? visit.appointmentAt : null,Boolean(visit.physicalCheckedIn),Number(visit.durationExtensionMinutes || 0),visit.arrivalClassification || null,
       validDate(visit.startedAt) ? visit.startedAt : null,validDate(visit.checkedInAt) ? visit.checkedInAt : null,{},validDate(visit.createdAt) ? visit.createdAt : new Date(),validDate(visit.updatedAt)?visit.updatedAt:new Date(),visit]);
    result.rowCount ? report.imported.visits++ : report.duplicates.visits++;
    for (const serviceId of visit.serviceIds || (visit.serviceId ? [visit.serviceId] : [])) {
      if (validUuid(serviceId) && (await db.query("SELECT 1 FROM services WHERE id=$1 AND salon_id=$2",[serviceId,visit.salonId])).rowCount)
        await db.query("INSERT INTO visit_services(visit_id,service_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [visit.id,serviceId]);
      else report.relationshipErrors.push({ collection:"visit_services", id:visit.id, reason:`invalid service id ${serviceId}` });
    }
  }

  for (const queueEntry of data.queueEntries || []) {
    if (!validUuid(queueEntry.visitId)||!validUuid(queueEntry.salonId)) { report.rejected.queueEntries++; continue; }
    const visit=await db.query("SELECT 1 FROM visits WHERE id=$1 AND salon_id=$2",[queueEntry.visitId,queueEntry.salonId]);
    if (!visit.rowCount) { report.rejected.queueEntries++; report.relationshipErrors.push({collection:"queueEntries",id:queueEntry.id||queueEntry.visitId,reason:"visit relationship not found"}); continue; }
    const result=await db.query("INSERT INTO queue_entries(id,visit_id,salon_id,position,estimated_wait_minutes,updated_at) VALUES(COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5,COALESCE($6,now())) ON CONFLICT(visit_id) DO NOTHING",
      [validUuid(queueEntry.id)?queueEntry.id:null,queueEntry.visitId,queueEntry.salonId,Number.isInteger(queueEntry.position)?queueEntry.position:null,Number.isFinite(Number(queueEntry.estimatedWaitMinutes))?Number(queueEntry.estimatedWaitMinutes):null,validDate(queueEntry.updatedAt)?queueEntry.updatedAt:null]);
    result.rowCount?report.imported.queueEntries++:report.duplicates.queueEntries++;
  }

  for (const event of data.queueEvents || []) {
    if (!validUuid(event.salonId)||!event.eventType) { report.rejected.queueEvents++; continue; }
    if (event.visitId && !(await db.query("SELECT 1 FROM visits WHERE id=$1 AND salon_id=$2",[event.visitId,event.salonId])).rowCount) {
      report.rejected.queueEvents++; report.relationshipErrors.push({collection:"queueEvents",id:event.id,reason:"visit relationship not found"}); continue;
    }
    const result=await db.query("INSERT INTO queue_events(id,salon_id,visit_id,event_type,actor_id,payload,created_at) VALUES(COALESCE($1::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,COALESCE($7,now())) ON CONFLICT(id) DO NOTHING",
      [validUuid(event.id)?event.id:null,event.salonId,event.visitId||null,event.eventType,validUuid(event.actorId)?event.actorId:null,event.payload||{},validDate(event.createdAt)?event.createdAt:null]);
    result.rowCount?report.imported.queueEvents++:report.duplicates.queueEvents++;
  }

  for (const [collection, table] of [
    ["notifications","notifications"],
    ["payments","payments"],
    ["subscriptions","subscriptions"],
    ["reviews","reviews"],
    ["complaints","complaints"]
  ]) {
    for (const record of data[collection] || []) {
      if (!validUuid(record.id)) { report.rejected[collection]++; continue; }
      if ((collection==="payments" && record.amount===undefined && record.amountInr===undefined) ||
          (collection==="reviews" && record.rating===undefined)) { report.rejected[collection]++; continue; }
      if (["notifications","payments","subscriptions","reviews","complaints"].includes(collection)) {
        const refs=[["salonId","salons"],["customerId","users"],["userId","users"],["planId","subscription_plans"]];
        let invalidReference=false;
        for (const [field,tableName] of refs) {
          if (!record[field]) continue;
          if (!validUuid(record[field]) || !(await db.query(`SELECT 1 FROM ${tableName} WHERE id=$1`,[record[field]])).rowCount) {
            report.relationshipErrors.push({collection,id:record.id,reason:`${field} relationship not found`});
            invalidReference=true;
          }
        }
        if (invalidReference) { report.rejected[collection]++; continue; }
      }
      if (collection==="payments" && (!Number.isFinite(Number(record.amount??record.amountInr)) || Number(record.amount??record.amountInr)<0)) { report.rejected[collection]++; continue; }
      if (collection==="reviews" && (!Number.isInteger(Number(record.rating)) || Number(record.rating)<1 || Number(record.rating)>5)) { report.rejected[collection]++; continue; }
      let linkedVisit = null;
      if (collection === "payments" && record.visitId) {
        if (!validUuid(record.visitId)) {
          report.rejected.payments++;
          report.relationshipErrors.push({ collection, id: record.id, reason: "invalid visitId relationship" });
          continue;
        }
        const foundVisit = await db.query("SELECT salon_id,branch_id,customer_id FROM visits WHERE id=$1", [record.visitId]);
        if (!foundVisit.rowCount || (record.salonId && foundVisit.rows[0].salon_id !== record.salonId)) {
          report.rejected.payments++;
          report.relationshipErrors.push({ collection, id: record.id, reason: "visitId relationship not found in salon" });
          continue;
        }
        linkedVisit = foundVisit.rows[0];
      }
      const paymentBranchId = collection === "payments"
        ? record.branchId || linkedVisit?.branch_id || null
        : null;
      const paymentSalonId = collection === "payments"
        ? record.salonId || linkedVisit?.salon_id || null
        : null;
      if (collection === "payments" && paymentBranchId) {
        if (!validUuid(paymentBranchId)) {
          report.rejected.payments++;
          report.relationshipErrors.push({ collection, id: record.id, reason: "invalid branchId relationship" });
          continue;
        }
        const branch = await db.query("SELECT salon_id FROM salon_branches WHERE id=$1", [paymentBranchId]);
        if (!branch.rowCount || (paymentSalonId && branch.rows[0].salon_id !== paymentSalonId)
          || (linkedVisit?.branch_id && linkedVisit.branch_id !== paymentBranchId)) {
          report.rejected.payments++;
          report.relationshipErrors.push({ collection, id: record.id, reason: "branchId relationship not found in salon" });
          continue;
        }
      }
      try {
        let result;
        if (collection === "notifications") result = await insert(table,["id","user_id","salon_id","type","payload","created_at","updated_at"],[record.id,validUuid(record.userId)?record.userId:null,validUuid(record.salonId)?record.salonId:null,record.type || "general",record,validDate(record.createdAt)?record.createdAt:new Date(),validDate(record.updatedAt)?record.updatedAt:new Date()]);
        if (collection === "payments") result = await insert(table,["id","salon_id","branch_id","visit_id","customer_id","amount_inr","status","provider_ref","payment_method","metadata","created_at","updated_at"],[record.id,paymentSalonId,paymentBranchId,record.visitId||null,validUuid(record.customerId)?record.customerId:linkedVisit?.customer_id||null,Number(record.amount??record.amountInr??0),record.status||"pending",record.providerRef||null,record.paymentMethod||record.method||null,record,validDate(record.createdAt)?record.createdAt:new Date(),validDate(record.updatedAt)?record.updatedAt:new Date()]);
        if (collection === "subscriptions") result = await insert(table,["id","salon_id","plan_id","status","starts_at","ends_at","created_at","updated_at"],[record.id,validUuid(record.salonId)?record.salonId:null,validUuid(record.planId)?record.planId:null,record.status||"pending",validDate(record.startsAt)?record.startsAt:null,validDate(record.endsAt)?record.endsAt:null,validDate(record.createdAt)?record.createdAt:new Date(),validDate(record.updatedAt)?record.updatedAt:new Date()]);
        if (collection === "reviews") result = await insert(table,["id","salon_id","customer_id","rating","comment","created_at","updated_at","source_json"],[record.id,validUuid(record.salonId)?record.salonId:null,validUuid(record.customerId)?record.customerId:null,Number(record.rating||0),record.comment||null,validDate(record.createdAt)?record.createdAt:new Date(),validDate(record.updatedAt)?record.updatedAt:new Date(),record]);
        if (collection === "complaints") result = await insert(table,["id","salon_id","customer_id","status","details","created_at","updated_at","source_json"],[record.id,validUuid(record.salonId)?record.salonId:null,validUuid(record.customerId)?record.customerId:null,record.status||"open",record.details||record.description||null,validDate(record.createdAt)?record.createdAt:new Date(),validDate(record.updatedAt)?record.updatedAt:new Date(),record]);
        result?.rowCount ? report.imported[collection]++ : report.duplicates[collection]++;
      } catch (error) { report.rejected[collection]++; report.relationshipErrors.push({ collection,id:record.id,reason:error.message }); }
    }
  }

  for (const audit of data.auditLogs || []) {
    if (!validUuid(audit.id)) { report.rejected.auditLogs++; continue; }
    try {
      const result = await insert("audit_logs",["id","salon_id","actor_id","action","resource_type","resource_id","details","created_at","at"],[audit.id,validUuid(audit.salonId)?audit.salonId:null,validUuid(audit.actor)?audit.actor:null,audit.action||"unknown",audit.resourceType||null,audit.resourceId||null,audit,validDate(audit.createdAt||audit.at)?audit.createdAt||audit.at:new Date(),validDate(audit.at)?audit.at:null]);
      result.rowCount ? report.imported.auditLogs++ : report.duplicates.auditLogs++;
    } catch (error) { report.rejected.auditLogs++; report.relationshipErrors.push({ collection:"auditLogs",id:audit.id,reason:error.message }); }
  }

  for (const policy of data.salonPolicies || []) {
    if (!validUuid(policy.salonId)) { report.rejected.salonPolicies++; continue; }
    const result=await db.query("INSERT INTO salon_policies(salon_id,policy) VALUES ($1,$2) ON CONFLICT(salon_id) DO NOTHING", [policy.salonId,policy.policy || {}]);
    result.rowCount?report.imported.salonPolicies++:report.duplicates.salonPolicies++;
  }

  for (const saved of data.savedSalons || []) {
    if (!validUuid(saved.userId) || !validUuid(saved.salonId)) {
      report.rejected.savedSalons++;
      report.relationshipErrors.push({ collection:"savedSalons",id:saved.id||null,reason:"invalid userId or salonId" });
      continue;
    }

    for (const application of data.ownerApplications || []) {
      if (!validUuid(application.id) || !validUuid(application.applicantUserId)) {
        report.rejected.ownerApplications++;
        report.relationshipErrors.push({collection:"ownerApplications",id:application.id||null,reason:"invalid application or applicant id"});
        continue;
      }
      if (!(await db.query("SELECT 1 FROM users WHERE id=$1",[application.applicantUserId])).rowCount) {
        report.rejected.ownerApplications++;
        report.relationshipErrors.push({collection:"ownerApplications",id:application.id,reason:"applicant relationship not found"});
        continue;
      }
      if (application.salonId && (!validUuid(application.salonId)
        || !(await db.query("SELECT 1 FROM salons WHERE id=$1",[application.salonId])).rowCount)) {
        report.rejected.ownerApplications++;
        report.relationshipErrors.push({collection:"ownerApplications",id:application.id,reason:"salon relationship not found"});
        continue;
      }
      const result=await db.query(
        `INSERT INTO owner_applications(
           id,applicant_user_id,salon_name,category,address,locality,city,pin_code,
           business_phone,business_email,contact_name,latitude,longitude,photo_urls,status,
           review_notes,reviewed_by,reviewed_at,salon_id,created_at,updated_at
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         ON CONFLICT(id) DO NOTHING`,
        [application.id,application.applicantUserId,application.salonName||application.name,
          application.category||"Uncategorized",application.address||"",application.locality||null,
          application.city||"",application.pinCode||null,application.businessPhone||null,
          application.businessEmail||null,application.contactName||null,
          Number(application.latitude),Number(application.longitude),
          application.photoUrls||[],application.status||"pending",application.reviewNotes||null,
          validUuid(application.reviewedBy)?application.reviewedBy:null,
          validDate(application.reviewedAt)?application.reviewedAt:null,
          validUuid(application.salonId)?application.salonId:null,
          validDate(application.createdAt)?application.createdAt:new Date(),
          validDate(application.updatedAt)?application.updatedAt:new Date()],
      );
      result.rowCount?report.imported.ownerApplications++:report.duplicates.ownerApplications++;
    }
    const [user,salon] = await Promise.all([
      db.query("SELECT 1 FROM users WHERE id=$1",[saved.userId]),
      db.query("SELECT 1 FROM salons WHERE id=$1",[saved.salonId]),
    ]);
    if (!user.rowCount || !salon.rowCount) {
      report.rejected.savedSalons++;
      report.relationshipErrors.push({ collection:"savedSalons",id:saved.id||null,reason:!user.rowCount?"user not found":"salon not found" });
      continue;
    }
    try {
      const result=await db.query(
        "INSERT INTO saved_salons(user_id,salon_id,created_at) VALUES($1,$2,$3) ON CONFLICT(user_id,salon_id) DO NOTHING",
        [saved.userId,saved.salonId,validDate(saved.createdAt||saved.savedAt)?saved.createdAt||saved.savedAt:new Date()],
      );
      result.rowCount?report.imported.savedSalons++:report.duplicates.savedSalons++;
    } catch (error) {
      report.rejected.savedSalons++;
      report.relationshipErrors.push({ collection:"savedSalons",id:saved.id||null,reason:error.message });
    }
  }

  await db.query("COMMIT");

  const counts = {};
  for (const [key, table] of [["users","users"],["salons","salons"],["branches","salon_branches"],["members","salon_members"],["services","services"],["categories","service_categories"],["barbers","barbers"],["schedules","barber_schedules"],["breaks","barber_breaks"],["leaves","barber_leaves"],["salonWorkingHours","salon_working_hours"],["appointments","appointments"],["visits","visits"],["queueEntries","queue_entries"],["queueEvents","queue_events"],["notifications","notifications"],["payments","payments"],["subscriptions","subscriptions"],["reviews","reviews"],["complaints","complaints"],["auditLogs","audit_logs"],["salonPolicies","salon_policies"],["savedSalons","saved_salons"],["ownerApplications","owner_applications"]]) {
    counts[key] = Number((await db.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
  }
  const dispositions={};
  for (const collection of collections) {
    const accounted=report.imported[collection]+report.skipped[collection]+report.rejected[collection]+report.duplicates[collection];
    dispositions[collection]={source:report.sourceCounts[collection],accounted,matches:accounted===report.sourceCounts[collection]};
  }
  report.reconciliation = {
    targetCounts:counts,
    dispositions,
    passed:Object.values(dispositions).every((item)=>item.matches) && report.relationshipErrors.length===0 && report.errors.length===0,
  };
  const reportName = `import-report-${Date.now()}.json`;
  await fs.writeFile(reportName, JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
} catch (error) {
  await db.query("ROLLBACK");
  report.errors.push(error.message);
  const reportName = `import-report-error-${Date.now()}.json`;
  await fs.writeFile(reportName, JSON.stringify(report,null,2));
  console.error(error);
  process.exitCode=1;
} finally {
  client.release();
  await pool.end();
}
