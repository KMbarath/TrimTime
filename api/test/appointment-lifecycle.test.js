import { plan } from "../queue-plan.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { assertDisposableTestDatabase } from "../config.js";
import { reconcile, reconcileSalon, enqueue } from "../appointment-lifecycle.js";
import { createPgScheduling } from "../pg-scheduling.js";
import { createRepositories } from "../repositories/index.js";

const url=process.env.TRIMTIME_PG_TEST_URL;
test("appointment reminders, deferral, arrival and overnight closing", {skip:!url}, async t=>{
  assertDisposableTestDatabase(url);
  const pool=new pg.Pool({connectionString:url});
  const engine=createPgScheduling(url);
  const repo=createRepositories(url);
  t.after(async()=>Promise.all([pool.end(),engine.close(),repo.close()]));
  const salon=randomUUID(), branch=randomUUID(), second=randomUUID(), barber=randomUUID();
  const ids=[randomUUID(),randomUUID()];
  const at=minutes=>new Date(Date.parse("2033-01-02T18:00:00Z")+minutes*60000); // 23:30 IST
  const tick=n=>reconcile(pool,at(n));
  const query=(sql,args)=>pool.query(sql,args).then(r=>r.rows);
  await query("INSERT INTO salons(id,name,status) VALUES($1,'Overnight','active')",[salon]);
  await query("INSERT INTO salon_branches(id,salon_id,name,timezone,chair_count) VALUES($1,$3,'A','Asia/Kolkata',1),($2,$3,'B','UTC',3)",[branch,second,salon]);
  await query(`INSERT INTO salon_working_hours(id,salon_id,branch_id,weekday,opens_at,closes_at)
    SELECT gen_random_uuid(),$1,$2,d,'18:00','02:00' FROM generate_series(0,6) d`,[salon,branch]);
  await query("INSERT INTO barbers(id,salon_id,branch_id,name) VALUES($1,$2,$3,'Night')",[barber,salon,branch]);
  await query("INSERT INTO barber_schedules(barber_id,weekday,starts_at,ends_at) SELECT $1,d,'18:00','02:00' FROM generate_series(0,6) d",[barber]);
  await query("INSERT INTO services(id,name,salon_id,branch_id,duration_minutes,price_inr) VALUES($1,'Cut',$3,$4,20,200),($2,'Wash',$3,$4,10,100)",[...ids,salon,branch]);
  const [offer]=await query("INSERT INTO offers(salon_id,branch_id,name,category,service_ids,offer_price_inr) VALUES($1,$2,'Combo','Hair',$3,250) RETURNING id",[salon,branch,ids]);
  const book=async (offset=0,b=branch,status="confirmed")=>{
    const customer=randomUUID();
    await query("INSERT INTO users(id,role) VALUES($1,'customer')",[customer]);
    const [a]=await query(`INSERT INTO appointments(id,salon_id,branch_id,customer_id,starts_at,ends_at,status,barber_id,service_ids)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[salon,b,customer,at(offset),at(offset+30),status,b===branch?barber:null,ids]);
    const [v]=await query(`INSERT INTO visits(id,salon_id,branch_id,customer_id,appointment_id,channel,status,appointment_at)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,'appointment','requested',$5) RETURNING *`,[salon,b,customer,a.id,a.starts_at]);
    await enqueue(pool,v);
    return v;
  };
  const read=async v=>(await query(`SELECT v.*,a.status booking,q.position FROM visits v JOIN appointments a ON a.id=v.appointment_id
    LEFT JOIN queue_entries q ON q.visit_id=v.id WHERE v.id=$1`,[v.id]))[0];
  const action=(v,kind,n)=>repo.transaction(db=>reconcileSalon(db,salon,at(n),{id:v.id,branchId:v.branch_id,kind,actor:v.customer_id}));
  const slots=await repo.appointments.availableSlots({salonId:salon,branchId:branch,serviceIds:ids,date:"2033-01-03"});
  assert.ok(slots.slots.some(slot=>slot.startAt===at(60).toISOString()));
  assert.ok(!slots.slots.some(slot=>slot.startAt===at(150).toISOString()));
  const first=await book();
  await Promise.all([tick(-30),tick(-30)]);
  await tick(-10);
  await tick(-10);
  assert.equal((await query("SELECT id FROM notifications WHERE user_id=$1",[first.customer_id])).length,2);
  await engine.markOnTheWay(first.id);
  await action(first,"late",0);
  assert.ok((await read(first)).metadata.lifecycle.grace);
  await tick(9);
  assert.ok((await read(first)).position);
  await tick(10);
  assert.equal((await read(first)).position,null);
  assert.equal((await query("SELECT id FROM reserved_appointments WHERE id=$1",[first.appointment_id])).length,0);
  const next=await book(30);
  const arrivals=await Promise.all([engine.checkIn(first.id,null,at(12)),engine.checkIn(first.id,null,at(13))]);
  assert.deepEqual(arrivals[0].checked_in_at,arrivals[1].checked_in_at);
  const returned=await read(first);
  assert.ok(returned.position>(await read(next)).position);
  assert.equal(returned.token_number,first.token_number);
  const eta=async (n,length=30)=>{
    const row={...returned,service_ids:ids,service_minutes:length};
    await plan(pool,salon,branch,[row],at(n));
    return row.estimated_wait_minutes;
  };
  assert.equal(await eta(12),48); // cannot displace the 00:00 reservation
  await action(next,"extend",31);
  await assert.rejects(action(next,"extend",32),{status:409});
  await tick(41);
  assert.ok((await read(next)).position);
  await tick(50);
  assert.equal((await read(next)).position,null);
  assert.equal(await eta(51),0);
  await query("INSERT INTO barber_breaks(id,barber_id,starts_at,ends_at) VALUES(gen_random_uuid(),$1,$2,$3)",[barber,at(51),at(65)]);
  assert.equal(await eta(51),14);
  assert.equal(await eta(140),null);
  await query("INSERT INTO barber_services(barber_id,service_id) VALUES($1,$2)",[barber,ids[0]]);
  assert.equal(await eta(66),null);
  await query("INSERT INTO barber_services(barber_id,service_id) VALUES($1,$2)",[barber,ids[1]]);
  const late=await book(60);
  const future=await book(1440);
  const pending=await book(0,second,"payment_pending");
  const other=await book(0,second);
  await query("UPDATE appointments SET offer_id=$2,offer_snapshot=$3,offer_price_inr=250 WHERE id=$1",[late.appointment_id,offer.id,{price:250}]);
  const onTime=await book(90);
  await engine.checkIn(onTime.id,null,at(90));
  const active=await book(100);
  await query("UPDATE visits SET status='serving',physical_checked_in=true WHERE id=$1",[active.id]);
  await tick(149);
  assert.equal((await read(late)).status,"requested");
  // A new pool replays overdue work after downtime.
  const restart=new pg.Pool({connectionString:url});
  try { await reconcile(restart,at(150)); } finally {await restart.end()}
  await tick(151);
  for (const v of [next,late]) {
    const row=await read(v);
    assert.equal(row.status,"no_show");
    assert.equal(row.booking,"no_show");
    assert.equal(row.position,null);
    assert.equal((await query("SELECT id FROM audit_logs WHERE action='appointment_no_show' AND resource_id=$1",[v.id])).length,1);
  }
  assert.deepEqual((await query("SELECT offer_snapshot FROM appointments WHERE id=$1",[late.appointment_id]))[0].offer_snapshot,{price:250});
  assert.equal((await read(onTime)).metadata.lifecycle.needsReview,true);
  assert.equal((await read(first)).metadata.lifecycle.needsReview,true);
  await action(onTime,"resolve",152);
  await tick(153);
  assert.ok((await read(onTime)).metadata.lifecycle.reviewedAt);
  assert.equal((await read(active)).status,"serving");
  assert.equal((await read(other)).booking,"confirmed");
  assert.equal((await read(pending)).booking,"payment_pending");
  assert.equal((await read(future)).booking,"confirmed");
  await tick(360);
  assert.equal((await read(other)).booking,"no_show");
  await query("INSERT INTO salon_policies(salon_id,policy) VALUES($1,$2)",[salon,{graceMinutes:15}]);
  await tick(1454);
  assert.ok((await read(future)).position);
  await Promise.all([tick(1455),engine.checkIn(future.id,null,at(1455))]);
  assert.ok((await read(future)).metadata.lifecycle.deferredAt);
  assert.ok((await read(future)).position);
  const moved=await book(2880);
  await tick(2896);
  assert.equal((await read(moved)).position,null);
  await Promise.all([tick(2897),repo.appointments.reschedule(moved.appointment_id,{startAt:at(4320).toISOString()})]);
  const restored=await read(moved);
  assert.equal(restored.token_number,moved.token_number);
  assert.ok(restored.position);
  assert.ok(!restored.metadata.lifecycle?.deferredAt);
  await Promise.all([tick(4336),repo.appointments.cancel(moved.appointment_id)]);
  assert.equal((await read(moved)).booking,"cancelled");
  assert.equal((await read(moved)).position,null);
});
