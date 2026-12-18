import pg from "pg";
import { databasePoolOptions } from "../config.js";

export function createRepositories(databaseUrl, options = {}) {
  const pool = new pg.Pool({ ...databasePoolOptions(databaseUrl), ...options });

  async function transaction(work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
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
    transaction,
    users: {
      findById: (id) => pool.query("SELECT * FROM users WHERE id=$1", [id]),
      findByPhone: (phone) => pool.query("SELECT * FROM users WHERE phone=$1", [phone]),
      createCustomer: (phone) => pool.query(
        "INSERT INTO users(id,phone,role,status) VALUES(gen_random_uuid(),$1,'customer','active') ON CONFLICT(phone) DO UPDATE SET phone=EXCLUDED.phone RETURNING *",
        [phone]),
    },
    salons: {
      list: (limit = 100) => pool.query("SELECT * FROM salons ORDER BY created_at DESC LIMIT $1", [limit]),
      find: (id) => pool.query("SELECT * FROM salons WHERE id=$1", [id]),
      create: (record) => pool.query(
        `INSERT INTO salons(id,name,address,timezone,status,created_at)
         VALUES (COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,COALESCE($6,now()))
         ON CONFLICT(id) DO NOTHING RETURNING *`,
        [record.id || "",record.name,record.address || null,record.timezone || "Asia/Kolkata",record.status || "active",record.createdAt || null]),
    },
    branches: {
      listBySalon: (salonId) => pool.query("SELECT * FROM salon_branches WHERE salon_id=$1 ORDER BY name", [salonId]),
    },
    services: {
      listBySalon: (salonId) => pool.query("SELECT * FROM services WHERE salon_id=$1 ORDER BY name", [salonId]),
      create: (record) => pool.query(
        `INSERT INTO services(id,salon_id,branch_id,category_id,name,duration_minutes,price_inr,active)
        SELECT COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,true
        WHERE $3::uuid IS NULL OR EXISTS(SELECT 1 FROM salon_branches WHERE id=$3 AND salon_id=$2)
        ON CONFLICT(id) DO NOTHING RETURNING *`,
        [record.id || "",record.salonId,record.branchId||null,record.categoryId||null,record.name,Number(record.duration || record.durationMinutes || 30),Number(record.price || record.priceInr || 0)]),
    },
    barbers: {
      listBySalon: (salonId) => pool.query("SELECT * FROM barbers WHERE salon_id=$1 ORDER BY name", [salonId]),
      skills: (barberId) => pool.query("SELECT s.* FROM services s JOIN barber_services bs ON bs.service_id=s.id WHERE bs.barber_id=$1", [barberId]),
      create: (record) => pool.query(
        `INSERT INTO barbers(id,salon_id,branch_id,user_id,name,active)
         SELECT COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,true
         WHERE $3::uuid IS NULL OR EXISTS(SELECT 1 FROM salon_branches WHERE id=$3 AND salon_id=$2)
         ON CONFLICT(id) DO NOTHING RETURNING *`,
        [record.id || "",record.salonId,record.branchId||null,record.userId||null,record.name]),
    },
    schedules: {
      listBarber: (barberId) => pool.query("SELECT * FROM barber_schedules WHERE barber_id=$1 ORDER BY weekday,starts_at", [barberId]),
      breaks: (barberId) => pool.query("SELECT * FROM barber_breaks WHERE barber_id=$1", [barberId]),
      leaves: (barberId) => pool.query("SELECT * FROM barber_leaves WHERE barber_id=$1", [barberId]),
      addLeave: (barberId,period) => pool.query("INSERT INTO barber_leaves(barber_id,starts_at,ends_at,reason) VALUES($1,$2,$3,$4) RETURNING *",
        [barberId,period.start,period.end,period.reason||null]),
    },
    salonPolicies: {
      get: (salonId) => pool.query("SELECT policy FROM salon_policies WHERE salon_id=$1",[salonId]),
      set: (salonId,policy) => pool.query("INSERT INTO salon_policies(salon_id,policy) VALUES($1,$2) ON CONFLICT(salon_id) DO UPDATE SET policy=EXCLUDED.policy,updated_at=now() RETURNING policy",
        [salonId,policy]),
    },
    appointments: {
      listBySalon: (salonId) => pool.query("SELECT * FROM appointments WHERE salon_id=$1 ORDER BY starts_at", [salonId]),
      find: (id) => pool.query("SELECT * FROM appointments WHERE id=$1", [id]),
      create: (record) => transaction(async (client) => {
        const salon = await client.query("SELECT id FROM salons WHERE id=$1", [record.salonId]);
        if (!salon.rowCount) { const error = new Error("Salon not found"); error.status=404; throw error; }
        if (record.customerId && !(await client.query("SELECT 1 FROM users WHERE id=$1",[record.customerId])).rowCount) { const error=new Error("Customer not found"); error.status=400; throw error; }
        const start = record.startAt || record.startsAt;
        if (!start || Number.isNaN(new Date(start).getTime())) { const error=new Error("Valid start time is required"); error.status=400; throw error; }
        const serviceIds=record.serviceIds || (record.serviceId ? [record.serviceId] : []);
        if (serviceIds.some((serviceId)=>typeof serviceId!=="string")) { const error=new Error("Invalid service id"); error.status=400; throw error; }
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`salon:${record.salonId}:queue`]);
        let duration=0;
        let branchId=null;
        if (serviceIds.length) {
          const services=await client.query("SELECT id,duration_minutes,branch_id FROM services WHERE salon_id=$1 AND id=ANY($2::uuid[])",[record.salonId,serviceIds]);
          if (services.rowCount!==new Set(serviceIds).size) { const error=new Error("Invalid service for salon"); error.status=400; throw error; }
          duration=services.rows.reduce((sum,item)=>sum+item.duration_minutes,0);
          const branches=[...new Set(services.rows.map((item)=>item.branch_id).filter(Boolean))];
          if (branches.length>1 || (branches.length && services.rows.some((item)=>!item.branch_id))) { const error=new Error("Services span multiple branches"); error.status=400; throw error; }
          branchId=branches[0]||null;
        }
        const endAt=new Date(new Date(start).getTime()+(duration||30)*60000);
        if (record.barberId) {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`barber:${record.barberId}:appointment`]);
          const barber=await client.query("SELECT id,branch_id FROM barbers WHERE id=$1 AND salon_id=$2 AND active=true",[record.barberId,record.salonId]);
          if (!barber.rowCount) { const error=new Error("Barber not found in salon"); error.status=400; throw error; }
          if (barber.rows[0].branch_id && branchId && barber.rows[0].branch_id!==branchId) { const error=new Error("Barber is assigned to another branch"); error.status=400; throw error; }
          branchId=branchId||barber.rows[0].branch_id||null;
          const overlap=await client.query(
            `SELECT id FROM appointments WHERE barber_id=$1 AND status NOT IN ('cancelled','no_show')
             AND starts_at < $3 AND COALESCE(ends_at,starts_at+interval '30 minutes') > $2 LIMIT 1`,
            [record.barberId,start,endAt]);
          if (overlap.rowCount) { const error=new Error("Appointment slot is no longer available"); error.status=409; throw error; }
        }
        const result = await client.query(
          `INSERT INTO appointments(id,salon_id,branch_id,customer_id,customer_name,barber_id,starts_at,ends_at,status,service_ids)
           VALUES (COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT(id) DO NOTHING RETURNING *`,
          [record.id || "",record.salonId,branchId,record.customerId || null,record.customer || record.customerName || null,record.barberId || null,start,endAt,record.status || "requested",serviceIds]);
        if (!result.rowCount) { const error=new Error("Duplicate appointment"); error.status=409; throw error; }
        const appointment=result.rows[0];
        const visit=await client.query(
          `INSERT INTO visits(id,salon_id,branch_id,appointment_id,customer_id,customer_name,channel,status,assigned_barber_id,appointment_at,physical_checked_in)
           VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'appointment','requested',$6,$7,false) RETURNING id`,
          [record.salonId,branchId,appointment.id,record.customerId||null,record.customer||record.customerName||null,record.barberId||null,start]);
        for (const serviceId of serviceIds)
          await client.query("INSERT INTO visit_services(visit_id,service_id) VALUES($1,$2)",[visit.rows[0].id,serviceId]);
        const position=await client.query("SELECT COALESCE(max(position),0)+1 AS n FROM queue_entries WHERE salon_id=$1",[record.salonId]);
        await client.query("INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes) VALUES($1,$2,$3,0)",
          [visit.rows[0].id,record.salonId,position.rows[0].n]);
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'appointment_created','appointment',$3,'{}')",
          [record.salonId,record.actorId||null,appointment.id]);
        return appointment;
      }),
      cancel: (id, actorId = null) => transaction(async (client) => {
        await client.query("SELECT id FROM appointments WHERE id=$1 FOR UPDATE", [id]);
        const result=await client.query("UPDATE appointments SET status='cancelled',updated_at=now() WHERE id=$1 RETURNING *",[id]);
        if (!result.rowCount) { const error=new Error("Appointment not found"); error.status=404; throw error; }
        const visits=await client.query("UPDATE visits SET status='cancelled',updated_at=now() WHERE appointment_id=$1 RETURNING id",[id]);
        for (const visit of visits.rows) await client.query("DELETE FROM queue_entries WHERE visit_id=$1",[visit.id]);
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) SELECT gen_random_uuid(),salon_id,$3,'appointment_cancelled','appointment',$2,'{}' FROM appointments WHERE id=$1",[id,id,actorId]);
        return result.rows[0];
      }),
      setStatus: (id,status,actorId = null) => transaction(async (client) => {
        await client.query("SELECT id FROM appointments WHERE id=$1 FOR UPDATE",[id]);
        const result=await client.query("UPDATE appointments SET status=$2,updated_at=now() WHERE id=$1 RETURNING *",[id,status]);
        if (!result.rowCount) { const error=new Error("Appointment not found"); error.status=404; throw error; }
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'appointment_status_changed','appointment',$3,$4)",
          [result.rows[0].salon_id,actorId,id,{status}]);
        return result.rows[0];
      }),
    },
    visits: {
      listBySalon: (salonId) => pool.query("SELECT * FROM visits WHERE salon_id=$1 ORDER BY created_at", [salonId]),
      find: (id) => pool.query("SELECT * FROM visits WHERE id=$1", [id]),
      create: (record) => transaction(async (client) => {
        if (record.customerId && !(await client.query("SELECT 1 FROM users WHERE id=$1",[record.customerId])).rowCount) { const error=new Error("Customer not found"); error.status=400; throw error; }
        if (record.appointmentId && !(await client.query("SELECT 1 FROM appointments WHERE id=$1 AND salon_id=$2",[record.appointmentId,record.salonId])).rowCount) { const error=new Error("Appointment not found in salon"); error.status=400; throw error; }
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`${record.salonId}:${record.customer}`]);
        const duplicate=await client.query(
          `SELECT id FROM visits WHERE salon_id=$1 AND customer_name=$2 AND status NOT IN ('completed','cancelled','no_show') LIMIT 1`,
          [record.salonId,record.customer || record.customerName]);
        if (duplicate.rowCount) { const error=new Error("Customer already has an active visit"); error.status=409; throw error; }
        const result=await client.query(
          `INSERT INTO visits(id,salon_id,appointment_id,customer_id,customer_name,channel,status,assigned_barber_id,preferred_barber_id,appointment_at,physical_checked_in,duration_extension_minutes,metadata)
           VALUES (COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(id) DO NOTHING RETURNING *`,
          [record.id||"",record.salonId,record.appointmentId||null,record.customerId||null,record.customer||record.customerName||null,record.channel||"walk_in",record.status||"checked_in",record.assignedBarberId||null,record.preferredBarberId||null,record.appointmentAt||null,Boolean(record.physicalCheckedIn),Number(record.durationExtensionMinutes||0),record.metadata||{}]);
        if (!result.rowCount) { const error=new Error("Duplicate visit"); error.status=409; throw error; }
        for (const serviceId of record.serviceIds || (record.serviceId?[record.serviceId]:[]))
          await client.query("INSERT INTO visit_services(visit_id,service_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",[result.rows[0].id,serviceId]);
        const queue=await client.query("SELECT COALESCE(max(position),0)+1 AS position FROM queue_entries WHERE salon_id=$1",[record.salonId]);
        await client.query("INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes) VALUES ($1,$2,$3,0)",
          [result.rows[0].id,record.salonId,queue.rows[0].position]);
        await client.query("INSERT INTO audit_logs(id,salon_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,'visit_created','visit',$2,'{}')",[record.salonId,result.rows[0].id]);
        return result.rows[0];
      }),
      setStatus: (id,status) => transaction(async (client) => {
        await client.query("SELECT id FROM visits WHERE id=$1 FOR UPDATE",[id]);
        const result=await client.query("UPDATE visits SET status=$1,updated_at=now() WHERE id=$2 RETURNING *",[status,id]);
        if (!result.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
        if (["completed","cancelled","no_show"].includes(status)) await client.query("DELETE FROM queue_entries WHERE visit_id=$1",[id]);
        await client.query("INSERT INTO audit_logs(id,salon_id,action,resource_type,resource_id,details) SELECT gen_random_uuid(),salon_id,$1,'visit',$2,'{}' FROM visits WHERE id=$2",[`status_${status}`,id]);
        return result.rows[0];
      }),
      addServices: (id,serviceIds,actorId = null) => transaction(async (client) => {
        await client.query("SELECT id FROM visits WHERE id=$1 FOR UPDATE",[id]);
        const visit=await client.query("SELECT * FROM visits WHERE id=$1",[id]);
        if (!visit.rowCount) { const error=new Error("Visit not found"); error.status=404; throw error; }
        for (const serviceId of serviceIds) {
          const insertion=await client.query("INSERT INTO visit_services(visit_id,service_id) SELECT $1,$2 WHERE EXISTS (SELECT 1 FROM services WHERE id=$2 AND salon_id=$3) ON CONFLICT DO NOTHING",[id,serviceId,visit.rows[0].salon_id]);
          const valid=await client.query("SELECT 1 FROM services WHERE id=$1 AND salon_id=$2",[serviceId,visit.rows[0].salon_id]);
          if (!valid.rowCount) { const error=new Error("Service not found in salon"); error.status=400; throw error; }
          void insertion;
        }
        await client.query("INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details) VALUES(gen_random_uuid(),$1,$2,'services_added','visit',$3,$4)",[visit.rows[0].salon_id,actorId,id,{serviceIds}]);
        return (await client.query("SELECT * FROM visits WHERE id=$1",[id])).rows[0];
      }),
    },
    queue: {
      listBySalon: (salonId) => pool.query("SELECT * FROM queue_entries WHERE salon_id=$1 ORDER BY position NULLS LAST,updated_at", [salonId]),
    },
    notifications: {
      listBySalon: (salonId) => pool.query("SELECT * FROM notifications WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO notifications(id,user_id,salon_id,type,payload) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5) RETURNING *",
        [record.id||"",record.userId||null,record.salonId||null,record.type||"general",record]),
    },
    payments: {
      listBySalon: (salonId) => pool.query("SELECT * FROM payments WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO payments(id,salon_id,customer_id,amount_inr,status,provider_ref,metadata) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6,$7) RETURNING *",
        [record.id||"",record.salonId||null,record.customerId||null,Number(record.amount??record.amountInr??0),record.status||"pending",record.providerRef||null,record]),
    },
    subscriptions: {
      listBySalon: (salonId) => pool.query("SELECT * FROM subscriptions WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO subscriptions(id,salon_id,plan_id,status,starts_at,ends_at) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6) RETURNING *",
        [record.id||"",record.salonId,record.planId||null,record.status||"pending",record.startsAt||null,record.endsAt||null]),
    },
    reviews: {
      listBySalon: (salonId) => pool.query("SELECT * FROM reviews WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO reviews(id,salon_id,customer_id,rating,comment,source_json) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6) RETURNING *",
        [record.id||"",record.salonId,record.customerId||null,Number(record.rating),record.comment||null,record]),
    },
    complaints: {
      listBySalon: (salonId) => pool.query("SELECT * FROM complaints WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
      create: (record) => pool.query("INSERT INTO complaints(id,salon_id,customer_id,status,details,source_json) VALUES(COALESCE(NULLIF($1,'')::uuid,gen_random_uuid()),$2,$3,$4,$5,$6) RETURNING *",
        [record.id||"",record.salonId||null,record.customerId||null,record.status||"open",record.details||record.description||null,record]),
    },
    auditLogs: {
      listBySalon: (salonId) => pool.query("SELECT * FROM audit_logs WHERE salon_id=$1 ORDER BY created_at DESC", [salonId]),
    },
    close: () => pool.end(),
  };
}
