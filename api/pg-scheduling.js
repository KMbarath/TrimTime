import {lockSalon,reconcileSalon,enqueue} from "./appointment-lifecycle.js";
import {pgCapacity,checkPgVisit} from "./capacity.js";
import {validateTransition,validateAssignment,normalizePolicy} from "./scheduling.js";
import pg from "pg";
import { databasePoolOptions } from "./config.js";

export function createPgScheduling(databaseUrl) {
  const pool = new pg.Pool(databasePoolOptions(databaseUrl));

  async function withTransaction(key, work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function lockVisit(db,id,at) {
    const {rows:[v]}=await db.query("SELECT salon_id,appointment_id FROM visits WHERE id=$1",[id]);
    if (!v) throw Object.assign(Error("Visit not found"),{status:404});
    if (v.appointment_id) await reconcileSalon(db,v.salon_id,at);
    else await lockSalon(db,v.salon_id);
  }

  const engine = {
    pool,
    createVisit: (record) => withTransaction(`salon:${record.salonId}:queue`, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`customer:${record.salonId}:${record.customerId || record.customer}`]);
      const salon = await client.query("SELECT id FROM salons WHERE id=$1 FOR SHARE", [record.salonId]);
      if (!salon.rowCount) { const error=new Error("Salon not found"); error.status=404; throw error; }
      const duplicate=await client.query(
        `SELECT id FROM visits WHERE salon_id=$1 AND
         (($2::uuid IS NOT NULL AND customer_id=$2) OR ($2::uuid IS NULL AND customer_name=$3))
         AND (metadata->'lifecycle' ?| ARRAY['reviewedAt','needsReview']) IS NOT TRUE AND status NOT IN ('completed','cancelled','no_show') LIMIT 1`,
        [record.salonId,record.customerId || null,record.customer]);
      if (duplicate.rowCount) { const error=new Error("Customer already has an active visit"); error.status=409; throw error; }
      if (record.metadata && (typeof record.metadata!=="object" || Array.isArray(record.metadata) || Object.hasOwn(record.metadata,"lifecycle"))) throw Object.assign(Error("Reserved metadata"),{status:400});
      const serviceIds=record.serviceIds || (record.serviceId ? [record.serviceId] : []);
      if (!serviceIds.length || new Set(serviceIds).size!==serviceIds.length) { const error=new Error("One or more unique services are required"); error.status=400; throw error; }
      const services=serviceIds.length
        ? await client.query("SELECT id,branch_id FROM services WHERE id=ANY($1::uuid[]) AND salon_id=$2 AND active=true",[serviceIds,record.salonId])
        : { rows: [] };
      if (services.rowCount!==new Set(serviceIds).size) { const error=new Error("Service not found in salon"); error.status=400; throw error; }
      const branches=[...new Set(services.rows.map((item)=>item.branch_id).filter(Boolean))];
      if (branches.length>1 || (branches.length && services.rows.some((item)=>!item.branch_id))) { const error=new Error("Services span multiple branches"); error.status=400; throw error; }
      let branchId=branches[0]||null;
      if (record.branchId && branchId && record.branchId!==branchId) { const error=new Error("Service is not available at this branch"); error.status=400; throw error; }
      if (record.branchId && !(await client.query("SELECT 1 FROM salon_branches WHERE id=$1 AND salon_id=$2",[record.branchId,record.salonId])).rowCount) {
        const error=new Error("Branch not found in salon"); error.status=400; throw error;
      }
      branchId=record.branchId||branchId;
      if (record.preferredBarberId) {
        const barber=await client.query("SELECT id,branch_id FROM barbers WHERE id=$1 AND salon_id=$2 AND active=true",[record.preferredBarberId,record.salonId]);
        if (!barber.rowCount) { const error=new Error("Barber not found in salon"); error.status=400; throw error; }
        if (barber.rows[0].branch_id && branchId && barber.rows[0].branch_id!==branchId) { const error=new Error("Barber is assigned to another branch"); error.status=409; throw error; }
        branchId=branchId||barber.rows[0].branch_id||null;
        const skills=await client.query("SELECT service_id FROM barber_services WHERE barber_id=$1",[record.preferredBarberId]);
        if (skills.rowCount && serviceIds.some((serviceId)=>!skills.rows.some((skill)=>skill.service_id===serviceId))) {
          const error=new Error("Barber lacks requested skill"); error.status=409; throw error;
        }
      }
      if(record.appointmentId&&(record.channel!=="appointment"||!(await client.query(
        "SELECT 1 FROM appointments a WHERE id=$1 AND salon_id=$2 AND branch_id IS NOT DISTINCT FROM $3 AND status IN ('requested','confirmed') AND NOT EXISTS(SELECT 1 FROM visits WHERE appointment_id=a.id)",
        [record.appointmentId,record.salonId,branchId])).rowCount))throw Object.assign(Error("Invalid or linked appointment"),{status:409});
      const result=await client.query(
        `INSERT INTO visits(id,salon_id,branch_id,appointment_id,customer_id,customer_name,channel,status,preferred_barber_id,appointment_at,physical_checked_in,metadata)
         VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING *`,
        [record.id||"",record.salonId,branchId,record.appointmentId||null,record.customerId||null,record.customer||null,record.channel||"walk_in",
          record.status||"checked_in",record.preferredBarberId||null,record.appointmentAt||null,Boolean(record.physicalCheckedIn),record.metadata||{}]);
      for (const serviceId of serviceIds)
        await client.query("INSERT INTO visit_services(visit_id,service_id) VALUES($1,$2)",[result.rows[0].id,serviceId]);
      await checkPgVisit(client,result.rows[0]);
      const position=await client.query(
        `SELECT COALESCE(max(queue.position),0)+1 AS n
         FROM queue_entries queue JOIN visits queued ON queued.id=queue.visit_id
         WHERE queue.salon_id=$1 AND queued.branch_id IS NOT DISTINCT FROM $2`,
        [record.salonId,result.rows[0].branch_id],
      );
      await client.query("INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes) VALUES($1,$2,$3,0)",
        [result.rows[0].id,record.salonId,position.rows[0].n]);
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'visit_created','visit',$3,$4)",
        [record.salonId,record.actorId||null,result.rows[0].id,{channel:record.channel||"walk_in"}]);
      return result.rows[0];
    }),
    setVisitStatus: (visitId,status,actorId=null) => status==="checked_in" ? engine.checkIn(visitId,actorId) : withTransaction(`visit:${visitId}:status`, async (client) => {
      await lockVisit(client,visitId);
      const before=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE",[visitId]);
      if (!before.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
      const visit=before.rows[0];
      validateTransition(visit,status);
      if ((visit.metadata.lifecycle?.needsReview || visit.metadata.lifecycle?.reviewedAt) && status!=="cancelled")
        throw Object.assign(Error("This visit needs closing review"),{status:409});
      if (visit.appointment_id && status==="no_show") throw Object.assign(Error("Unclaimed appointments close automatically."),{status:409});
      if (status==="serving" && visit.metadata.lifecycle?.deferredAt && visit.status!=="paused" && visit.status!=="assigned")
        throw Object.assign(Error("Assign an available barber first"),{status:409});
      const result=await client.query("UPDATE visits SET status=$2::varchar,started_at=CASE WHEN $2::varchar='serving' THEN COALESCE(started_at,now()) ELSE started_at END,updated_at=now() WHERE id=$1 RETURNING *",[visitId,status]);
      if(status==="serving")await checkPgVisit(client,result.rows[0]);
      if (["completed","cancelled","no_show"].includes(status)) await client.query("DELETE FROM queue_entries WHERE visit_id=$1",[visitId]);
      if (visit.appointment_id && ["completed","cancelled","no_show"].includes(status)) {
        await client.query("UPDATE appointments SET status=$2,updated_at=now() WHERE id=$1",[visit.appointment_id,status]);
      }
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,$3,'visit',$4,$5)",
        [visit.salon_id,actorId,`status_${status}`,visitId,{previousStatus:visit.status}]);
      return result.rows[0];
    }),
    markOnTheWay: (visitId,actorId=null) => withTransaction(`visit:${visitId}:status`, async (client) => {
      await lockVisit(client,visitId);
      const current=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE",[visitId]);
      if (!current.rowCount) throw Object.assign(new Error("Visit not found"),{status:404});
      validateTransition(current.rows[0],"on_the_way");
      const result=await client.query(
        `UPDATE visits SET status='on_the_way' ,physical_checked_in=false,updated_at=now()
         WHERE id=$1 AND status NOT IN ('completed','cancelled','no_show') RETURNING *`,[visitId]);
      if (!result.rowCount) { const error=new Error("Visit not found or terminal"); error.status=404; throw error; }
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'on_the_way','visit',$3,'{}')",[result.rows[0].salon_id,actorId,visitId]);
      return result.rows[0];
    }),
    checkIn: (visitId,actorId=null,at=null) => withTransaction(`visit:${visitId}:status`, async (client) => {
      const arrivalAt=at?new Date(at):new Date();
      if (Number.isNaN(+arrivalAt)) throw Object.assign(Error("Invalid check-in time"),{status:400});
      await lockVisit(client,visitId,arrivalAt);
      const current=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE",[visitId]);
      if (!current.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
      const visit=current.rows[0];
      if (["completed","cancelled","no_show"].includes(visit.status)) { const error=new Error("Visit is terminal"); error.status=409; throw error; }
      if (!["requested","on_the_way","waiting","checked_in"].includes(visit.status)) { const error=new Error("Visit cannot be checked in from its current status"); error.status=409; throw error; }
      if (visit.physical_checked_in && visit.appointment_id) return visit;
      const policyResult=await client.query("SELECT policy FROM salon_policies WHERE salon_id=$1",[visit.salon_id]);
      const policy=policyResult.rows[0]?.policy||{};
      let arrivalClassification=null;
      if (visit.appointment_at) {
        const minutesFromAppointment=(arrivalAt.getTime()-new Date(visit.appointment_at).getTime())/60000;
        const graceMinutes=Number(policy.graceMinutes??10)+(visit.metadata.lifecycle?.extended?10:0);
        const lateMinutes=Number(policy.lateMinutes??15);
        arrivalClassification=minutesFromAppointment < -graceMinutes ? "early"
          : minutesFromAppointment > lateMinutes ? "late"
          : minutesFromAppointment > graceMinutes ? "late_grace"
          : "on_time";
      }
      const result=await client.query(
        "UPDATE visits SET status='checked_in',physical_checked_in=true,checked_in_at=$3,arrival_classification=$2,updated_at=now() WHERE id=$1 RETURNING *",
        [visitId,arrivalClassification,arrivalAt]);
      await enqueue(client,visit);
      if (visit.metadata.lifecycle?.deferredAt) {
        await client.query(`INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
          VALUES(gen_random_uuid(),$1,$2,'late_arrival_queued','visit',$3,$4)`,[visit.salon_id,actorId,visitId,{at:arrivalAt}]);
      }
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'checked_in','visit',$3,$4)",[visit.salon_id,actorId,visitId,{arrivalClassification}]);
      return result.rows[0];
    }),
    extendVisit: (visitId,minutes,actorId=null) => withTransaction(`visit:${visitId}:services`, async (client) => {
      await lockVisit(client,visitId);
      const result=await client.query("UPDATE visits SET duration_extension_minutes=duration_extension_minutes+$1,updated_at=now() WHERE id=$2 AND status NOT IN ('completed','cancelled','no_show') RETURNING *",[minutes,visitId]);
      if (!result.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
      await checkPgVisit(client,result.rows[0]);
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'duration_extended','visit',$3,$4)",[result.rows[0].salon_id,actorId,visitId,{minutes}]);
      return result.rows[0];
    }),
    assignBarber: (visitId, barberId, actorId=null, requestedAt=null) => withTransaction(`barber:${barberId}:assign`, async (client) => {
      await lockVisit(client,visitId,requestedAt?new Date(requestedAt):undefined);
      const visitResult=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE", [visitId]);
      if (!visitResult.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
      const visit=visitResult.rows[0];
      validateAssignment(visit);
      if (visit.metadata.lifecycle?.needsReview || visit.metadata.lifecycle?.reviewedAt)
        throw Object.assign(Error("The business day has ended"),{status:409});
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`salon:${visit.salon_id}:queue`]);
      const barber=await client.query("SELECT id,salon_id,branch_id FROM barbers WHERE id=$1 AND salon_id=$2 AND active=true FOR UPDATE",[barberId,visit.salon_id]);
      if (!barber.rowCount) { const error=new Error("Barber not found in salon"); error.status=404; throw error; }
      if (barber.rows[0].branch_id && visit.branch_id && barber.rows[0].branch_id!==visit.branch_id) { const error=new Error("Barber is assigned to another branch"); error.status=409; throw error; }
      const serviceIds=await client.query("SELECT service_id FROM visit_services WHERE visit_id=$1",[visitId]);
      if (serviceIds.rowCount) {
        const skills=await client.query("SELECT service_id FROM barber_services WHERE barber_id=$1",[barberId]);
        if (skills.rowCount && serviceIds.rows.some((item)=>!skills.rows.some((skill)=>skill.service_id===item.service_id))) {
          const error=new Error("Barber lacks requested skill"); error.status=409; throw error;
        }
      }
      const assignmentAt=requestedAt||(!visit.metadata.lifecycle?.deferredAt && visit.appointment_at && +visit.appointment_at>Date.now()?visit.appointment_at:new Date().toISOString());
      const duration=await client.query(
        `SELECT COALESCE(SUM(COALESCE((link.booked_service->>'durationMinutes')::int,service.duration_minutes)),30)+$2::integer AS minutes
         FROM visit_services link JOIN services service ON service.id=link.service_id
         WHERE link.visit_id=$1`,
        [visitId,Number(visit.duration_extension_minutes||0)],
      );
      const closing=visit.metadata.lifecycle?.closing;
      if (closing && Date.parse(assignmentAt)+duration.rows[0].minutes*60000>Date.parse(closing))
        throw Object.assign(Error("Service would exceed business hours"),{status:409});
      const room=await pgCapacity(client,visit.salon_id,visit.branch_id||barber.rows[0].branch_id,visit.appointment_id,visitId);
      if(!room(Date.parse(assignmentAt),Date.parse(assignmentAt)+Number(duration.rows[0].minutes)*60000))
        throw Object.assign(Error("No available chairs"),{status:409});
      const available=await client.query(
        `SELECT EXISTS(
           SELECT 1
           FROM barbers barber
           JOIN salons salon ON salon.id=barber.salon_id
           LEFT JOIN salon_branches branch ON branch.id=barber.branch_id
           JOIN barber_schedules schedule ON schedule.barber_id=barber.id
           CROSS JOIN LATERAL (SELECT COALESCE(branch.timezone,salon.timezone) zone_name) tz
           CROSS JOIN LATERAL (VALUES (($2::timestamptz AT TIME ZONE zone_name)::date),(($2::timestamptz AT TIME ZONE zone_name)::date-1)) dates(d)
           WHERE barber.id=$1
             AND schedule.weekday=extract(dow FROM d)
             AND (d+schedule.starts_at) AT TIME ZONE zone_name <= $2::timestamptz
             AND (d+schedule.ends_at+(schedule.ends_at<schedule.starts_at)::int*interval '1 day') AT TIME ZONE zone_name >= $2::timestamptz+$3::integer*interval '1 minute'
             AND (NOT EXISTS(SELECT 1 FROM salon_working_hours WHERE branch_id=$4)
               OR EXISTS(SELECT 1 FROM salon_working_hours h WHERE h.branch_id=$4 AND h.weekday=schedule.weekday
                 AND (d+h.opens_at) AT TIME ZONE zone_name <= $2::timestamptz
                 AND (d+h.closes_at+(h.closes_at<h.opens_at)::int*interval '1 day') AT TIME ZONE zone_name >= $2::timestamptz+$3::integer*interval '1 minute'))
             AND NOT EXISTS(SELECT 1 FROM barber_breaks period WHERE period.barber_id=barber.id AND period.starts_at<$2::timestamptz+$3::integer*interval '1 minute' AND period.ends_at>$2::timestamptz)
             AND NOT EXISTS(SELECT 1 FROM barber_leaves period WHERE period.barber_id=barber.id AND period.starts_at<$2::timestamptz+$3::integer*interval '1 minute' AND period.ends_at>$2::timestamptz)
         ) AS available`,
        [barberId,assignmentAt,Number(duration.rows[0].minutes||30),visit.branch_id],
      );
      if (!available.rows[0].available) {
        const error=new Error("Barber is not scheduled or is unavailable for this time");
        error.status=409;
        throw error;
      }
      const conflicts = await client.query(
        `SELECT id FROM visits
         WHERE assigned_barber_id=$1 AND id<>$2
           AND status IN ('assigned','serving','paused') LIMIT 1`,
        [barberId, visitId]);
      if (conflicts.rowCount) {
        const error = new Error("Barber has an active assignment");
        error.status = 409;
        throw error;
      }
      const policy=await client.query("SELECT policy FROM salon_policies WHERE salon_id=$1",[visit.salon_id]);
      const windowMinutes=normalizePolicy(policy.rows[0]?.policy).appointmentProtectedMinutes;
      const protectedSlot=await client.query(
        `WITH slot AS (SELECT $4::timestamptz AS start_time, $5::int * interval '1 minute' AS duration,
                               $6::int * interval '1 minute' AS guard)
         SELECT 1 FROM reserved_appointments a CROSS JOIN slot
         WHERE a.salon_id=$1 AND a.barber_id=$3 AND a.status NOT IN ('cancelled','completed','no_show')
           AND a.starts_at < start_time + duration + guard
           AND greatest(coalesce(a.ends_at,a.starts_at+interval '30 minutes'),a.starts_at+guard)>start_time
         UNION ALL
         SELECT 1 FROM visits v CROSS JOIN slot
         WHERE v.salon_id=$1 AND v.id<>$2 AND v.channel='appointment' AND v.appointment_id IS NULL
           AND v.status NOT IN ('cancelled','completed','no_show')
           AND (v.branch_id IS NULL OR $7::uuid IS NULL OR v.branch_id=$7)
           AND (v.assigned_barber_id=$3 OR v.assigned_barber_id IS NULL)
           AND v.appointment_at < start_time + duration + guard
           AND v.appointment_at + greatest(guard, interval '1 minute' * (v.duration_extension_minutes +
             coalesce((SELECT sum(COALESCE((vs.booked_service->>'durationMinutes')::int,s.duration_minutes)) FROM visit_services vs JOIN services s ON s.id=vs.service_id WHERE vs.visit_id=v.id),30))) > start_time
         LIMIT 1`,
        [visit.salon_id,visitId,barberId,assignmentAt,duration.rows[0].minutes,windowMinutes,visit.branch_id || barber.rows[0].branch_id]);
      if (protectedSlot.rowCount && (visit.channel!=="appointment" || visit.metadata.lifecycle?.deferredAt)) { const error=new Error("Time window is protected for a confirmed appointment"); error.status=409; throw error; }
      const result = await client.query(
        `UPDATE visits SET assigned_barber_id=$1,branch_id=COALESCE(branch_id,$3),status='assigned',started_at=NULL,updated_at=now()
         WHERE id=$2 RETURNING *`,
        [barberId, visitId,barber.rows[0].branch_id]);
      if (!result.rowCount) {
        const error = new Error("Visit not found");
        error.status = 404;
        throw error;
      }
      await client.query(
        `INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
         SELECT gen_random_uuid(),salon_id,$4,'barber_assigned','visit',$3,jsonb_build_object('barberId',$2::text)
         FROM visits WHERE id=$1`,
        [visitId, barberId, visitId, actorId]);
      return result.rows[0];
    }),
    close: () => pool.end(),
  };
  return engine;
}
