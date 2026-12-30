// Project the server-ranked visits into free intervals. This never reserves a slot.
export function project(rows,staff,blocks,chairs,now=Date.now(),protection=15){
  const periods=blocks.map(b=>({...b,start:+new Date(b.start),end:+new Date(b.end)}));
  for(const r of rows){
    if(!["assigned","serving","paused"].includes(r.status))continue;
    const start=+new Date(r.started_at||now);
    periods.push({barber:r.assigned_barber_id,start:now,end:Math.max(now+60000,start+r.service_minutes*60000),seat:true,appointment:r.metadata?.lifecycle?.deferredAt?null:r.appointment_id});
  }
  for(const r of rows){
    if(["assigned","serving","paused"].includes(r.status)){r.estimated_wait_minutes=0;continue}
    let best=Infinity,chosen;
    const length=r.service_minutes*60000;
    const relevant=periods.filter(b=>!r.appointment_id||b.appointment!==r.appointment_id);
    for(const person of staff){
      if((r.assigned_barber_id||r.preferred_barber_id)&&person.id!==(r.assigned_barber_id||r.preferred_barber_id))continue;
      if(person.skills.length&&!r.service_ids?.every(id=>person.skills.includes(id)))continue;
      let at=Math.max(now,+new Date(person.opens),r.appointment_at&&!r.physical_checked_in?Date.parse(r.appointment_at):0);
      while(at<best&&at+length<=Math.min(+new Date(person.closes),r.metadata?.lifecycle?.closing?Date.parse(r.metadata.lifecycle.closing):Infinity)&&chairs>0){
        const overlap=relevant.filter(b=>b.end>at&&b.start<at+length+(b.appointment&&(!r.appointment_id||r.metadata?.lifecycle?.deferredAt)?protection*60000:0));
        const conflict=overlap.find(b=>b.barber===person.id);
        if(conflict){at=conflict.end;continue}
        const seats=overlap.filter(b=>b.seat&&b.start<at+length);
        const full=[at,...seats.map(b=>b.start).filter(t=>t>at)].sort((a,b)=>a-b).find(t=>seats.filter(b=>b.start<=t&&b.end>t).length>=chairs);
        if(full!==undefined){at=Math.min(...seats.filter(b=>b.start<=full&&b.end>full).map(b=>b.end));continue}
        best=at;chosen=person.id;break;
      }
    }
    r.estimated_wait_minutes=chosen?Math.ceil((best-now)/60000):null;
    if(chosen&&r.appointment_id){
      const reserved=periods.findIndex(b=>b.appointment===r.appointment_id);
      if(reserved>=0)periods.splice(reserved,1);
    }
    if(chosen)periods.push({start:best,end:best+length,barber:chosen,seat:true,appointment:r.metadata?.lifecycle?.deferredAt?null:r.appointment_id});
  }
  return rows;
}
export async function plan(db,salon,branch,rows,at=new Date()){
  const args=[salon,branch];
  const {rows:[config]}=await db.query(`SELECT b.chair_count-cardinality(b.unavailable_chairs) chairs,
    coalesce((p.policy->>'appointmentProtectedMinutes')::int,15) protection FROM salons s
    LEFT JOIN salon_branches b ON b.id=$2 AND b.salon_id=s.id LEFT JOIN salon_policies p ON p.salon_id=s.id WHERE s.id=$1`,args);
  const {rows:staff}=await db.query(`WITH zone AS (
    SELECT coalesce(b.timezone,s.timezone) tz FROM salons s LEFT JOIN salon_branches b ON b.id=$2 AND b.salon_id=s.id WHERE s.id=$1
  ), day AS (SELECT tz,($3::timestamptz AT TIME ZONE tz)::date-offset_days AS d FROM zone CROSS JOIN generate_series(0,1) offset_days),
  hours AS (SELECT * FROM salon_working_hours WHERE salon_id=$1 AND (branch_id=$2 OR
    (branch_id IS NULL AND NOT EXISTS(SELECT 1 FROM salon_working_hours WHERE branch_id=$2))))
    SELECT b.id,ARRAY(SELECT service_id FROM barber_services WHERE barber_id=b.id) skills,
    (d+greatest(h.opens_at,w.starts_at)) AT TIME ZONE tz opens,
    least(d+h.closes_at+(h.closes_at<h.opens_at)::int*interval '1 day',
          d+w.ends_at+(w.ends_at<w.starts_at)::int*interval '1 day') AT TIME ZONE tz closes
    FROM barbers b CROSS JOIN day JOIN barber_schedules w ON w.barber_id=b.id AND w.weekday=extract(dow from d)
    LEFT JOIN hours h ON h.weekday=w.weekday
    WHERE b.salon_id=$1 AND b.active AND (b.branch_id IS NULL OR b.branch_id=$2)
    AND (h.id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM hours))`,[...args,at]);
  const {rows:blocks}=await db.query(`SELECT id appointment,barber_id barber,starts_at AS start,coalesce(ends_at,starts_at+interval '30 minutes') AS end,true seat
    FROM reserved_appointments WHERE salon_id=$1 AND (branch_id=$2 OR branch_id IS NULL) AND status NOT IN ('cancelled','completed','no_show')
    AND coalesce(ends_at,starts_at+interval '30 minutes')>$3::timestamptz AND starts_at<$3::timestamptz+interval '1 day'
    UNION ALL SELECT NULL,t.barber_id,t.starts_at,t.ends_at,false FROM
    (SELECT barber_id,starts_at,ends_at FROM barber_breaks UNION ALL SELECT barber_id,starts_at,ends_at FROM barber_leaves) t
    JOIN barbers b ON b.id=t.barber_id WHERE b.salon_id=$1 AND t.ends_at>$3::timestamptz`,[...args,at]);
  const linked=new Set(rows.map(r=>r.appointment_id).filter(Boolean));
  return project(rows,staff,blocks.filter(b=>!linked.has(b.appointment)||!rows.some(r=>r.appointment_id===b.appointment&&["assigned","serving","paused"].includes(r.status))),config?.chairs??Infinity,+at,config?.protection);
}
