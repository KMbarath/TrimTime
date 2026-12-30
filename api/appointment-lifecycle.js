import { normalizePolicy } from "./scheduling.js";

const conflict = message => Object.assign(new Error(message), { status: 409 });
const minute = 60000;

export async function lockSalon(db, salonId) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["salon:"+salonId+":queue"]);
}

export async function enqueue(db, visit) {
  await db.query(`INSERT INTO queue_entries(visit_id,salon_id,position,estimated_wait_minutes)
    SELECT $1,$2,coalesce(max(q.position),0)+1,0 FROM queue_entries q
    JOIN visits v ON v.id=q.visit_id WHERE q.salon_id=$2 AND v.branch_id IS NOT DISTINCT FROM $3
    ON CONFLICT(visit_id) DO NOTHING`,[visit.id,visit.salon_id,visit.branch_id]);
}

// All writers acquire the salon lock before the appointment and its linked visit.
export async function reconcileSalon(db, salonId, now = new Date(), action = null) {
  await lockSalon(db,salonId);
  const {rows} = await db.query(`SELECT v.*,a.starts_at,p.policy,coalesce(b.timezone,s.timezone) zone_name,
    appointment_close(a.salon_id,a.branch_id,a.starts_at,coalesce(b.timezone,s.timezone)) AS closing
    FROM appointments a JOIN visits v ON v.appointment_id=a.id AND v.salon_id=a.salon_id AND v.branch_id IS NOT DISTINCT FROM a.branch_id
    JOIN salons s ON s.id=a.salon_id LEFT JOIN salon_branches b ON b.id=a.branch_id AND b.salon_id=s.id
    LEFT JOIN salon_policies p ON p.salon_id=s.id
    WHERE a.salon_id=$1 AND ((v.metadata->'lifecycle' ? 'reviewedAt') IS NOT TRUE OR v.id=$3) AND a.status IN ('confirmed','requested')
      AND v.status IN ('requested','on_the_way','waiting','checked_in','assigned')
      AND (a.starts_at<=$2::timestamptz+interval '30 minutes' OR v.id=$3)
    ORDER BY a.id FOR UPDATE OF a,v`,[salonId,now,action?.id??null]);
  if (action && !rows.some(v=>v.id===action.id && v.branch_id===action.branchId)) throw conflict("Booking changed. Refresh and try again.");
  for (const v of rows) {
    const state = {...v.metadata.lifecycle};
    const before = JSON.stringify(state);
    const start = +v.starts_at;
    const arrived = v.physical_checked_in || !!v.checked_in_at;
    const close = +v.closing;
    const grace=normalizePolicy(v.policy || {}).graceMinutes;
    let deadline = start + (Number.isFinite(grace) && grace>=0 ? grace : 10)*minute;
    const event = async (type,message,actor=null) => {
      await db.query(`INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id,details)
        VALUES(gen_random_uuid(),$1,$2,$3,'visit',$4,$5)`,[salonId,actor,type,v.id,{at:now,appointmentId:v.appointment_id}]);
      if (v.customer_id && message) await db.query(`INSERT INTO notifications(id,user_id,salon_id,type,payload)
        VALUES(gen_random_uuid(),$1,$2,$3,$4)`,[v.customer_id,salonId,type,{message,visitId:v.id,appointmentId:v.appointment_id}]);
    };
    if (action?.id===v.id) {
      if (action.kind==="resolve") {
        if (!state.needsReview) throw conflict("No closing exception to resolve.");
        state.reviewedAt=now.toISOString();
        delete state.needsReview;
        await event("closing_reviewed",null,action.actor);
      } else {
        if (arrived || +now>=close) throw conflict("Check-in or closing has already occurred.");
        if (action.kind==="extend") {
          if (state.extended || state.deferredAt || +now>=deadline) throw conflict("Reserved priority cannot be extended.");
          state.extended=true;
          await event("grace_extended","Your salon extended the arrival grace period by up to 10 minutes.",action.actor);
        } else if (!state.runningLate) {
          state.runningLate=true;
          await event("running_late",null,action.actor);
        }
      }
    }
    deadline=Math.min(close,deadline+(state.extended?10*minute:0));
    state.timezone=v.zone_name;
    state.deadline=new Date(deadline).toISOString();
    state.closing=v.closing.toISOString();
    if (+now>=close && start<=+now) {
      if (!arrived) {
        await db.query("UPDATE appointments SET status='no_show',updated_at=$2 WHERE id=$1",[v.appointment_id,now]);
        await db.query("UPDATE visits SET status='no_show',updated_at=$2 WHERE id=$1",[v.id,now]);
        await db.query("DELETE FROM queue_entries WHERE visit_id=$1",[v.id]);
        await event("appointment_no_show",null);
        continue;
      }
      if (state.needsReview && action?.id!==v.id) continue;
      if (!state.reviewedAt && !state.needsReview) {
        state.needsReview=true;
        await event("closing_review",null);
      }
      if (v.status==="assigned") await db.query("UPDATE visits SET status='checked_in',assigned_barber_id=NULL WHERE id=$1",[v.id]);
      await db.query("DELETE FROM queue_entries WHERE visit_id=$1",[v.id]);
    } else if (!arrived) {
      if (+now>=deadline && !state.deferredAt) {
        state.deferredAt=now.toISOString();
        delete state.grace;
        await db.query("DELETE FROM queue_entries WHERE visit_id=$1",[v.id]);
        await db.query("UPDATE visits SET assigned_barber_id=NULL,called_at=NULL,status=CASE WHEN status='assigned' THEN 'requested' ELSE status END WHERE id=$1",[v.id]);
        await event("appointment_deferred","Your reserved time has passed. Check in before closing to join the end of the queue.");
      } else if (+now>=start && !state.deferredAt) {
        state.grace=true;
      } else if (+now<start && start-Number(now)<=30*minute) {
        const soon=start-Number(now)<=10*minute;
        const key=soon?"arrivalPrompt":"reminded";
        if (!state[key]) {
          state[key]=true;
          await event(soon?"arrival_prompt":"appointment_reminder",soon?"Your appointment starts soon. Confirm your arrival in Bookings.":"Your appointment is within 30 minutes.");
        }
      }
    }
    // Persist the next boundary so normal reads need not lock all open salons.
    state.nextAt=arrived || state.deferredAt ? close
      : +now<start-30*minute ? start-30*minute
      : +now<start-10*minute ? start-10*minute
      : +now<start ? start : deadline;
    if (before!==JSON.stringify(state)) await db.query(
      "UPDATE visits SET updated_at=now(),metadata=jsonb_set(metadata,'{lifecycle}',$2::jsonb) WHERE id=$1",[v.id,state]);
  }
}

export async function reconcile(pool, now=new Date()) {
  const {rows}=await pool.query(`SELECT DISTINCT a.salon_id FROM appointments a JOIN visits v ON v.appointment_id=a.id
    WHERE a.status IN ('requested','confirmed') AND v.status IN ('requested','on_the_way','checked_in','waiting','assigned')
      AND a.starts_at<=$1::timestamptz+interval '30 minutes'
      AND coalesce((v.metadata->'lifecycle'->>'nextAt')::bigint,0)<=extract(epoch FROM $1::timestamptz)*1000
      AND NOT (coalesce(v.metadata->'lifecycle','{}') ?| ARRAY['reviewedAt','needsReview'])`,[now]);
  for (const row of rows) {
    const db=await pool.connect();
    try {
      await db.query("BEGIN");
      await reconcileSalon(db,row.salon_id,now);
      await db.query("COMMIT");
    } catch(error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {db.release()}
  }
}
