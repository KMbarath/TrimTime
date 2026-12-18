import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { assertDisposableTestDatabase } from "../config.js";
import { createRepositories } from "../repositories/index.js";
import { createPgScheduling } from "../pg-scheduling.js";

const databaseUrl = process.env.TRIMTIME_PG_TEST_URL;

test("production startup rejects development authentication", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", "await import('./server.js')"], {
    cwd: new URL("../", import.meta.url),
    env: {
      ...process.env,
      NODE_ENV: "production",
      TRIMTIME_STORAGE: "postgres",
      DATABASE_URL: "postgres://localhost/trimtime",
      TRIMTIME_DEV_AUTH: "true",
      AUTH_TOKEN_SECRET: "trimtime-production-auth-secret-32-bytes",
      CORS_ORIGINS: "https://trimtime.example",
    },
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Development authentication is only available/);
});

test("PostgreSQL repository tenant CRUD and scheduling concurrency", { skip: !databaseUrl && "TRIMTIME_PG_TEST_URL not configured" }, async (t) => {
  assertDisposableTestDatabase(databaseUrl);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  t.after(async () => pool.end());
  await pool.query("TRUNCATE otp_verifications, auth_sessions, audit_logs, queue_entries, visits, appointments, barber_services, barbers, services, salons, users CASCADE");
  const repositories = createRepositories(databaseUrl);
  const scheduling = createPgScheduling(databaseUrl);
  t.after(async () => { await scheduling.close(); await repositories.close(); });

  const salonId = "10000000-0000-4000-8000-000000000001";
  const barberId = "10000000-0000-4000-8000-000000000002";
  const visitA = "10000000-0000-4000-8000-000000000003";
  const visitB = "10000000-0000-4000-8000-000000000004";
  const serviceId = "10000000-0000-4000-8000-000000000005";
  const otherSalonId = "10000000-0000-4000-8000-000000000006";
  const branchId = "10000000-0000-4000-8000-000000000008";
  const otherBranchId = "10000000-0000-4000-8000-000000000009";
  const otherBranchServiceId = "10000000-0000-4000-8000-00000000000a";
  await pool.query("INSERT INTO salons(id,name,status) VALUES ($1,'PG Salon','active')", [salonId]);
  await pool.query("INSERT INTO salons(id,name,status) VALUES ($1,'Other Salon','active')", [otherSalonId]);
  await pool.query("INSERT INTO salon_branches(id,salon_id,name) VALUES($1,$2,'Branch A')",[branchId,salonId]);
  await pool.query("INSERT INTO salon_branches(id,salon_id,name) VALUES($1,$2,'Branch B')",[otherBranchId,salonId]);
  await pool.query("INSERT INTO services(id,salon_id,branch_id,name,duration_minutes,price_inr) VALUES($1,$2,$3,'Cut',30,300)",[serviceId,salonId,branchId]);
  await pool.query("INSERT INTO services(id,salon_id,branch_id,name,duration_minutes,price_inr) VALUES($1,$2,$3,'Color',45,500)",[otherBranchServiceId,salonId,otherBranchId]);
  await pool.query("INSERT INTO barbers(id,salon_id,name) VALUES ($1,$2,'PG Barber')", [barberId,salonId]);
  await pool.query("INSERT INTO barber_services(barber_id,service_id) VALUES($1,$2)",[barberId,serviceId]);
  await pool.query("INSERT INTO visits(id,salon_id,channel,status,customer_name) VALUES ($1,$2,'walk_in','checked_in','A')", [visitA,salonId]);
  await pool.query("INSERT INTO visits(id,salon_id,channel,status,customer_name) VALUES ($1,$2,'walk_in','checked_in','B')", [visitB,salonId]);

  const salonRows = await repositories.salons.find(salonId);
  assert.equal(salonRows.rows[0].name, "PG Salon");
  const serviceRows=await repositories.services.listBySalon(salonId);
  assert.equal(serviceRows.rowCount,2);
  const tenantVisits = await repositories.visits.listBySalon(salonId);
  assert.equal(tenantVisits.rowCount, 2);
  assert.equal((await repositories.visits.listBySalon(otherSalonId)).rowCount,0);

  await t.test("Express routes read and mutate PostgreSQL while preserving response shape and tenant filtering",async()=>{
    process.env.NODE_ENV="test";
    process.env.TRIMTIME_STORAGE="postgres";
    process.env.DATABASE_URL=databaseUrl;
    process.env.TRIMTIME_DEV_AUTH="true";
    process.env.AUTH_TOKEN_SECRET="trimtime-test-auth-secret-32-bytes-minimum";
    const {app,closePersistence}=await import("../server.js?pg-integration-test");
    const server=await new Promise((resolve)=>{const instance=app.listen(0,"127.0.0.1",()=>resolve(instance));});
    t.after(async()=>{server.closeAllConnections();await new Promise((resolve)=>server.close(resolve));await closePersistence();});
    const base=`http://127.0.0.1:${server.address().port}`;
    const unauthenticated=await fetch(`${base}/api/visits`);
    assert.equal(unauthenticated.status,401);
    const services=await fetch(`${base}/api/services?salonId=${salonId}`).then((r)=>r.json());
    assert.equal(services[0].salonId,salonId);
    assert.ok(services.some((service)=>service.duration===30));
    async function devLogin(phone,role,memberSalonId) {
      const response=await fetch(`${base}/api/auth/dev-login`,{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({phone,role,salonId:memberSalonId}),
      });
      assert.equal(response.status,200);
      return (await response.json()).token;
    }
    const ownerToken=await devLogin("+19990000011","owner",salonId);
    const customerToken=await devLogin("+19990000012","customer");
    const branchStaff=await fetch(`${base}/api/auth/dev-login`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:"+19990000020",role:"staff",salonId,branchId}),
    }).then((response)=>response.json());
    const branchService=await fetch(`${base}/api/services`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${branchStaff.token}`},
      body:JSON.stringify({salonId,branchId,name:"Branch service",duration:20,price:200}),
    });
    assert.equal(branchService.status,201);
    const customerIdentity=await fetch(`${base}/api/auth/me`,{headers:{authorization:`Bearer ${customerToken}`}}).then((response)=>response.json());
    const attemptedBarberElevation=await fetch(`${base}/api/barbers`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({salonId,branchId,name:"Linked customer",userId:customerIdentity.id}),
    });
    assert.equal(attemptedBarberElevation.status,400);
    const crossBranchService=await fetch(`${base}/api/services`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${branchStaff.token}`},
      body:JSON.stringify({salonId,name:"Unscoped service",duration:20,price:200}),
    });
    assert.equal(crossBranchService.status,403);
    const visitResponse=await fetch(`${base}/api/visits`,{
      method:"POST",
      headers:{"content-type":"application/json",authorization:`Bearer ${customerToken}`},
      body:JSON.stringify({salonId,customer:"HTTP Queue",serviceId}),
    });
    assert.equal(visitResponse.status,201);
    const visit=await visitResponse.json();
    assert.equal(visit.customer,"HTTP Queue");
    const headers={authorization:`Bearer ${ownerToken}`};
    const queueResponse=await fetch(`${base}/api/engine/salons/${salonId}/queue`,{headers});
    assert.equal(queueResponse.status,200);
    assert.ok((await queueResponse.json()).some((entry)=>entry.id===visit.id));
    const denied=await fetch(`${base}/api/engine/salons/${otherSalonId}/queue`,{headers});
    assert.equal(denied.status,403);
    const forged=await fetch(`${base}/api/engine/salons/${salonId}/queue`,{
      headers:{"x-role":"super_admin","x-user-id":ownerToken,"x-salon-id":salonId},
    });
    assert.equal(forged.status,401);
    const otherCustomerToken=await devLogin("+19990000013","customer");
    const ownVisits=await fetch(`${base}/api/visits`,{headers:{authorization:`Bearer ${otherCustomerToken}`}});
    assert.deepEqual(await ownVisits.json(),[]);
    const otherBranchVisitResponse=await fetch(`${base}/api/visits`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${otherCustomerToken}`},
      body:JSON.stringify({salonId,customer:"Branch B customer",serviceId:otherBranchServiceId}),
    });
    assert.equal(otherBranchVisitResponse.status,201);
    const otherBranchVisit=await otherBranchVisitResponse.json();
    const branchQueueWithoutBranch=await fetch(`${base}/api/engine/salons/${salonId}/queue`,{
      headers:{authorization:`Bearer ${branchStaff.token}`},
    });
    assert.equal(branchQueueWithoutBranch.status,403);
    const branchQueueResponse=await fetch(`${base}/api/engine/salons/${salonId}/queue?branchId=${branchId}`,{
      headers:{authorization:`Bearer ${branchStaff.token}`},
    });
    assert.equal(branchQueueResponse.status,200);
    const branchQueue=await branchQueueResponse.json();
    assert.ok(branchQueue.some((entry)=>entry.id===visit.id));
    assert.ok(!branchQueue.some((entry)=>entry.id===otherBranchVisit.id));
    const auditTargetId="10000000-0000-4000-8000-00000000000b";
    await pool.query("INSERT INTO notifications(id,salon_id,type) VALUES($1,$2,'test')",[auditTargetId,salonId]);
    const adminToken=await devLogin("+19990000021","super_admin");
    const adminDelete=await fetch(`${base}/api/notifications/${auditTargetId}`,{
      method:"DELETE",headers:{authorization:`Bearer ${adminToken}`},
    });
    assert.equal(adminDelete.status,204);
    const deletionAudit=await pool.query(
      "SELECT actor_id,action FROM audit_logs WHERE resource_id=$1 ORDER BY created_at DESC LIMIT 1",[auditTargetId],
    );
    assert.equal(deletionAudit.rows[0].actor_id,(await fetch(`${base}/api/auth/me`,{headers:{authorization:`Bearer ${adminToken}`}}).then((response)=>response.json())).id);
    assert.equal(deletionAudit.rows[0].action,"admin_notifications_deleted");

    const statusResponse=await fetch(`${base}/api/visits/${visit.id}/status`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({status:"completed"}),
    });
    assert.equal(statusResponse.status,200);

    const appointmentResponse=await fetch(`${base}/api/appointments`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${customerToken}`},
      body:JSON.stringify({salonId,barberId,serviceId,customer:"HTTP Customer",startAt:"2032-01-02T10:00:00Z"}),
    });
    assert.equal(appointmentResponse.status,201);
    const appointment=await appointmentResponse.json();
    const otherBookings=await fetch(`${base}/api/appointments`,{headers:{authorization:`Bearer ${otherCustomerToken}`}});
    assert.deepEqual(await otherBookings.json(),[]);
    const forgedCancel=await fetch(`${base}/api/appointments/${appointment.id}/status`,{
      method:"PATCH",
      headers:{"content-type":"application/json",authorization:`Bearer ${otherCustomerToken}`},
      body:JSON.stringify({status:"cancelled"}),
    });
    assert.equal(forgedCancel.status,403);

    const barberToken=await devLogin("+19990000014","barber",salonId);
    const barberCrossSalon=await fetch(`${base}/api/engine/salons/${otherSalonId}/queue`,{
      headers:{authorization:`Bearer ${barberToken}`},
    });
    assert.equal(barberCrossSalon.status,403);
    await pool.query("INSERT INTO payments(id,salon_id,amount_inr,status) VALUES(gen_random_uuid(),$1,100,'pending')",[salonId]);
    const barberPayments=await fetch(`${base}/api/payments`,{headers:{authorization:`Bearer ${barberToken}`}});
    assert.deepEqual(await barberPayments.json(),[]);

    const expiredToken=(() => {
      const encode=(value)=>Buffer.from(JSON.stringify(value)).toString("base64url");
      const header=encode({alg:"HS256",typ:"JWT"});
      const payload=encode({iss:"trimtime",sub:"10000000-0000-4000-8000-000000000010",sid:"10000000-0000-4000-8000-000000000011",iat:1,exp:2});
      const input=`${header}.${payload}`;
      const signature=crypto.createHmac("sha256",process.env.AUTH_TOKEN_SECRET).update(input).digest("base64url");
      return `${input}.${signature}`;
    })();
    const expired=await fetch(`${base}/api/admin/overview`,{headers:{authorization:`Bearer ${expiredToken}`}});
    assert.equal(expired.status,401);

    const logoutToken=await devLogin("+19990000015","super_admin");
    const loggedOut=await fetch(`${base}/api/auth/logout`,{
      method:"POST",headers:{authorization:`Bearer ${logoutToken}`},
    });
    assert.equal(loggedOut.status,204);
    const revoked=await fetch(`${base}/api/admin/overview`,{headers:{authorization:`Bearer ${logoutToken}`}});
    assert.equal(revoked.status,401);

    const otpPhone="+19990000016";
    const otpRequest=await fetch(`${base}/api/auth/request-otp`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:otpPhone}),
    });
    const otpPayload=await otpRequest.json();
    assert.equal(otpRequest.status,200);
    const otpLogin=await fetch(`${base}/api/auth/verify-otp`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:otpPhone,code:otpPayload.developmentCode,role:"super_admin"}),
    });
    assert.equal(otpLogin.status,200);
    assert.equal((await otpLogin.json()).user.role,"customer");
    const otpReplay=await fetch(`${base}/api/auth/verify-otp`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:otpPhone,code:otpPayload.developmentCode}),
    });
    assert.equal(otpReplay.status,401);

    const brutePhone="+19990000017";
    const bruteOtp=await fetch(`${base}/api/auth/request-otp`,{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({phone:brutePhone}),
    }).then((response)=>response.json());
    for (let attempt=0;attempt<5;attempt++) {
      const response=await fetch(`${base}/api/auth/verify-otp`,{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({phone:brutePhone,code:"000000"}),
      });
      assert.equal(response.status,attempt===4?429:401);
    }
    assert.ok(bruteOtp.developmentCode);

    const expiredOtpPhone="+19990000018";
    const expiredOtp=await fetch(`${base}/api/auth/request-otp`,{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({phone:expiredOtpPhone}),
    }).then((response)=>response.json());
    await pool.query("UPDATE otp_verifications SET expires_at=now()-interval '1 second' WHERE phone=$1",[expiredOtpPhone]);
    const expiredOtpResponse=await fetch(`${base}/api/auth/verify-otp`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:expiredOtpPhone,code:expiredOtp.developmentCode}),
    });
    assert.equal(expiredOtpResponse.status,401);

    const refreshLogin=await fetch(`${base}/api/auth/dev-login`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:"+19990000019",role:"super_admin"}),
    });
    const refreshLoginPayload=await refreshLogin.json();
    const oldCookie=refreshLogin.headers.get("set-cookie").split(";")[0];
    const refreshed=await fetch(`${base}/api/auth/refresh`,{method:"POST",headers:{cookie:oldCookie}});
    assert.equal(refreshed.status,200);
    const refreshedPayload=await refreshed.json();
    const newCookie=refreshed.headers.get("set-cookie").split(";")[0];
    const oldAccess=await fetch(`${base}/api/auth/me`,{headers:{authorization:`Bearer ${refreshLoginPayload.token}`}});
    assert.equal(oldAccess.status,401);
    const newAccess=await fetch(`${base}/api/auth/me`,{headers:{authorization:`Bearer ${refreshedPayload.token}`}});
    assert.equal(newAccess.status,200);
    const replayedRefresh=await fetch(`${base}/api/auth/refresh`,{method:"POST",headers:{cookie:oldCookie}});
    assert.equal(replayedRefresh.status,401);
    const familyRevoked=await fetch(`${base}/api/auth/me`,{headers:{authorization:`Bearer ${refreshedPayload.token}`}});
    assert.equal(familyRevoked.status,401);
    assert.ok(newCookie.startsWith("trimtime_refresh="));
  });

  const first = await scheduling.assignBarber(visitA, barberId);
  await assert.rejects(scheduling.assignBarber(visitB, barberId), /active assignment/);
  assert.equal(first.assigned_barber_id, barberId);

  await t.test("appointment transaction links one unified visit and cancellation removes it from queue",async()=>{
    const appointment=await repositories.appointments.create({
      salonId,barberId,customer:"Booked",serviceId,startAt:"2030-01-02T10:00:00Z"
    });
    const linked=await pool.query("SELECT * FROM visits WHERE appointment_id=$1",[appointment.id]);
    assert.equal(linked.rowCount,1);
    assert.equal(linked.rows[0].channel,"appointment");
    const queued=await pool.query("SELECT 1 FROM queue_entries WHERE visit_id=$1",[linked.rows[0].id]);
    assert.equal(queued.rowCount,1);
    await repositories.appointments.cancel(appointment.id);
    const cancelled=await pool.query("SELECT status FROM visits WHERE id=$1",[linked.rows[0].id]);
    assert.equal(cancelled.rows[0].status,"cancelled");
    assert.equal((await pool.query("SELECT 1 FROM queue_entries WHERE visit_id=$1",[linked.rows[0].id])).rowCount,0);
  });

  await t.test("concurrent appointment requests for same barber/time have one winner",async()=>{
    await scheduling.setVisitStatus(visitA,"completed");
    const requests=await Promise.allSettled(["One","Two"].map((customer)=>repositories.appointments.create({
      salonId,barberId,customer,serviceId,startAt:"2030-01-03T10:00:00Z"
    })));
    assert.equal(requests.filter((entry)=>entry.status==="fulfilled").length,1);
    assert.equal(requests.filter((entry)=>entry.status==="rejected").length,1);
    assert.match(requests.find((entry)=>entry.status==="rejected").reason.message,/slot is no longer available/);
  });

  await t.test("visit creation serializes duplicate customers and inserts queue atomically",async()=>{
    const visit=await scheduling.createVisit({salonId,customer:"Queue Customer",channel:"qr",serviceIds:[serviceId],status:"checked_in",physicalCheckedIn:true});
    assert.ok(visit.id);
    assert.equal((await pool.query("SELECT 1 FROM queue_entries WHERE visit_id=$1",[visit.id])).rowCount,1);
    await assert.rejects(scheduling.createVisit({salonId,customer:"Queue Customer",channel:"walk_in",serviceIds:[serviceId]}),/active visit/);
    await scheduling.setVisitStatus(visit.id,"completed");
    assert.equal((await pool.query("SELECT 1 FROM queue_entries WHERE visit_id=$1",[visit.id])).rowCount,0);
  });

  await t.test("simultaneous barber assignments serialize across connections",async()=>{
    const second=await scheduling.createVisit({salonId,customer:"Assign A",serviceIds:[serviceId]});
    const third=await scheduling.createVisit({salonId,customer:"Assign B",serviceIds:[serviceId]});
    const assignments=await Promise.allSettled([
      scheduling.assignBarber(second.id,barberId),
      scheduling.assignBarber(third.id,barberId)
    ]);
    assert.equal(assignments.filter((entry)=>entry.status==="fulfilled").length,1);
    assert.equal(assignments.filter((entry)=>entry.status==="rejected").length,1);
  });

  await t.test("foreign key rejects service assigned from a different salon",async()=>{
    const otherServiceId="10000000-0000-4000-8000-000000000007";
    await assert.rejects(pool.query("INSERT INTO services(id,salon_id,name,duration_minutes,price_inr) VALUES($1,$2,'invalid',30,0)",[otherServiceId,"10000000-0000-4000-8000-000000000099"]));
  });

  await t.test("rollback helper restores failed transaction", async () => {
    await assert.rejects(repositories.transaction(async (client) => {
      await client.query("UPDATE visits SET status='paused' WHERE id=$1", [visitB]);
      throw new Error("forced failure");
    }), /forced failure/);
    const result = await pool.query("SELECT status FROM visits WHERE id=$1", [visitB]);
    assert.equal(result.rows[0].status, "checked_in");
  });
});
