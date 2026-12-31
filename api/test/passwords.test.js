import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import {createAuthService} from "../auth.js";
import {assertDisposableTestDatabase} from "../config.js";
import {validatePassword} from "../passwords.js";

const url=process.env.TRIMTIME_PG_TEST_URL;
const pass="Glacier wind through three pines";
const replacement="Silver hills above the ocean";
const fields=password=>({password,confirmPassword:password});
const rejected=status=>error=>error.status===status;

test("password policy accepts six-character passwords and rejects shorter or compromised passwords",()=>{
  validatePassword("R!ver8","R!ver8");
  validatePassword(pass.repeat(7),pass.repeat(7));
  for(const value of ["R!ver","Password123456789","123456789012345678","abcabcabcabcabcabc"])
    assert.throws(()=>validatePassword(value,value));
  assert.throws(()=>validatePassword(pass,replacement));
});

test("password credentials, OTP grants, session revocation and role preservation",{skip:!url},async t=>{
  assertDisposableTestDatabase(url);
  const pool=new pg.Pool({connectionString:url});
  t.after(()=>pool.end());
  const code="174628", ip=crypto.randomUUID();
  const auth=createAuthService({pool,secret:crypto.randomBytes(32),production:false,devAuth:false,
    provider:"isolated-test",testCode:code,fetchImplementation:()=>assert.fail("Unexpected delivery")});
  const number=()=>"+919"+crypto.randomInt(100000000,1000000000);
  const phone=number(),email=ip+"@example.test";
  const start=async(mode,mobile=phone)=>({mode,...await auth.requestOtp(mobile,ip,null,null,{mode})});
  const register=async(mobile,address)=>auth.verifyOtp(mobile,code,{...await start("register",mobile),email:address,displayName:"Test",termsAccepted:true,...fields(pass)});
  const login=(password,address=email)=>auth.password("login",{password,email:address},ip);
  const initial=await register(phone,email.toUpperCase());
  const id=initial.user.id;
  assert.equal(initial.user.email,email);
  assert.equal(initial.user.role,"customer");
  assert.equal((await pool.query("SELECT 1 FROM verified_email_logins WHERE user_id=$1",[id])).rowCount,0);
  const hash=(await pool.query("SELECT digest FROM password_credentials WHERE user_id=$1",[id])).rows[0].digest;
  assert.match(hash,/^\$argon2id\$/);
  assert.ok(!JSON.stringify(initial).includes(hash));
  await assert.rejects(register(phone,"second-"+email),{status:409,nextStep:"login"});
  const other=number();
  await assert.rejects(register(other,email),e=>e.status===409&&!e.nextStep);
  assert.equal((await pool.query("SELECT 1 FROM users WHERE phone=$1",[other])).rowCount,0);
  const count=async()=> (await pool.query("SELECT count(*) FROM otp_verifications WHERE phone=$1",[phone])).rows[0].count;
  const before=await count();
  const session=await login(pass," "+email.toUpperCase()+" ");
  assert.equal(before,await count());
  assert.equal(session.user.id,id);
  const failures=await Promise.all([login("wrong"),login("wrong","missing-"+email)].map(p=>p.catch(e=>e.message)));
  assert.equal(failures[0],failures[1]);
  const challenge=await start("reset");
  await assert.rejects(auth.verifyOtp(phone,"000000",challenge),rejected(401));
  await assert.rejects(auth.verifyOtp(phone,code,{...challenge,mode:"signin"}),rejected(401));
  await pool.query("UPDATE otp_verifications SET expires_at=now()-interval '1 second' WHERE id=$1",[challenge.challengeId]);
  await assert.rejects(auth.verifyOtp(phone,code,challenge),rejected(401));
  const recover=async()=>auth.verifyOtp(phone,code,await start("reset"));
  const reset=grant=>auth.password("reset-password",{grant,...fields(replacement)},ip);
  const expired=await recover();
  await pool.query("UPDATE password_grants SET expires_at=now()-interval '1 second' WHERE user_id=$1",[id]);
  await assert.rejects(reset(expired.grant),rejected(400));
  const proof=await recover();
  assert.ok(!proof.token&&!proof.user);
  await assert.rejects(auth.password("setup-password",{...proof,email,...fields(pass)},ip),rejected(400));
  const results=await Promise.allSettled([reset(proof.grant),reset(proof.grant)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  await assert.rejects(reset(proof.grant),rejected(400));
  await assert.rejects(auth.authenticate(session.token),rejected(401));
  await assert.rejects(auth.refresh(initial.refreshToken),rejected(401));
  await assert.rejects(login(pass),rejected(401));
  const active=await login(replacement), second=await login(replacement);
  const actor=await auth.authenticate(active.token);
  const change=currentPassword=>auth.password("change-password",{currentPassword,...fields(pass)},ip,actor);
  await assert.rejects(change("bad"),rejected(400));
  await change(replacement);
  await auth.authenticate(active.token);
  await assert.rejects(auth.authenticate(second.token),rejected(401));
  const salon=crypto.randomUUID();
  await pool.query("INSERT INTO salons(id,name) VALUES($1,'Password QA')",[salon]);
  for(const role of ["customer","owner","barber","super_admin"]){
    const mobile=number(),userId=crypto.randomUUID();
    await pool.query("INSERT INTO users(id,phone,role) VALUES($1,$2,$3)",[userId,mobile,role]);
    if(role==="super_admin"){await assert.rejects(auth.verifyOtp(mobile,code,await start("setup",mobile)),rejected(403));continue;}
    const staff=["owner","barber"].includes(role);
    if(staff)await pool.query("INSERT INTO salon_members(salon_id,user_id,role) VALUES($1,$2,$3)",[salon,userId,role]);
    if(role==="customer"){
      await pool.query("INSERT INTO customer_profiles(user_id,phone) VALUES($1,$2)",[userId,mobile]);
      const registration={...await start("register",mobile),email:role+email,displayName:"Existing",termsAccepted:true,...fields(pass)};
      assert.equal(registration.nextStep,undefined);
      await assert.rejects(auth.verifyOtp(mobile,"000000",registration),e=>e.status===401&&!e.nextStep);
      await assert.rejects(auth.verifyOtp(mobile,code,registration),{status:409,nextStep:"setup"});
      await assert.rejects(auth.verifyOtp(mobile,code,registration),rejected(401));
      assert.equal((await pool.query("SELECT 1 FROM otp_verifications WHERE id=$1 AND consumed_at IS NOT NULL",[registration.challengeId])).rowCount,1);
      for(const table of ["password_grants","password_credentials","auth_sessions"])
        assert.equal((await pool.query("SELECT 1 FROM "+table+" WHERE user_id=$1",[userId])).rowCount,0);
      assert.equal((await pool.query("SELECT id FROM users WHERE phone=$1",[mobile])).rows[0].id,userId);
    }
    const setup=await auth.verifyOtp(mobile,code,await start("setup",mobile));
    const body={...setup,email:role+email,...fields(pass)};
    if(role==="customer"){
      const separate=crypto.randomUUID(), address="separate-"+email;
      await pool.query("INSERT INTO users(id,email,role) VALUES($1,$2,'customer')",[separate,address]);
      await pool.query("INSERT INTO verified_email_logins(user_id,email) VALUES($1,$2)",[separate,address]);
      await assert.rejects(auth.password("setup-password",{...body,email:address.toUpperCase()},ip),
        {status:409,authReason:"verified_email_conflict"});
      await assert.rejects(auth.password("setup-password",{...body,email},ip),
        {status:409,authReason:"credential_email_conflict"});
      assert.equal((await pool.query("SELECT user_id FROM verified_email_logins WHERE email=$1",[address])).rows[0].user_id,separate);
      assert.equal((await pool.query("SELECT 1 FROM users WHERE id=$1 AND email IS NULL",[userId])).rowCount,1);
      assert.equal((await pool.query("SELECT 1 FROM password_credentials WHERE user_id=ANY($1)",[[userId,separate]])).rowCount,0);
      assert.equal((await pool.query("SELECT 1 FROM password_grants WHERE user_id=$1 AND purpose='setup'",[userId])).rowCount,1);
    }
    await auth.password("setup-password",body,ip);
    await assert.rejects(auth.password("setup-password",body,ip),rejected(400));
    const account=(await login(pass,body.email)).user;
    assert.equal(account.id,userId);
    assert.equal(account.role,role);
    if(staff)assert.equal((await pool.query("SELECT role FROM salon_members WHERE user_id=$1 AND salon_id=$2",[userId,salon])).rows[0].role,role);
  }
  for(let i=0;i<10;i++)await assert.rejects(login("wrong","rate-"+email),rejected(401));
  await assert.rejects(login("wrong","rate-"+email),rejected(429));
  for(let i=0;i<10;i++)await assert.rejects(reset("invalid"),rejected(400));
  await assert.rejects(reset("invalid"),rejected(429));
});
