// Half-open intervals. A checked-in booking and its visit occupy one seat together.
export function capacity(branch,rows,exclude,skipVisit,now=Date.now()){
  if(branch?.chairCount==null)return ()=>true;
  const seats=branch.chairCount-(branch.unavailableChairs?.length||0);
  const events=[];
  for(const r of rows){
    if((exclude&&r.key===exclude)||(skipVisit&&r.visit===skipVisit))continue;
    const start=+new Date(r.start||now);
    let end=r.end?+new Date(r.end):start+Number(r.minutes||30)*60000;
    if(r.visit&&end<=now)end=now+60000;
    if(end>start)events.push([start,r.key,1],[end,r.key,-1]);
  }
  events.sort((a,b)=>a[0]-b[0]||a[2]-b[2]);
  const active=new Map(),levels=[];
  for(const [time,key,delta] of events){
    const n=(active.get(key)||0)+delta;
    if(n)active.set(key,n);else active.delete(key);
    if(levels.at(-1)?.time===time)levels.pop();
    levels.push({time,n:active.size});
  }
  return (start,end,additional=1)=>{
    let used=0;
    for(const level of levels){
      if(level.time>=end)break;
      if(level.time>start&&used+additional>seats)return false;
      used=level.n;
    }
    return used+additional<=seats;
  };
}
export function jsonCapacity(data,salon,branch,exclude,skipVisit,override){
  const branches=(data.branches||[]).filter(b=>b.salonId===salon);
  if(!branch&&branches.some(b=>b.chairCount!=null))return ()=>false;
  const scope=r=>r.salonId===salon&&(!r.branchId||r.branchId===branch);
  const minutes=r=>((r.serviceSnapshot?.length?r.serviceSnapshot:data.services).filter(s=>(r.serviceIds||[r.serviceId]).includes(s.id)).reduce((n,s)=>n+Number(s.durationMinutes||s.duration||30),0)||30)+Number(r.durationExtensionMinutes||0);
  return capacity(override||branches.find(b=>b.id===branch),[
    ...(data.appointments||[]).filter(a=>scope(a)&&!["cancelled","no_show","completed"].includes(a.status)).map(a=>({key:a.id,start:a.startAt||a.startsAt,end:a.endsAt||a.endAt,minutes:minutes(a)})),
    ...(data.visits||[]).filter(v=>scope(v)&&["assigned","serving","paused"].includes(v.status)).map(v=>({key:v.appointmentId||v.id,visit:v.id,start:v.startedAt,minutes:minutes(v)}))
  ],exclude,skipVisit);
}
export async function pgCapacity(db,salon,branch,exclude,skipVisit,override){
  const config=override||(await db.query('SELECT chair_count AS "chairCount",unavailable_chairs AS "unavailableChairs" FROM salon_branches WHERE salon_id=$1 AND ($2::uuid IS NULL OR id=$2) AND chair_count IS NOT NULL',[salon,branch])).rows[0];
  if(!config)return ()=>true;
  if(!branch)return ()=>false;
  const rows=await db.query(`SELECT id AS key,NULL::uuid AS visit,starts_at AS start,COALESCE(ends_at,starts_at+interval '30 minutes') AS end_time,0 AS minutes
    FROM reserved_appointments WHERE salon_id=$1 AND (branch_id=$2 OR branch_id IS NULL) AND status NOT IN ('completed','cancelled','no_show')
    AND COALESCE(ends_at,starts_at+interval '30 minutes')>now()
    UNION ALL SELECT COALESCE(v.appointment_id,v.id),v.id,v.started_at,NULL,
      COALESCE((SELECT SUM(COALESCE((vs.booked_service->>'durationMinutes')::int,s.duration_minutes)) FROM visit_services vs JOIN services s ON s.id=vs.service_id WHERE vs.visit_id=v.id),30)+COALESCE(v.duration_extension_minutes,0)
    FROM visits v WHERE v.salon_id=$1 AND (v.branch_id=$2 OR v.branch_id IS NULL) AND v.status IN ('assigned','serving','paused')`,[salon,branch]);
  return capacity(config,rows.rows.map(r=>({...r,end:r.end_time})),exclude,skipVisit);
}

// Re-read after changing the visit inside its transaction, before committing.
export async function checkPgVisit(db,visit){
  if(!["assigned","serving","paused"].includes(visit.status))return;
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",["salon:"+visit.salon_id+":queue"]);
  const room=await pgCapacity(db,visit.salon_id,visit.branch_id);
  if(!room(Date.now(),Infinity,0))throw Object.assign(Error("No available chairs"),{status:409});
}
export function checkJsonVisit(data,visit){
  if(!["assigned","serving","paused"].includes(visit.status))return;
  if(!jsonCapacity(data,visit.salonId,visit.branchId)(Date.now(),Infinity,0))
    throw Object.assign(Error("No available chairs"),{status:409});
}
