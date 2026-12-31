import {adminSession} from "./admin-fixture.js";
import { reconcileSalon } from "../appointment-lifecycle.js";
import { createPaymentService } from "../payments.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import { assertDisposableTestDatabase, validateRuntimeConfig } from "../config.js";
import { createRepositories } from "../repositories/index.js";
import { createPgScheduling } from "../pg-scheduling.js";

const databaseUrl = process.env.TRIMTIME_PG_TEST_URL;

test("production startup rejects development authentication", () => {
  assert.throws(() => validateRuntimeConfig({
    ...process.env,
    NODE_ENV: "production",
    TRIMTIME_STORAGE: "postgres",
    DATABASE_URL: "postgres://localhost/trimtime",
    TRIMTIME_DEV_AUTH: "true",
    AUTH_TOKEN_SECRET: "trimtime-production-auth-secret-32-bytes",
    CORS_ORIGINS: "https://trimtime.example",
  }), /Development authentication is only available/);
});

test("PostgreSQL repository tenant CRUD and scheduling concurrency", { skip: !databaseUrl && "TRIMTIME_PG_TEST_URL not configured" }, async (t) => {
  assertDisposableTestDatabase(databaseUrl);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  t.after(async () => pool.end());
  await pool.query("TRUNCATE owner_applications, otp_verifications, auth_sessions, audit_logs, queue_entries, payments, visits, appointments, barber_services, barbers, services, salons, users CASCADE");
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
  const otherBranchBarberId = "10000000-0000-4000-8000-00000000000c";
  const foreignSalonBarberId = "10000000-0000-4000-8000-00000000000d";
  const paymentVisitId = "10000000-0000-4000-8000-000000000012";
  const demoSalonId = "10000000-0000-4000-8000-000000000013";
  const demoBranchId = "10000000-0000-4000-8000-000000000014";
  await pool.query(
    "INSERT INTO salons(id,name,status,latitude,longitude,locality,city,pin_code,image_url) VALUES ($1,'PG Salon','active',12.935,77.625,'Koramangala','Bengaluru','560034','https://images.pexels.com/salons/pg.jpg')",
    [salonId],
  );
  await pool.query("INSERT INTO salons(id,name,status) VALUES ($1,'Other Salon','active')", [otherSalonId]);
  await pool.query(
    "INSERT INTO salons(id,name,status,latitude,longitude,demo_test_id) VALUES($1,'Demo Salon — Testing Only','active',12.94,77.63,'test:discovery-fixture')",
    [demoSalonId]
  );
  await pool.query(
    "INSERT INTO salon_branches(id,salon_id,name,latitude,longitude) VALUES($1,$2,'Demo branch',12.94,77.63)",
    [demoBranchId, demoSalonId]
  );
  await pool.query(
    "INSERT INTO salon_branches(id,salon_id,name,latitude,longitude,locality,city,pin_code,image_url) VALUES($1,$2,'Branch A',12.936,77.626,'Koramangala','Bengaluru','560034','https://images.pexels.com/branches/branch-a.jpg')",
    [branchId,salonId],
  );
  await pool.query("INSERT INTO salon_branches(id,salon_id,name) VALUES($1,$2,'Branch B')",[otherBranchId,salonId]);
  await pool.query("INSERT INTO services(id,salon_id,branch_id,name,duration_minutes,price_inr) VALUES($1,$2,$3,'Cut',30,300)",[serviceId,salonId,branchId]);
  await pool.query("INSERT INTO services(id,salon_id,branch_id,name,duration_minutes,price_inr) VALUES($1,$2,$3,'Color',45,500)",[otherBranchServiceId,salonId,otherBranchId]);
  await pool.query("INSERT INTO barbers(id,salon_id,branch_id,name) VALUES ($1,$2,$3,'PG Barber')", [barberId,salonId,branchId]);
  await pool.query("INSERT INTO barbers(id,salon_id,branch_id,name) VALUES ($1,$2,$3,'Other branch barber')",[otherBranchBarberId,salonId,otherBranchId]);
  await pool.query("INSERT INTO barbers(id,salon_id,name) VALUES ($1,$2,'Foreign salon barber')",[foreignSalonBarberId,otherSalonId]);
  await pool.query("INSERT INTO barber_services(barber_id,service_id) VALUES($1,$2)",[barberId,serviceId]);
  await pool.query(
    "INSERT INTO barber_schedules(barber_id,weekday,starts_at,ends_at) SELECT $1,day,time '00:00',time '23:59' FROM generate_series(0,6) day",
    [barberId],
  );
  await pool.query("INSERT INTO visits(id,salon_id,channel,status,customer_name) VALUES ($1,$2,'walk_in','checked_in','A')", [visitA,salonId]);
  await pool.query("INSERT INTO visits(id,salon_id,channel,status,customer_name) VALUES ($1,$2,'walk_in','checked_in','B')", [visitB,salonId]);
  await pool.query(
    "INSERT INTO visits(id,salon_id,branch_id,channel,status,customer_name) VALUES($1,$2,$3,'walk_in','completed','Payment Customer')",
    [paymentVisitId,salonId,branchId],
  );

  const salonRows = await repositories.salons.find(salonId);
  assert.equal(salonRows.rows[0].name, "PG Salon");
  const nearbyBranches = await repositories.discovery.list({
    coordinates: { latitude: 12.935, longitude: 77.625 },
    radiusKm: 1
  });
  assert.ok(nearbyBranches.rows.some((row) => row.branchId === branchId));
  const tooFarForSmallRadius = await repositories.discovery.list({
    coordinates: { latitude: 12.935, longitude: 77.625 },
    radiusKm: 0.01
  });
  assert.equal(tooFarForSmallRadius.rows.some((row) => row.branchId === branchId), false);
  const publicDiscovery = await repositories.discovery.list();
  assert.equal(publicDiscovery.rows.some((row) => row.salonId === demoSalonId), false);
  const isolatedDemoDiscovery = await repositories.discovery.list({
    coordinates: { latitude: 12.935, longitude: 77.625 },
    radiusKm: 5,
    includeDemo: true
  });
  assert.ok(isolatedDemoDiscovery.rows.some((row) => row.branchId === demoBranchId));
  const duplicate=await repositories.services.create({salonId,branchId,name:"  CUT ",duration:15,price:50});
  assert.equal(duplicate.rowCount,0);
  const serviceRows=await repositories.services.listBySalon(salonId);
  assert.equal(serviceRows.rowCount,2);
  const tenantVisits = await repositories.visits.listBySalon(salonId);
  assert.equal(tenantVisits.rowCount, 3);
  assert.equal((await repositories.visits.listBySalon(otherSalonId)).rowCount,0);

  await t.test("Express routes read and mutate PostgreSQL while preserving response shape and tenant filtering",async(routeTest)=>{
    process.env.NODE_ENV="test";
    process.env.TRIMTIME_STORAGE="postgres";
    process.env.DATABASE_URL=databaseUrl;
    process.env.TRIMTIME_DEV_AUTH="true";
    process.env.AUTH_TOKEN_SECRET="trimtime-test-auth-secret-32-bytes-minimum";
    process.env.ADMIN_MFA_KEY=Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    const {app,closePersistence}=await import("../server.js?pg-integration-test");
    const server=await new Promise((resolve)=>{const instance=app.listen(0,"127.0.0.1",()=>resolve(instance));});
    t.after(async()=>{server.closeAllConnections();await new Promise((resolve)=>server.close(resolve));await closePersistence();});
    const base=`http://127.0.0.1:${server.address().port}`;
    const unauthenticated=await fetch(`${base}/api/visits`);
    assert.equal(unauthenticated.status,401);
    const services=await fetch(`${base}/api/services?salonId=${salonId}`).then((r)=>r.json());
    assert.equal(services[0].salonId,salonId);
    assert.ok(services.some((service)=>service.duration===30));
    const availability=await fetch(`${base}/api/availability?salonId=${salonId}&branchId=${branchId}&serviceIds=${serviceId}&date=2030-01-02`).then((r)=>r.json());
    assert.ok(availability.slots.some((slot)=>slot.startAt==="2030-01-02T10:00:00.000Z"&&slot.barberId===barberId));
    const starts=availability.slots.map((slot)=>new Date(slot.startAt).getTime()).sort((a,b)=>a-b);
    assert.ok(starts.length>1);
    assert.ok(starts.slice(1).every((start,index)=>start-starts[index]===30*60_000));
    const discovery=await fetch(`${base}/api/discovery?q=koramangala&service=cut`).then((r)=>r.json());
    const branchLocation=discovery.items.find((item)=>item.branchId===branchId);
    assert.ok(branchLocation);
    assert.equal(Number(branchLocation.latitude),12.936);
    assert.equal(Number(branchLocation.longitude),77.626);
    assert.equal(branchLocation.imageUrl,"https://images.pexels.com/branches/branch-a.jpg");
    async function devLogin(phone,role,memberSalonId) {
      if(role==="super_admin")return (await (await adminSession(pool,base,phone)).json()).token;
      const response=await fetch(`${base}/api/auth/dev-login`,{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({phone,role,salonId:memberSalonId}),
      });
      assert.equal(response.status,200);
      return (await response.json()).token;
    }
    const ownerToken=await devLogin("+19990000011","owner",salonId);
    const hidden=crypto.randomUUID();
    await pool.query("INSERT INTO salons(id,name,status) VALUES($1,'Pending fixture','pending')",[hidden]);
    const publicSalons=await fetch(base+"/api/salons").then(r=>r.json());
    assert.ok(!publicSalons.some(s=>s.id===hidden || s.id===demoSalonId));
    await pool.query("UPDATE services SET active=false WHERE id=$1",[serviceId]);
    assert.ok(!(await fetch(base+"/api/services").then(r=>r.json())).some(s=>s.id===serviceId));
    assert.ok((await fetch(base+"/api/services",{headers:{authorization:"Bearer "+ownerToken}}).then(r=>r.json())).some(s=>s.id===serviceId));
    await assert.rejects(repositories.visits.addServices(visitA,[serviceId]),{status:400});
    await pool.query("UPDATE services SET active=true WHERE id=$1",[serviceId]);
    await pool.query("DELETE FROM salons WHERE id=$1",[hidden]);
    const customerToken=await devLogin("+19990000012","customer");
    await routeTest.test("PostgreSQL combo offers enforce branch, role and visibility rules", async () => {
      const extra = crypto.randomUUID();
      await pool.query("INSERT INTO services(id,salon_id,branch_id,name,duration_minutes,price_inr) VALUES($1,$2,$3,'Trim',15,150)", [extra,salonId,branchId]);
      const call = async (method, token, expected, body, id = "") => {
        const response = await fetch(base + "/api/offers" + id, {
          method, headers: { "content-type": "application/json", ...(token && {authorization: "Bearer " + token}) },
          body: JSON.stringify(body),
        });
        const result = await response.json();
        assert.equal(response.status, expected, JSON.stringify(result));
        return result;
      };
      const combo = {salonId, branchId, name:"Cut and trim", category:"Hair", serviceIds:[serviceId,extra], offerPriceInr:350, validFrom:"2020-01-01"};
      await call("POST", customerToken, 403, combo);
      await call("POST", ownerToken, 400, {...combo,serviceIds:[serviceId,otherBranchServiceId]});
      const offer = await call("POST", ownerToken, 201, combo);
      assert.equal(offer.validFrom, combo.validFrom);
      const visible = async token => (await call("GET", token, 200)).some(row => row.id === offer.id);
      assert.ok(await visible());
      assert.ok(await visible(customerToken));
      await call("PATCH", customerToken, 403, {active:false}, "/" + offer.id);
      await call("PATCH", ownerToken, 200, {active:false}, "/" + offer.id);
      assert.ok(!await visible(customerToken));
      assert.ok(await visible(ownerToken));
      await pool.query("DELETE FROM offers WHERE id=$1", [offer.id]);
      await pool.query("DELETE FROM services WHERE id=$1", [extra]);
    });
    const applicantToken=await devLogin("+19990000812","customer");
    const applicationAdminToken=await devLogin("+19990000813","super_admin");
    const submitApplication=(ownerTermsAccepted)=>fetch(`${base}/api/onboarding/applications`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${applicantToken}`},
      body:JSON.stringify({
        ownerTermsAccepted,
        salonName:"PG Applicant Salon",
        category:"Unisex salon",
        address:"QA Applicant Street",
        locality:"QA Locality",
        city:"Bengaluru",
        pinCode:"560001",
        businessPhone:"+919999999999",
        businessEmail:"owner@example.test",
        contactName:"QA Owner",
        latitude:12.97,
        longitude:77.59,
        photoUrls:["https://example.test/salon.jpg"],
      }),
    });
    for (const acceptance of [undefined, false]) {
      const denied = await submitApplication(acceptance);
      assert.equal(denied.status, 400);
      assert.match(JSON.stringify(await denied.json()), /Barber Shop Owner Terms/);
    }
    const submissions = await Promise.all([submitApplication(true), submitApplication(true)]);
    assert.deepEqual(submissions.map(response => response.status).sort(), [201, 409]);
    const applicationResponse = submissions.find(response => response.status === 201);
    const application=await applicationResponse.json();
    assert.equal(application.status,"pending");
    const applicationReadbackResponse=await fetch(`${base}/api/me/onboarding/application`,{
      headers:{authorization:`Bearer ${applicantToken}`},
    });
    assert.equal(applicationReadbackResponse.status,200);
    const applicationReadback=await applicationReadbackResponse.json();
    assert.equal(applicationReadback.id,application.id);
    assert.equal(applicationReadback.status,"pending");
    const persistedApplication=await pool.query(
      "SELECT status FROM owner_applications WHERE id=$1 AND applicant_user_id=(SELECT id FROM users WHERE phone=$2)",
      [application.id,"+19990000812"],
    );
    assert.equal(persistedApplication.rowCount,1);
    assert.equal(persistedApplication.rows[0].status,"pending");
    const submittedAudit=await pool.query(
      "SELECT count(*)::int AS count FROM audit_logs WHERE action='owner_application_submitted' AND resource_id=$1",
      [application.id],
    );
    assert.equal(submittedAudit.rows[0].count,1);
    const adminApplications=await fetch(`${base}/api/admin/onboarding/applications`,{
      headers:{authorization:`Bearer ${applicationAdminToken}`},
    });
    assert.equal(adminApplications.status,200);
    assert.ok((await adminApplications.json()).some(item=>item.id===application.id&&item.status==="pending"));
    const customerApproval=await fetch(`${base}/api/admin/onboarding/applications/${application.id}/status`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${applicantToken}`},
      body:JSON.stringify({status:"approved"}),
    });
    assert.equal(customerApproval.status,403);
    const approvalResponse=await fetch(`${base}/api/admin/onboarding/applications/${application.id}/status`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${applicationAdminToken}`},
      body:JSON.stringify({status:"approved"}),
    });
    assert.equal(approvalResponse.status,200);
    const approvedApplication=await approvalResponse.json();
    assert.equal(approvedApplication.status,"approved");
    assert.ok(approvedApplication.salonId);
    const ownerIdentity=await fetch(`${base}/api/auth/me`,{
      headers:{authorization:`Bearer ${applicantToken}`},
    });
    assert.equal(ownerIdentity.status,200);
    assert.equal((await ownerIdentity.json()).role,"owner");
    const approvedOwnerToken=applicantToken;
    const approvedOwnerSalons=await fetch(`${base}/api/me/salons`,{
      headers:{authorization:`Bearer ${approvedOwnerToken}`},
    }).then((response)=>response.json());
    assert.ok(approvedOwnerSalons.some((salon)=>salon.id===approvedApplication.salonId));
    const selfOwnerToken=await devLogin("+19990000814","customer");
    const selfSetup={
      ownerTermsAccepted:true,ownerTermsVersion:"owner-2026-12-25",
      name:"PG Self Service Salon",
      address:"14 Self Service Road",
      locality:"QA Locality",
      city:"Bengaluru",
      pinCode:"560014",
      latitude:12.95,
      longitude:77.64,
    };
    const createSelfSalon=()=>fetch(`${base}/api/me/salons`,{
      method:"POST",
      headers:{"content-type":"application/json",authorization:`Bearer ${selfOwnerToken}`},
      body:JSON.stringify(selfSetup),
    });
    const selfSalonRequests=await Promise.all([createSelfSalon(),createSelfSalon()]);
    assert.deepEqual(selfSalonRequests.map(response=>response.status).sort(),[200,201]);
    const selfSalonResponse=selfSalonRequests.find(response=>response.status===201);
    const selfSalon=await selfSalonResponse.json();
    const existingSelfSalon=await selfSalonRequests.find(response=>response.status===200).json();
    assert.equal(selfSalon.created,true);
    assert.equal(existingSelfSalon.created,false);
    assert.equal(existingSelfSalon.salon.id,selfSalon.salon.id);
    assert.equal(existingSelfSalon.branch.id,selfSalon.branch.id);
    assert.equal(selfSalon.salon.status,"pending");
    const selfOwnerIdentity=await fetch(`${base}/api/auth/me`,{
      headers:{authorization:`Bearer ${selfOwnerToken}`,"X-TrimTime-Workspace":"owner"},
    }).then(response=>response.json());
    assert.equal(selfOwnerIdentity.role,"owner");
    const selfCustomerIdentity=await fetch(`${base}/api/auth/me`,{
      headers:{authorization:`Bearer ${selfOwnerToken}`},
    }).then(response=>response.json());
    assert.equal(selfCustomerIdentity.role,"customer");
    const persistedSelfOwner=await pool.query(
      `SELECT users.role,
              (SELECT count(*)::int FROM salons WHERE id=$2) AS salons,
              (SELECT count(*)::int FROM salon_branches WHERE salon_id=$2) AS branches,
              (SELECT count(*)::int FROM salon_members WHERE salon_id=$2 AND user_id=users.id AND role='owner') AS memberships,
              (SELECT count(*)::int FROM audit_logs WHERE salon_id=$2 AND action='salon_self_created') AS audits
       FROM users WHERE phone=$1`,
      ["+19990000814",selfSalon.salon.id],
    );
    assert.equal(persistedSelfOwner.rows[0].role,"customer");
    assert.deepEqual(
      [persistedSelfOwner.rows[0].salons,persistedSelfOwner.rows[0].branches,
        persistedSelfOwner.rows[0].memberships,persistedSelfOwner.rows[0].audits],
      [1,1,1,1],
    );
    const selfOwnerSalons=await fetch(`${base}/api/me/salons`,{
      headers:{authorization:`Bearer ${selfOwnerToken}`,"X-TrimTime-Workspace":"owner"},
    }).then(response=>response.json());
    assert.ok(selfOwnerSalons.some(salon=>salon.id===selfSalon.salon.id&&salon.status==="pending"));
    const selfAdminWorkspace=await fetch(`${base}/api/admin/workspace`,{
      headers:{authorization:`Bearer ${applicationAdminToken}`},
    });
    assert.equal(selfAdminWorkspace.status,200);
    assert.ok((await selfAdminWorkspace.json()).salons.some(salon=>salon.id===selfSalon.salon.id));
    const selfService=await fetch(`${base}/api/services`,{
      method:"POST",
      headers:{"content-type":"application/json",authorization:`Bearer ${selfOwnerToken}`,"X-TrimTime-Workspace":"owner"},
      body:JSON.stringify({
        salonId:selfSalon.salon.id,branchId:selfSalon.branch.id,name:"Self Service Cut",duration:30,price:300,
      }),
    });
    assert.equal(selfService.status,201);
    const selfBarber=await fetch(`${base}/api/barbers`,{
      method:"POST",
      headers:{"content-type":"application/json",authorization:`Bearer ${selfOwnerToken}`,"X-TrimTime-Workspace":"owner"},
      body:JSON.stringify({salonId:selfSalon.salon.id,branchId:selfSalon.branch.id,name:"Self Service Barber"}),
    });
    assert.equal(selfBarber.status,201);
    const selfHours=await fetch(`${base}/api/me/salons/${selfSalon.salon.id}/branches/${selfSalon.branch.id}/working-hours`,{
      method:"PUT",
      headers:{"content-type":"application/json",authorization:`Bearer ${selfOwnerToken}`,"X-TrimTime-Workspace":"owner"},
      body:JSON.stringify({hours:[{weekday:1,opensAt:"09:00",closesAt:"18:00"}]}),
    });
    assert.equal(selfHours.status,200);
    const activatedSelfSalon=await pool.query("SELECT status FROM salons WHERE id=$1",[selfSalon.salon.id]);
    assert.equal(activatedSelfSalon.rows[0].status,"active");
    const poster = await fetch(base + "/api/me/salons/" + selfSalon.salon.id + "/public-token", {
      method:"POST", headers:{authorization:"Bearer "+selfOwnerToken,"X-TrimTime-Workspace":"owner"}
    });
    assert.equal(poster.status,200);
    const preview = await fetch(base + "/api/public/branch-preview", {
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({code:(await poster.json()).branchCode})
    });
    assert.equal(preview.status,200);
    assert.deepEqual((await preview.json()).locations.map(row=>row.branchId),[selfSalon.branch.id]);
    const changeStatus = (token,status) => fetch(base + "/api/admin/salons/" + selfSalon.salon.id + "/status", {
      method:"PATCH",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      body:JSON.stringify({status})
    });
    assert.equal((await changeStatus(ownerToken,"restricted")).status,403);
    for (const status of ["restricted","active"]) {
      const changed = await changeStatus(applicationAdminToken,status);
      assert.equal(changed.status,200);
      assert.equal((await changed.json()).status,status);
    }
    const recordPayment=()=>fetch(`${base}/api/engine/visits/${paymentVisitId}/payment`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({amount:300,method:"cash",salonId:otherSalonId,customerId:"forged"}),
    });
    const concurrentPayments=await Promise.all([recordPayment(),recordPayment()]);
    assert.deepEqual(concurrentPayments.map((response)=>response.status).sort(),[201,409]);
    const recordedPayment=await Promise.all(concurrentPayments.map(async(response)=>response.status===201?response.json():null))
      .then((results)=>results.find(Boolean));
    assert.equal(recordedPayment.salonId,salonId);
    assert.equal(recordedPayment.branchId,branchId);
    assert.equal(recordedPayment.visitId,paymentVisitId);
    assert.equal(recordedPayment.amount,300);
    assert.equal(recordedPayment.method,"cash");
    assert.equal(recordedPayment.status,"paid");
    const paymentRow=await pool.query(
      "SELECT salon_id,branch_id,visit_id,payment_method,amount_inr,status FROM payments WHERE visit_id=$1",
      [paymentVisitId],
    );
    assert.equal(paymentRow.rowCount,1);
    assert.equal(paymentRow.rows[0].salon_id,salonId);
    assert.equal(paymentRow.rows[0].branch_id,branchId);
    assert.equal(paymentRow.rows[0].payment_method,"cash");
    assert.equal(Number(paymentRow.rows[0].amount_inr),300);
    assert.equal(paymentRow.rows[0].status,"paid");
    const paymentAudit=await pool.query(
      "SELECT count(*) FROM audit_logs WHERE action='visit_payment_recorded' AND resource_id=$1",
      [paymentVisitId],
    );
    assert.equal(Number(paymentAudit.rows[0].count),1);
    const invalidPayment=await fetch(`${base}/api/engine/visits/${paymentVisitId}/payment`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({amount:300,method:"card"}),
    });
    assert.equal(invalidPayment.status,400);
    const unsupportedGenericPayment=await fetch(`${base}/api/payments`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({salonId,amount:300,status:"paid"}),
    });
    assert.equal(unsupportedGenericPayment.status,409);
    const foreignVisitId="10000000-0000-4000-8000-000000000013";
    await pool.query(
      "INSERT INTO visits(id,salon_id,channel,status,customer_name) VALUES($1,$2,'walk_in','completed','Foreign Payment')",
      [foreignVisitId,otherSalonId],
    );
    const foreignPayment=await fetch(`${base}/api/engine/visits/${foreignVisitId}/payment`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({amount:100,method:"upi"}),
    });
    assert.equal(foreignPayment.status,403);
    const reviewLogin=await fetch(`${base}/api/auth/dev-login`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:"+19990000021",role:"customer"}),
    }).then((response)=>response.json());
    const reviewVisitId="10000000-0000-4000-8000-00000000000e";
    await pool.query(
      "INSERT INTO visits(id,salon_id,branch_id,customer_id,customer_name,channel,status) VALUES($1,$2,$3,$4,'Reviewer','walk_in','completed')",
      [reviewVisitId,salonId,branchId,reviewLogin.user.id],
    );
    const reviewRequest=()=>fetch(`${base}/api/reviews`,{
      method:"POST",
      headers:{"content-type":"application/json",authorization:`Bearer ${reviewLogin.token}`},
      body:JSON.stringify({visitId:reviewVisitId,rating:5,comment:"Verified visit"}),
    });
    const concurrentReviews=await Promise.all([reviewRequest(),reviewRequest()]);
    assert.deepEqual(concurrentReviews.map((response)=>response.status).sort(),[201,409]);
    const persistedReview=await pool.query(
      "SELECT id,salon_id,customer_id,visit_id,rating,verified FROM reviews WHERE visit_id=$1",
      [reviewVisitId],
    );
    assert.equal(persistedReview.rowCount,1);
    assert.equal(persistedReview.rows[0].salon_id,salonId);
    assert.equal(persistedReview.rows[0].customer_id,reviewLogin.user.id);
    assert.equal(persistedReview.rows[0].verified,true);
    const ownReviews=await fetch(`${base}/api/reviews`,{headers:{authorization:`Bearer ${reviewLogin.token}`}});
    assert.equal(ownReviews.status,200);
    assert.deepEqual((await ownReviews.json()).map((review)=>review.visitId),[reviewVisitId]);
    const otherReviews=await fetch(`${base}/api/reviews`,{headers:{authorization:`Bearer ${customerToken}`}});
    assert.deepEqual(await otherReviews.json(),[]);
    const reviewAudit=await pool.query(
      "SELECT count(*) FROM audit_logs WHERE action='verified_review_created' AND resource_id=$1",
      [persistedReview.rows[0].id],
    );
    assert.equal(Number(reviewAudit.rows[0].count),1);
    const reviewOtherCustomerToken=await devLogin("+19990000022","customer");
    const forbiddenReview=await fetch(`${base}/api/reviews`,{
      method:"POST",
      headers:{"content-type":"application/json",authorization:`Bearer ${reviewOtherCustomerToken}`},
      body:JSON.stringify({visitId:reviewVisitId,rating:5}),
    });
    assert.equal(forbiddenReview.status,403);
    const ownerSalonsResponse=await fetch(`${base}/api/me/salons`,{headers:{authorization:`Bearer ${ownerToken}`}});
    assert.equal(ownerSalonsResponse.status,200);
    const ownerSalons=await ownerSalonsResponse.json();
    assert.deepEqual(ownerSalons.map((salon)=>salon.id),[salonId]);
    const savePin=await fetch(`${base}/api/me/salons/${salonId}/location`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({
        branchId,latitude:12.94,longitude:77.63,address:"Branch Road",
        locality:"Egmore",city:"Chennai",pinCode:"600008"
      }),
    });
    assert.equal(savePin.status,200);
    const savedPin=await pool.query("SELECT latitude,longitude,address,locality,city,pin_code FROM salon_branches WHERE id=$1",[branchId]);
    assert.equal(Number(savedPin.rows[0].latitude),12.94);
    assert.equal(Number(savedPin.rows[0].longitude),77.63);
    assert.equal(savedPin.rows[0].address,"Branch Road");
    assert.equal(savedPin.rows[0].locality,"Egmore");
    assert.equal(savedPin.rows[0].city,"Chennai");
    assert.equal(savedPin.rows[0].pin_code,"600008");
    const createBranch=await fetch(`${base}/api/me/salons/${salonId}/branches`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({name:"Downtown",address:"12 Main Road",latitude:12.94,longitude:77.63}),
    });
    assert.equal(createBranch.status,201);
    const createdBranch=await createBranch.json();
    assert.equal(createdBranch.salonId,salonId);
    const branchHours=[
      {weekday:1,opensAt:"09:00",closesAt:"12:00"},
      {weekday:1,opensAt:"13:00",closesAt:"18:00"},
      {weekday:6,opensAt:"10:00",closesAt:"16:00"},
    ];
    const saveHours=await fetch(`${base}/api/me/salons/${salonId}/branches/${createdBranch.id}/working-hours`,{
      method:"PUT",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({hours:branchHours}),
    });
    assert.equal(saveHours.status,200);
    assert.deepEqual(await saveHours.json(),branchHours);
    const readHours=await fetch(`${base}/api/me/salons/${salonId}/branches/${createdBranch.id}/working-hours`,{
      headers:{authorization:`Bearer ${ownerToken}`},
    });
    assert.equal(readHours.status,200);
    assert.deepEqual(await readHours.json(),branchHours);
    const invalidHours=await fetch(`${base}/api/me/salons/${salonId}/branches/${createdBranch.id}/working-hours`,{
      method:"PUT",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({hours:[
        {weekday:1,opensAt:"09:00",closesAt:"13:00"},
        {weekday:1,opensAt:"12:00",closesAt:"17:00"},
      ]}),
    });
    assert.equal(invalidHours.status,400);
    const hoursRows=await pool.query(
      "SELECT weekday,opens_at,closes_at FROM salon_working_hours WHERE branch_id=$1 ORDER BY weekday,opens_at",
      [createdBranch.id],
    );
    assert.equal(hoursRows.rowCount,3);
    const branchServiceId="10000000-0000-4000-8000-000000000014";
    const branchBarberId="10000000-0000-4000-8000-000000000015";
    await pool.query(
      "INSERT INTO services(id,salon_id,branch_id,name,duration_minutes,price_inr) VALUES($1,$2,$3,'Branch Cut',30,250)",
      [branchServiceId,salonId,createdBranch.id],
    );
    await pool.query(
      "INSERT INTO barbers(id,salon_id,branch_id,name) VALUES($1,$2,$3,'Branch Barber')",
      [branchBarberId,salonId,createdBranch.id],
    );
    await pool.query("INSERT INTO barber_services(barber_id,service_id) VALUES($1,$2)",[branchBarberId,branchServiceId]);
    await pool.query(
      "INSERT INTO barber_schedules(barber_id,weekday,starts_at,ends_at) SELECT $1,day,time '00:00',time '23:59' FROM generate_series(0,6) day",
      [branchBarberId],
    );
    const branchSlots=await fetch(
      `${base}/api/availability?salonId=${salonId}&branchId=${createdBranch.id}&serviceIds=${branchServiceId}&date=2030-01-07`,
    ).then((response)=>response.json());
    const localClock=(value)=>new Intl.DateTimeFormat("en-GB",{
      timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",hourCycle:"h23",
    }).format(new Date(value));
    assert.ok(branchSlots.slots.length>0);
    assert.ok(branchSlots.slots.every((slot)=>{
      const start=localClock(slot.startAt);
      const end=localClock(slot.endAt);
      return (start>="09:00"&&end<="12:00")||(start>="13:00"&&end<="18:00");
    }));
    await routeTest.test("independent branch copy, inherited shifts and concurrent last-chair reservations",async()=>{
      const headers={"content-type":"application/json",authorization:"Bearer "+ownerToken};
      const url=base+"/api/me/salons/"+salonId+"/branches";
      const body=JSON.stringify({name:"East Studio",chairCount:1,copyServicesFrom:createdBranch.id,copyHoursFrom:createdBranch.id});
      const response=await fetch(url,{method:"POST",headers,body});
      assert.equal(response.status,201);
      const target=await response.json();
      assert.equal(target.chairCount,1);
      assert.equal((await fetch(url,{method:"POST",headers,body})).status,409);
      const copied=(await pool.query("SELECT id FROM services WHERE branch_id=$1",[target.id])).rows;
      assert.equal(copied.length,1);
      assert.notEqual(copied[0].id,branchServiceId);
      assert.equal((await pool.query("SELECT id FROM barbers WHERE branch_id=$1",[target.id])).rowCount,0);
      const staff=[];
      for(const name of ["First","Second"]){
        const added=await repositories.barbers.create({salonId,branchId:target.id,name,useBusinessHours:true,serviceIds:[copied[0].id]});
        staff.push(added.rows[0].id);
      }
      const opts={salonId,branchId:target.id,serviceIds:[copied[0].id],date:"2030-01-07"};
      const slots=(await repositories.appointments.availableSlots(opts)).slots;
      assert.equal(new Set(slots.map(x=>x.barberId)).size,2);
      const startAt=slots[0].startAt;
      const race=await Promise.allSettled(staff.map((barberId,i)=>repositories.appointments.create({...opts,barberId,customer:"Seat "+i,serviceId:copied[0].id,startAt})));
      assert.equal(race.filter(x=>x.status==="fulfilled").length,1);
      assert.match(race.find(x=>x.status==="rejected").reason.message,/slot is unavailable/);
      const history=async()=>(await pool.query(`SELECT a.service_snapshot,a.ends_at,vs.booked_service FROM appointments a
        JOIN visits v ON v.appointment_id=a.id JOIN visit_services vs ON vs.visit_id=v.id WHERE a.branch_id=$1`,[target.id])).rows[0];
      const before=await history();
      assert.equal(before.service_snapshot[0].id,copied[0].id);
      assert.deepEqual(before.booked_service,before.service_snapshot[0]);
      const edit=body=>fetch(base+"/api/services/"+copied[0].id,{method:"PATCH",headers,body:JSON.stringify(body)});
      const change=await edit({price:415,duration:25,description:"Trim and finish"});
      assert.equal(change.status,200);
      assert.equal((await change.json()).description,"Trim and finish");
      assert.equal((await repositories.appointments.availableSlots(opts)).durationMinutes,25);
      assert.equal((await edit({active:false})).status,200);
      await assert.rejects(repositories.appointments.availableSlots(opts),/inactive/);
      assert.deepEqual(await history(),before);
      assert.equal((await pool.query("SELECT * FROM barber_services WHERE service_id=$1",[copied[0].id])).rowCount,2);
      assert.equal((await edit({active:true})).status,200);
      const chairs=url+"/"+target.id+"/chairs";
      assert.equal((await fetch(chairs,{method:"PUT",headers,body:JSON.stringify({chairCount:1,unavailableChairs:[1]})})).status,409);
      assert.equal((await fetch(chairs,{method:"PUT",headers,body:JSON.stringify({chairCount:2})})).status,200);
    });
    const closedDaySlots=await fetch(
      `${base}/api/availability?salonId=${salonId}&branchId=${createdBranch.id}&serviceIds=${branchServiceId}&date=2030-01-06`,
    ).then((response)=>response.json());
    assert.deepEqual(closedDaySlots.slots,[]);
    const updatedBranch=await fetch(`${base}/api/me/salons/${salonId}/branches/${createdBranch.id}`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({name:"Downtown Studio"}),
    });
    assert.equal(updatedBranch.status,200);
    assert.equal((await updatedBranch.json()).name,"Downtown Studio");
    const foreignBranch=await fetch(`${base}/api/me/salons/${otherSalonId}/branches/${createdBranch.id}/working-hours`,{
      headers:{authorization:`Bearer ${ownerToken}`},
    });
    assert.equal(foreignBranch.status,403);
    const branchAudit=await pool.query(
      "SELECT count(*) FROM audit_logs WHERE resource_id=$1 AND action IN ('salon_branch_created','salon_branch_updated','salon_branch_hours_updated')",
      [createdBranch.id],
    );
    assert.equal(Number(branchAudit.rows[0].count),3);
    const salonPolicy=await fetch(`${base}/api/engine/salons/${salonId}/policy`,{headers:{authorization:`Bearer ${ownerToken}`}});
    assert.equal(salonPolicy.status,200);
    assert.equal((await salonPolicy.json()).type,"hybrid");
    const foreignPolicy=await fetch(`${base}/api/engine/salons/${otherSalonId}/policy`,{headers:{authorization:`Bearer ${ownerToken}`}});
    assert.equal(foreignPolicy.status,403);
    const branchStaff=await fetch(`${base}/api/auth/dev-login`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:"+19990000020",role:"staff",salonId,branchId}),
    }).then((response)=>response.json());
    const branchPayments=await fetch(`${base}/api/payments`,{
      headers:{authorization:`Bearer ${branchStaff.token}`},
    }).then((response)=>response.json());
    assert.ok(branchPayments.some((payment)=>payment.visitId===paymentVisitId));
    const otherBranchStaff=await fetch(`${base}/api/auth/dev-login`,{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({phone:"+19990000024",role:"staff",salonId,branchId:otherBranchId}),
    }).then((response)=>response.json());
    const isolatedPayments=await fetch(`${base}/api/payments`,{
      headers:{authorization:`Bearer ${otherBranchStaff.token}`},
    }).then((response)=>response.json());
    assert.equal(isolatedPayments.some((payment)=>payment.visitId===paymentVisitId),false);
    const ownerSchedule=await fetch(`${base}/api/engine/barbers/${barberId}/schedule`,{headers:{authorization:`Bearer ${ownerToken}`}});
    assert.equal(ownerSchedule.status,200);
    assert.equal((await ownerSchedule.json()).length,7);
    const schedulePeriods=Array.from({length:7},(_unused,weekday)=>({weekday,startsAt:"00:00",endsAt:"23:59"}));
    const scheduleWrite=await fetch(`${base}/api/engine/barbers/${barberId}/schedule`,{
      method:"PUT",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({schedules:schedulePeriods}),
    });
    assert.equal(scheduleWrite.status,200);
    assert.equal((await scheduleWrite.json()).length,7);
    const invalidSchedule=await fetch(`${base}/api/engine/barbers/${barberId}/schedule`,{
      method:"PUT",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({schedules:[
        {weekday:1,startsAt:"09:00",endsAt:"13:00"},
        {weekday:1,startsAt:"12:00",endsAt:"17:00"},
      ]}),
    });
    assert.equal(invalidSchedule.status,400);
    const branchSchedule=await fetch(`${base}/api/engine/barbers/${barberId}/schedule`,{headers:{authorization:`Bearer ${branchStaff.token}`}});
    assert.equal(branchSchedule.status,200);
    const branchScheduleDenied=await fetch(`${base}/api/engine/barbers/${otherBranchBarberId}/schedule`,{headers:{authorization:`Bearer ${branchStaff.token}`}});
    assert.equal(branchScheduleDenied.status,403);
    const foreignSalonSchedule=await fetch(`${base}/api/engine/barbers/${foreignSalonBarberId}/schedule`,{headers:{authorization:`Bearer ${ownerToken}`}});
    assert.equal(foreignSalonSchedule.status,403);
    const customerSchedule=await fetch(`${base}/api/engine/barbers/${barberId}/schedule`,{headers:{authorization:`Bearer ${customerToken}`}});
    assert.equal(customerSchedule.status,403);
    const scheduleAudit=await pool.query(
      "SELECT action FROM audit_logs WHERE resource_id=$1 AND action='barber_schedule_updated'",[barberId],
    );
    assert.equal(scheduleAudit.rowCount,1);
    const branchSalons=await fetch(`${base}/api/me/salons`,{headers:{authorization:`Bearer ${branchStaff.token}`}}).then((response)=>response.json());
    assert.equal(branchSalons[0].branchId,branchId);
    const branchService=await fetch(`${base}/api/services`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${branchStaff.token}`},
      body:JSON.stringify({salonId,branchId,name:"Branch service",duration:20,price:200}),
    });
    assert.equal(branchService.status,201);
    const branchServiceRecord=await branchService.json();
    const editedService=await fetch(`${base}/api/services/${branchServiceRecord.id}`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${branchStaff.token}`},
      body:JSON.stringify({name:"Branch service updated",duration:25,price:225}),
    });
    assert.equal(editedService.status,200);
    const editedServiceRecord=await editedService.json();
    assert.equal(editedServiceRecord.duration,25);
    assert.equal(editedServiceRecord.price,225);
    const editedServiceDb=await pool.query("SELECT name,duration_minutes,price_inr FROM services WHERE id=$1",[branchServiceRecord.id]);
    assert.equal(editedServiceDb.rows[0].name,"Branch service updated");
    assert.equal(editedServiceDb.rows[0].duration_minutes,25);
    assert.equal(Number(editedServiceDb.rows[0].price_inr),225);
    const crossBranchServiceEdit=await fetch(`${base}/api/services/${otherBranchServiceId}`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${branchStaff.token}`},
      body:JSON.stringify({price:600}),
    });
    assert.equal(crossBranchServiceEdit.status,403);
    const customerIdentity=await fetch(`${base}/api/auth/me`,{headers:{authorization:`Bearer ${customerToken}`}}).then((response)=>response.json());
    const customerProfileHeaders={authorization:`Bearer ${customerToken}`};
    const customerProfileUpdate=await fetch(`${base}/api/me/profile`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${customerToken}`},
      body:JSON.stringify({displayName:"Postgres QA Customer",email:"pg.qa.customer@example.com"}),
    });
    assert.equal(customerProfileUpdate.status,200);
    const customerProfile=await customerProfileUpdate.json();
    assert.equal(customerProfile.displayName,"Postgres QA Customer");
    assert.equal(customerProfile.email,"pg.qa.customer@example.com");
    const duplicateEmailCustomerToken=await devLogin("+19990000814","customer");
    const duplicateProfileEmail=await fetch(`${base}/api/me/profile`,{
      method:"PATCH",headers:{"content-type":"application/json",authorization:`Bearer ${duplicateEmailCustomerToken}`},
      body:JSON.stringify({email:"pg.qa.customer@example.com"}),
    });
    assert.equal(duplicateProfileEmail.status,409);
    const persistedProfile=await fetch(`${base}/api/me/profile`,{headers:customerProfileHeaders}).then((response)=>response.json());
    assert.equal(persistedProfile.email,"pg.qa.customer@example.com");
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
    const saveHeaders={authorization:`Bearer ${customerToken}`};
    const concurrentSaves=await Promise.all(Array.from({length:5},()=>fetch(`${base}/api/me/saved-salons/${salonId}`,{method:"PUT",headers:saveHeaders})));
    assert.ok(concurrentSaves.every((response)=>response.status===204));
    const savedByCustomer=await fetch(`${base}/api/me/saved-salons`,{headers:saveHeaders});
    assert.deepEqual((await savedByCustomer.json()).map((salon)=>salon.id),[salonId]);
    const savedByOtherCustomer=await fetch(`${base}/api/me/saved-salons`,{headers:{authorization:`Bearer ${otherCustomerToken}`}});
    assert.deepEqual(await savedByOtherCustomer.json(),[]);
    const ownerCannotSave=await fetch(`${base}/api/me/saved-salons/${salonId}`,{method:"PUT",headers:{authorization:`Bearer ${ownerToken}`}});
    assert.equal(ownerCannotSave.status,403);
    const deletedSavedSalon=await fetch(`${base}/api/me/saved-salons/${salonId}`,{method:"DELETE",headers:saveHeaders});
    assert.equal(deletedSavedSalon.status,204);
    assert.deepEqual(await (await fetch(`${base}/api/me/saved-salons`,{headers:saveHeaders})).json(),[]);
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
    const adminToken=await devLogin("+19990000023","super_admin");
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
    const guestAppointmentResponse=await fetch(`${base}/api/engine/appointments`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({
        salonId,branchId,barberId,serviceId,customer:"Phone Booking Guest",startAt:"2032-01-04T10:00:00Z",
      }),
    });
    assert.equal(guestAppointmentResponse.status,201);
    const guestAppointment=await guestAppointmentResponse.json();
    assert.equal(guestAppointment.branchId,branchId);
    const guestVisit=await pool.query("SELECT channel,customer_id,assigned_barber_id FROM visits WHERE appointment_id=$1",[guestAppointment.id]);
    assert.equal(guestVisit.rows[0].channel,"appointment");
    assert.equal(guestVisit.rows[0].customer_id,null);
    assert.equal(guestVisit.rows[0].assigned_barber_id,barberId);
    const guestAudit=await pool.query("SELECT actor_id FROM audit_logs WHERE resource_id=$1 AND action='appointment_created'",[guestAppointment.id]);
    assert.equal(guestAudit.rows[0].actor_id,(await fetch(`${base}/api/auth/me`,{headers:{authorization:`Bearer ${ownerToken}`}}).then((response)=>response.json())).id);
    const foreignGuestAppointment=await fetch(`${base}/api/engine/appointments`,{
      method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({salonId:otherSalonId,serviceId,customer:"Foreign guest",startAt:"2032-01-06T10:00:00Z"}),
    });
    assert.equal(foreignGuestAppointment.status,403);
    const conflictingPeriods=Array.from({length:7},(_unused,weekday)=>({weekday,startsAt:"09:00",endsAt:"10:00"}));
    const rejectedSchedule=await fetch(`${base}/api/engine/barbers/${barberId}/schedule`,{
      method:"PUT",headers:{"content-type":"application/json",authorization:`Bearer ${ownerToken}`},
      body:JSON.stringify({schedules:conflictingPeriods}),
    });
    assert.equal(rejectedSchedule.status,409);
    const persistedPeriods=await fetch(`${base}/api/engine/barbers/${barberId}/schedule`,{headers:{authorization:`Bearer ${ownerToken}`}}).then((response)=>response.json());
    assert.equal(persistedPeriods.length,7);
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

    const refreshLogin=await adminSession(pool,base,"+19990000019");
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
    await routeTest.test("combo appointments persist discounts, Bookings and branch queue tokens", async () => {
      const repoTick=now=>repositories.transaction(db=>reconcileSalon(db,salonId,now));
      const extra = crypto.randomUUID();
      const serviceIds = [serviceId, extra];
      await pool.query("INSERT INTO services(id,salon_id,branch_id,name,duration_minutes,price_inr) VALUES($1,$2,$3,'Trim',15,150)", [extra,salonId,branchId]);
      await pool.query("INSERT INTO barber_services(barber_id,service_id) VALUES($1,$2)", [barberId,extra]);
      const {rows:[offer]} = await pool.query(
        "INSERT INTO offers(salon_id,branch_id,name,category,service_ids,offer_price_inr) VALUES($1,$2,'Cut combo','Hair',$3,350) RETURNING id",
        [salonId,branchId,serviceIds]);
      const headers = token => ({authorization:"Bearer "+token, "content-type":"application/json"});
      const read = async (url,token) => {
        const response = await fetch(base+url,{headers:headers(token)});
        assert.equal(response.status,200);
        return response.json();
      };
      const checkBooking = async (id,token) => {
        const {rows} = await pool.query(
          `SELECT a.offer_id,a.offer_price_inr,a.offer_snapshot,v.id,v.token_number,v.offer_id AS visit_offer,
                  v.offer_price_inr AS visit_price,v.offer_snapshot AS visit_snapshot
           FROM appointments a JOIN visits v ON v.appointment_id=a.id JOIN queue_entries q ON q.visit_id=v.id WHERE a.id=$1`,[id]);
        assert.equal(rows.length,1);
        const row = rows[0];
        assert.equal(row.offer_id,offer.id);
        assert.equal(row.visit_offer,offer.id);
        assert.equal(Number(row.offer_price_inr),350);
        assert.equal(row.visit_price,row.offer_price_inr);
        assert.deepEqual(row.visit_snapshot,row.offer_snapshot);
        assert.equal(row.offer_snapshot.regularPriceInr,450);
        assert.equal(row.offer_snapshot.offerPriceInr,350);
        assert.ok(row.token_number>0);
        assert.ok((await read("/api/appointments",token)).some(a=>a.id===id));
        assert.ok((await read("/api/engine/salons/"+salonId+"/queue?branchId="+branchId,ownerToken)).some(v=>v.id===row.id));
      };
      const booking = {salonId,branchId,barberId,serviceIds,customer:"Combo customer",startAt:"2032-02-02T10:00:00Z"};
      const token = await devLogin("+19990000601","customer");
      const book = body => fetch(base+"/api/appointments",{method:"POST",headers:headers(token),body:JSON.stringify(body)});
      const combo = {...booking,offerId:offer.id,offerPriceInr:1};
      assert.equal((await book({...combo,serviceIds:[extra]})).status,409);
      await pool.query("UPDATE offers SET offer_price_inr=450 WHERE id=$1",[offer.id]);
      assert.equal((await book(combo)).status,409);
      await pool.query("UPDATE offers SET offer_price_inr=350 WHERE id=$1",[offer.id]);
      const attempts = await Promise.all([book(combo),book(combo)]);
      assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
      const appointment = await attempts.find(r=>r.status===201).json();
      await checkBooking(appointment.id,token);
      const {rows:[linked]}=await pool.query("SELECT id FROM visits WHERE appointment_id=$1",[appointment.id]);
      const arrival=(auth,kind)=>fetch(base+"/api/engine/visits/"+linked.id+"/arrival",{
        method:"POST",headers:headers(auth),body:JSON.stringify({kind}),
      });
      assert.equal((await arrival(customerToken,"late")).status,403);
      assert.equal((await arrival(token,"extend")).status,403);
      assert.equal((await arrival(token,"late")).status,200);
      assert.equal((await arrival(ownerToken,"extend")).status,200);
      assert.equal((await arrival(ownerToken,"extend")).status,409);
      const normal = await fetch(base+"/api/appointments",{
        method:"POST",headers:headers(await devLogin("+19990000602","customer")),
        body:JSON.stringify({...booking,startAt:"2032-02-03T10:00:00Z"}),
      });
      assert.equal(normal.status,201);
      assert.equal((await normal.json()).offerId,null);

      await pool.query("INSERT INTO salon_payment_settings(salon_id,online_payments_enabled,advance_type,advance_value) VALUES($1,true,'percent',25)",[salonId]);
      await pool.query("INSERT INTO salon_payment_accounts(salon_id,provider_account_id,verification_status,settlement_eligible) VALUES($1,'acc_fixture','verified',true)",[salonId]);
      for (const advance of [false,true]) {
        await pool.query("UPDATE salon_payment_settings SET advance_required=$2 WHERE salon_id=$1",[salonId,advance]);
        const buyer = await devLogin(advance?"+19990000603":"+19990000604","customer");
        const customerId = (await read("/api/auth/me",buyer)).id;
        const input = {...booking,customerId,offerId:offer.id,idempotencyKey:crypto.randomUUID(),
          startAt:advance?"2032-02-04T10:00:00Z":"2032-02-05T10:00:00Z"};
        const keySecret = crypto.randomBytes(32).toString("hex");
        let orders = 0;
        const razorpay = {
          orders:{create:async () => {
            orders++;
            return {id:"order_"+crypto.randomBytes(7).toString("hex")};
          }},
          payments:{
            fetch:async id=>({id,order_id:order.orderId,status:"captured",captured:true,currency:"INR",amount:order.amount}),
            transfer:async ()=>({id:"trf_"+crypto.randomBytes(7).toString("hex"),status:"processed"}),
          },
        };
        const payments = createPaymentService({pool,appointments:repositories.appointments,razorpay,
          config:{enabled:true,customerOnlinePaymentsEnabled:true,razorpayRouteEnabled:true,keyId:"rzp_test_fixture",keySecret}});
        const quote = await payments.bookingQuote(input, {advance_required:advance,advance_type:"percent",advance_value:25});
        assert.equal(quote.totalPaise,35000n);
        assert.equal(quote.amountPaise,advance?8750n:35000n);
        if (!advance) {
          await assert.rejects(payments.createBookingOrder({...input,paymentOption:"advance"}),/Advance unavailable/);
          await pool.query("UPDATE salon_payment_settings SET advance_required=true WHERE salon_id=$1",[salonId]);
        }
        input.paymentOption = advance ? "advance" : "online";
        const order = await payments.createBookingOrder(input);
        assert.equal(order.amount,advance?8750:35000);
        assert.equal(order.remainingAmount,advance?26250:0);
        assert.equal((await payments.createBookingOrder(input)).id,order.id);
        await assert.rejects(payments.createBookingOrder({...input,idempotencyKey:crypto.randomUUID()}),{status:409});
        const duplicate = await fetch(base+"/api/appointments",{
          method:"POST",headers:headers(buyer),body:JSON.stringify({...combo,startAt:"2032-02-06T10:00:00Z"}),
        });
        assert.equal(duplicate.status,409);
        assert.equal((await pool.query("SELECT id FROM payment_attempts WHERE customer_id=$1",[customerId])).rowCount,1);
        assert.equal(orders,1);
        const paymentId = "pay_"+crypto.randomBytes(7).toString("hex");
        const signature = crypto.createHmac("sha256",keySecret).update(order.orderId+"|"+paymentId).digest("hex");
        const proof = {customerId,attemptId:order.id,orderId:order.orderId,paymentId,signature};
        assert.equal((await payments.verifyPayment(proof)).status,"captured");
        await payments.verifyPayment(proof);
        await checkBooking(order.appointmentId,buyer);
        if (advance) {
          const before=await pool.query("SELECT * FROM payment_attempts WHERE id=$1",[order.id]);
          await repoTick(new Date(Date.parse(input.startAt)+11*60000));
          await repoTick(new Date("2032-02-06T10:00:00Z"));
          const {rows:[closed]}=await pool.query(`SELECT a.status,v.status visit_status,v.offer_snapshot
            FROM appointments a JOIN visits v ON v.appointment_id=a.id WHERE a.id=$1`,[order.appointmentId]);
          assert.equal(closed.status,"no_show");
          assert.equal(closed.visit_status,"no_show");
          assert.equal(closed.offer_snapshot.offerPriceInr,350);
          assert.deepEqual((await pool.query("SELECT * FROM payment_attempts WHERE id=$1",[order.id])).rows,before.rows);
        }
        const {rows:[visit]} = await pool.query("UPDATE visits SET status='completed' WHERE appointment_id=$1 RETURNING id",[order.appointmentId]);
        const collect = amount => fetch(base+"/api/engine/visits/"+visit.id+"/payment",{
          method:"POST",headers:headers(ownerToken),body:JSON.stringify({amount,method:"upi"}),
        }).then(r=>r.status);
        assert.equal(await collect(350),409);
        if (advance) assert.deepEqual((await Promise.all([collect(262.50),collect(262.50)])).sort(),[201,409]);
        const unpaid=await payments.createBookingOrder({...input,startAt:"2032-02-10T10:00:00Z",idempotencyKey:crypto.randomUUID()});
        if (advance) {
          await pool.query("UPDATE payment_attempts SET expires_at=now()-interval '1 minute' WHERE id=$1",[unpaid.id]);
          await payments.expireReservations();
        } else {
          assert.equal((await payments.cancelPaymentAttempt({attemptId:unpaid.id,customerId})).cancelled,true);
        }
        const unpaidState=await pool.query(`SELECT a.status,(SELECT count(*) FROM visits WHERE appointment_id=a.id)::int visits
          FROM appointments a WHERE a.id=$1`,[unpaid.appointmentId]);
        assert.deepEqual(unpaidState.rows,[{status:"cancelled",visits:0}]);
      }
    });
  });

  const assignmentAt = "2030-01-02T10:00:00Z";
  await t.test("assignment protects the full walk-in and configured lead time",async()=>{
    const walkStart = "2030-01-02T10:15:00Z"; // 45 minutes before the next reserved slot.
    const booking=await repositories.appointments.create({salonId,barberId,customer:"Reserved",serviceId,startAt:"2030-01-02T11:00:00Z"});
    const walk=await scheduling.createVisit({salonId,customer:"Counter guest",serviceIds:[serviceId]});
    await pool.query("INSERT INTO salon_policies(salon_id,policy) VALUES($1,$2) ON CONFLICT(salon_id) DO UPDATE SET policy=excluded.policy",[salonId,{appointmentProtectedMinutes:20}]);
    await assert.rejects(scheduling.assignBarber(walk.id,barberId,null,walkStart),/protected/);
    await assert.rejects(scheduling.assignBarber(walk.id,barberId,null,"2030-01-02T10:35:00Z"),/protected/);
    const alternate=crypto.randomUUID();
    await pool.query("INSERT INTO barbers(id,salon_id,branch_id,name) VALUES($1,$2,$3,'Alternate')",[alternate,salonId,branchId]);
    await pool.query("INSERT INTO barber_schedules(barber_id,weekday,starts_at,ends_at) SELECT $1,weekday,starts_at,ends_at FROM barber_schedules WHERE barber_id=$2",[alternate,barberId]);
    const guest=await scheduling.createVisit({salonId,customer:"Walk-in without phone",serviceIds:[serviceId]});
    await scheduling.assignBarber(guest.id,alternate,null,walkStart);
    await scheduling.extendVisit(guest.id,45);
    await assert.rejects(scheduling.assignBarber(walk.id,alternate,null,"2030-01-02T11:15:00Z"),/active assignment/);
    await scheduling.setVisitStatus(guest.id,"completed");
    await scheduling.assignBarber(walk.id,barberId,null,"2030-01-02T10:05:00Z");
    const unsupported=crypto.randomUUID();
    await pool.query("INSERT INTO services(id,salon_id,branch_id,name,duration_minutes,price_inr) VALUES($1,$2,$3,'Unsupported',15,120)",[unsupported,salonId,branchId]);
    await assert.rejects(repositories.visits.addServices(walk.id,[unsupported]),{status:400});
    await assert.rejects(scheduling.markOnTheWay(walk.id),{status:409});
    await scheduling.setVisitStatus(walk.id,"completed");
    const linked=await pool.query("SELECT id FROM visits WHERE appointment_id=$1",[booking.id]);
    const late=await scheduling.checkIn(linked.rows[0].id,null,"2030-01-02T11:30:00Z");
    assert.equal(late.arrival_classification,"late");
    await repositories.appointments.setStatus(booking.id,"cancelled");
  });
  const first = await scheduling.assignBarber(visitA, barberId, null, assignmentAt);
  await assert.rejects(scheduling.assignBarber(visitB, barberId, null, assignmentAt), /active assignment/);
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

  await t.test("appointment rescheduling updates its linked visit atomically",async()=>{
    const appointment=await repositories.appointments.create({
      salonId,barberId,customer:"Rescheduled",serviceId,startAt:"2030-01-04T10:00:00Z"
    });
    const moved=await repositories.appointments.reschedule(appointment.id,{
      startAt:"2030-01-04T11:00:00Z",
    });
    assert.equal(new Date(moved.starts_at).toISOString(),"2030-01-04T11:00:00.000Z");
    const linked=await pool.query("SELECT appointment_at,assigned_barber_id FROM visits WHERE appointment_id=$1",[appointment.id]);
    assert.equal(new Date(linked.rows[0].appointment_at).toISOString(),"2030-01-04T11:00:00.000Z");
    assert.equal(linked.rows[0].assigned_barber_id,barberId);
    await pool.query("UPDATE visits SET status='checked_in',physical_checked_in=true WHERE appointment_id=$1",[appointment.id]);
    await assert.rejects(repositories.appointments.reschedule(appointment.id,{startAt:"2030-01-04T12:00:00Z"}),/arrived or active visit/);
  });

  await t.test("PostgreSQL check-in records early arrival without treating On The Way as arrival",async()=>{
    const visit=await scheduling.createVisit({
      salonId,customer:"Early Customer",channel:"appointment",serviceIds:[serviceId],
      status:"requested",physicalCheckedIn:false,appointmentAt:"2030-01-05T10:00:00Z",
    });
    const onTheWay=await scheduling.markOnTheWay(visit.id);
    assert.equal(onTheWay.physical_checked_in,false);
    const checkedIn=await scheduling.checkIn(visit.id,null,"2030-01-05T09:30:00Z");
    assert.equal(checkedIn.physical_checked_in,true);
    assert.equal(checkedIn.arrival_classification,"early");
    await assert.rejects(scheduling.markOnTheWay(visit.id),{status:409});
    await assert.rejects(repositories.visits.addServices(visit.id,[otherBranchServiceId]),{status:400});
  });

  await t.test("concurrent appointment requests for same barber/time have one winner",async()=>{
    await scheduling.setVisitStatus(visitA,"completed");
    const requests=await Promise.allSettled(["One","Two"].map((customer)=>repositories.appointments.create({
      salonId,barberId,customer,serviceId,startAt:"2030-01-03T10:00:00Z"
    })));
    assert.equal(requests.filter((entry)=>entry.status==="fulfilled").length,1);
    assert.equal(requests.filter((entry)=>entry.status==="rejected").length,1);
    assert.match(requests.find((entry)=>entry.status==="rejected").reason.message,/slot is unavailable/);
  });

  await t.test("visit creation serializes duplicate customers and inserts queue atomically",async()=>{
    const visit=await scheduling.createVisit({salonId,customer:"Queue Customer",channel:"qr",serviceIds:[serviceId],status:"checked_in",physicalCheckedIn:true});
    assert.ok(visit.id);
    assert.equal((await pool.query("SELECT 1 FROM queue_entries WHERE visit_id=$1",[visit.id])).rowCount,1);
    await assert.rejects(scheduling.createVisit({salonId,customer:"Queue Customer",channel:"walk_in",serviceIds:[serviceId]}),/active visit/);
    await scheduling.setVisitStatus(visit.id,"completed");
    await assert.rejects(scheduling.setVisitStatus(visit.id,"waiting"),{status:409});
    await assert.rejects(repositories.visits.addServices(visit.id,[serviceId]),{status:409});
    assert.equal((await pool.query("SELECT 1 FROM queue_entries WHERE visit_id=$1",[visit.id])).rowCount,0);
  });

  await t.test("simultaneous barber assignments serialize across connections",async()=>{
    const second=await scheduling.createVisit({salonId,customer:"Assign A",serviceIds:[serviceId]});
    const third=await scheduling.createVisit({salonId,customer:"Assign B",serviceIds:[serviceId]});
    const assignments=await Promise.allSettled([
      scheduling.assignBarber(second.id,barberId,null,assignmentAt),
      scheduling.assignBarber(third.id,barberId,null,assignmentAt)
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
