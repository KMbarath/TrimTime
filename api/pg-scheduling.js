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

  return {
    pool,
    createVisit: (record) => withTransaction(`salon:${record.salonId}:queue`, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`customer:${record.salonId}:${record.customerId || record.customer}`]);
      const salon = await client.query("SELECT id FROM salons WHERE id=$1 FOR SHARE", [record.salonId]);
      if (!salon.rowCount) { const error=new Error("Salon not found"); error.status=404; throw error; }
      const duplicate=await client.query(
        `SELECT id FROM visits WHERE salon_id=$1 AND
         (($2::uuid IS NOT NULL AND customer_id=$2) OR ($2::uuid IS NULL AND customer_name=$3))
         AND status NOT IN ('completed','cancelled','no_show') LIMIT 1`,
        [record.salonId,record.customerId || null,record.customer]);
      if (duplicate.rowCount) { const error=new Error("Customer already has an active visit"); error.status=409; throw error; }
      const serviceIds=record.serviceIds || (record.serviceId ? [record.serviceId] : []);
      const services=serviceIds.length
        ? await client.query("SELECT id,branch_id FROM services WHERE id=ANY($1::uuid[]) AND salon_id=$2",[serviceIds,record.salonId])
        : { rows: [] };
      if (services.rowCount!==new Set(serviceIds).size) { const error=new Error("Service not found in salon"); error.status=400; throw error; }
      const branches=[...new Set(services.rows.map((item)=>item.branch_id).filter(Boolean))];
      if (branches.length>1 || (branches.length && services.rows.some((item)=>!item.branch_id))) { const error=new Error("Services span multiple branches"); error.status=400; throw error; }
      let branchId=branches[0]||null;
      const result=await client.query(
        `INSERT INTO visits(id,salon_id,branch_id,appointment_id,customer_id,customer_name,channel,status,preferred_barber_id,appointment_at,physical_checked_in,metadata)
         VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING *`,
        [record.id||"",record.salonId,branchId,record.appointmentId||null,record.customerId||null,record.customer||null,record.channel||"walk_in",
          record.status||"checked_in",record.preferredBarberId||null,record.appointmentAt||null,Boolean(record.physicalCheckedIn),record.metadata||{}]);
      for (const serviceId of serviceIds)
        await client.query("INSERT INTO visit_services(visit_id,service_id) VALUES($1,$2)",[result.rows[0].id,serviceId]);
      const position=await client.query("SELECT COALESCE(max(position),0)+1 AS n FROM queue_entries WHERE salon_id=$1",[record.salonId]);
      await client.query("INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes) VALUES($1,$2,$3,0)",
        [result.rows[0].id,record.salonId,position.rows[0].n]);
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'visit_created','visit',$3,$4)",
        [record.salonId,record.actorId||null,result.rows[0].id,{channel:record.channel||"walk_in"}]);
      return result.rows[0];
    }),
    setVisitStatus: (visitId,status,actorId=null) => withTransaction(`visit:${visitId}:status`, async (client) => {
      const before=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE",[visitId]);
      if (!before.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
      const visit=before.rows[0];
      const result=await client.query("UPDATE visits SET status=$2,physical_checked_in=CASE WHEN $3 THEN true ELSE physical_checked_in END,checked_in_at=CASE WHEN $3 THEN now() ELSE checked_in_at END,updated_at=now() WHERE id=$1 RETURNING *",[visitId,status,status==="checked_in"]);
      if (["completed","cancelled","no_show"].includes(status)) await client.query("DELETE FROM queue_entries WHERE visit_id=$1",[visitId]);
      else if (status==="checked_in") await client.query("INSERT INTO queue_entries(visit_id,salon_id,position) VALUES($1,$2,(SELECT COALESCE(max(position),0)+1 FROM queue_entries WHERE salon_id=$2)) ON CONFLICT(visit_id) DO NOTHING",[visitId,visit.salon_id]);
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,$3,'visit',$4,$5)",
        [visit.salon_id,actorId,`status_${status}`,visitId,{previousStatus:visit.status}]);
      return result.rows[0];
    }),
    markOnTheWay: (visitId,actorId=null) => withTransaction(`visit:${visitId}:status`, async (client) => {
      const result=await client.query(
        `UPDATE visits SET status='on_the_way',physical_checked_in=false,updated_at=now()
         WHERE id=$1 AND status NOT IN ('completed','cancelled','no_show') RETURNING *`,[visitId]);
      if (!result.rowCount) { const error=new Error("Visit not found or terminal"); error.status=404; throw error; }
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'on_the_way','visit',$3,'{}')",[result.rows[0].salon_id,actorId,visitId]);
      return result.rows[0];
    }),
    checkIn: (visitId,actorId=null) => withTransaction(`visit:${visitId}:status`, async (client) => {
      const current=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE",[visitId]);
      if (!current.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
      const result=await client.query("UPDATE visits SET status='checked_in',physical_checked_in=true,checked_in_at=now(),updated_at=now() WHERE id=$1 RETURNING *",[visitId]);
      await client.query("INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes) VALUES($1,$2,(SELECT COALESCE(max(position),0)+1 FROM queue_entries WHERE salon_id=$2),0) ON CONFLICT(visit_id) DO NOTHING",[visitId,current.rows[0].salon_id]);
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'checked_in','visit',$3,'{}')",[current.rows[0].salon_id,actorId,visitId]);
      return result.rows[0];
    }),
    extendVisit: (visitId,minutes,actorId=null) => withTransaction(`visit:${visitId}:services`, async (client) => {
      const result=await client.query("UPDATE visits SET duration_extension_minutes=duration_extension_minutes+$1,updated_at=now() WHERE id=$2 RETURNING *",[minutes,visitId]);
      if (!result.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
      await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'duration_extended','visit',$3,$4)",[result.rows[0].salon_id,actorId,visitId,{minutes}]);
      return result.rows[0];
    }),
    assignBarber: (visitId, barberId, actorId=null) => withTransaction(`barber:${barberId}:assign`, async (client) => {
      const visitResult=await client.query("SELECT * FROM visits WHERE id=$1 FOR UPDATE", [visitId]);
      if (!visitResult.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
      const visit=visitResult.rows[0];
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
      const protectedSlot=await client.query(
        `SELECT id FROM visits WHERE salon_id=$1 AND id<>$2 AND channel='appointment'
         AND status NOT IN ('cancelled','completed','no_show') AND appointment_at IS NOT NULL
         AND abs(extract(epoch FROM (appointment_at - now()))/60) <= 15
         AND (assigned_barber_id=$3 OR assigned_barber_id IS NULL) LIMIT 1`,
        [visit.salon_id,visitId,barberId]);
      if (protectedSlot.rowCount && visit.channel!=="appointment") { const error=new Error("Time window is protected for a confirmed appointment"); error.status=409; throw error; }
      const result = await client.query(
        `UPDATE visits SET assigned_barber_id=$1,status='assigned',started_at=COALESCE(started_at,now()),updated_at=now()
         WHERE id=$2 RETURNING *`,
        [barberId, visitId]);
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
}
