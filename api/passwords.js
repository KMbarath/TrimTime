import {dictionary} from "@zxcvbn-ts/language-common";
import crypto from "node:crypto";
import argon2 from "argon2";
import { AuthError } from "./errors.js";
import { normalizeEmail } from "./email-login.js";

export const passwordOptions = {type:argon2.argon2id, memoryCost:65536, timeCost:3, parallelism:1};
const digest = token => crypto.createHash("sha256").update(token).digest("hex");
const invalid = () => Object.assign(new AuthError("Invalid or expired verification. Please start again.",400),{authReason:"verification_invalid"});
const conflict = (authReason="account_conflict") => Object.assign(
  new AuthError("These details can’t be used. Try a different email or sign in with your original method.",409),
  {authReason});
const collisions=new Map([
  ["users_phone_key","mobile_conflict"],
  ["users_email_key","profile_email_conflict"],
  ["password_credentials_email_key","credential_email_conflict"],
  ["password_credentials_pkey","credentials_exist"],
]);
// Offline blocklist. No password material is sent to a third party.
const blocked=new Set(dictionary.passwords);
let dummy;

export function validatePassword(password, confirmPassword) {
  if(typeof password!=="string" || [...password].length<6 || password.length>512)
    throw new AuthError("Use 6–512 characters.",400);
  if(password!==confirmPassword) throw new AuthError("Passwords do not match.",400);
  const simple=password.toLowerCase().replace(/[0@!3$]/g,c=>({"0":"o","@":"a","!":"i","3":"e","$":"s"})[c]).replace(/[^a-z0-9]/g,"");
  if(blocked.has(password.toLowerCase()) || blocked.has(simple) || /^(password|qwerty|letmein|iloveyou|welcome|admin|abc123|changeme|trustnoone|football|monkey|dragon|sunshine|princess|passw[o0]rd|p[a@]ssw[o0]rd|bookyoursaloon|correcthorsebatterystaple)/.test(simple)
    || /^(.)\1+$|^(.{1,10})\2+.{0,3}$|^\d+$|^\s+$/su.test(password))
    throw new AuthError("Choose a less common passphrase.",400);
}

export function passwords(pool, secret, createSession) {
  async function budget(ip, purpose, identity) {
    if(!pool) throw new AuthError("Password authentication requires PostgreSQL.",503);
    for(const [value,limit] of [["ip:"+ip,40],["account:"+identity,10]]){
      const bucket=crypto.createHmac("sha256",secret).update(purpose+":"+value).digest("hex");
      const result=await pool.query(`INSERT INTO password_limits VALUES($1,1,now()+interval '15 minutes')
        ON CONFLICT(bucket) DO UPDATE SET
          hits=CASE WHEN password_limits.until_at<=now() THEN 1 ELSE password_limits.hits+1 END,
          until_at=CASE WHEN password_limits.until_at<=now() THEN excluded.until_at ELSE password_limits.until_at END
        RETURNING hits`,[bucket]);
      if(result.rows[0].hits>limit)throw new AuthError("Too many attempts. Try again later.",429);
    }
    if(crypto.randomInt(64)===0)await pool.query("DELETE FROM password_limits WHERE until_at<now()");
  }

  async function transaction(fn){
    const db=await pool.connect();
    try{
      await db.query("BEGIN");
      const value=await fn(db);
      await db.query("COMMIT");
      return value;
    }catch(error){
      await db.query("ROLLBACK");
      if(error.code==="23505" && collisions.has(error.constraint))throw conflict(collisions.get(error.constraint));
      throw error;
    }finally{db.release()}
  }

  async function attach(db,user,email,hash){
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",[email]);
    const {rows:[state]}=await db.query(`SELECT
      EXISTS(SELECT FROM password_credentials WHERE user_id=$2) AS configured,
      EXISTS(SELECT FROM verified_email_logins WHERE user_id=$2 AND email<>$1) AS mismatch,
      EXISTS(SELECT FROM verified_email_logins WHERE email=$1 AND user_id<>$2) AS verified,
      EXISTS(SELECT FROM password_credentials WHERE email=$1 AND user_id<>$2) AS credential,
      EXISTS(SELECT FROM users WHERE lower(btrim(email))=$1 AND id<>$2) AS profile`,[email,user.id]);
    if(state.configured)throw conflict("credentials_exist");
    if(state.mismatch)throw Object.assign(new AuthError("Use the email already verified for this account, or continue with mobile sign-in.",409),{authReason:"verified_email_mismatch"});
    if(state.verified)throw conflict("verified_email_conflict");
    if(state.credential)throw conflict("credential_email_conflict");
    if(state.profile)throw conflict("profile_email_conflict");
    await db.query("INSERT INTO password_credentials(user_id,email,digest) VALUES($1,$2,$3)",[user.id,email,hash]);
    await db.query("UPDATE users SET email=$2 WHERE id=$1",[user.id,email]);
    user.email=email;
  }

  async function verified(db,mode,user,fields){
    if(user?.role==="super_admin")return {error:invalid()};
    const existing=user && (await db.query("SELECT 1 FROM password_credentials WHERE user_id=$1",[user.id])).rowCount;
    if(mode==="register"){
      // Only reached after verified mobile ownership. Registration must never
      // issue a setup/reset grant or attach credentials to an existing user.
      if(user){
        if(user.status!=="active")return {error:conflict()};
        const error=new AuthError(existing
          ?"This mobile number already has an account. Sign in or use Forgot password."
          :"This mobile number already has an account. Sign in with mobile OTP.",409);
        error.nextStep=existing?"login":"mobile";
        error.authReason="mobile_conflict";
        return {error};
      }
      const hash=await argon2.hash(fields.password,passwordOptions);
      const email=normalizeEmail(fields.email);
      validatePassword(fields.password,fields.confirmPassword);
      await db.query("SAVEPOINT registration");
      try{
        const {rows:[created]}=await db.query("INSERT INTO users(id,phone,role,status) VALUES(gen_random_uuid(),$1,'customer','active') RETURNING *",[fields.mobile]);
        await attach(db,created,email,hash);
        await db.query("INSERT INTO customer_profiles(user_id,phone) VALUES($1,$2)",[created.id,created.phone]);
        await db.query("INSERT INTO user_profiles(user_id,display_name,metadata) VALUES($1,$2,$3)",[created.id,fields.displayName.trim(),{termsAcceptedAt:new Date().toISOString(),termsVersion:"customer-2026-12-25",privacyAccepted:true}]);
        return {result:{...await createSession(db,created),created:true}};
      }catch(e){
        if(e.status!==409 && !(e.code==="23505"&&collisions.has(e.constraint)))throw e;
        await db.query("ROLLBACK TO registration");
        return {error:e.status===409?e:conflict(collisions.get(e.constraint))};
      }
    }
    if(!user||user.status!=="active")return {error:invalid()};
    if(mode==="setup")return {result:await createSession(db,user)};
    if(mode==="reset"&&!existing)return {error:invalid()};
    const grant=crypto.randomBytes(32).toString("hex");
    await db.query(`INSERT INTO password_grants VALUES($1,$2,$3,now()+interval '5 minutes')
      ON CONFLICT(user_id,purpose) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at`,[digest(grant),user.id,mode]);
    return {result:{grant,purpose:mode}};
  }

  async function enroll(db,actor,email,fields){
    const {rows:[user]}=await db.query(`SELECT u.* FROM users u JOIN auth_sessions s ON s.user_id=u.id
      WHERE u.id=$1 AND s.id=$2 AND u.status='active' AND u.role=$3 AND u.phone IS NOT NULL
      AND s.revoked_at IS NULL AND s.expires_at>now()
      AND (SELECT min(created_at) FROM auth_sessions WHERE family_id=s.family_id)>now()-interval '15 minutes'
      FOR UPDATE OF u,s`,[actor.id,actor.sessionId,actor.role]);
    if(!user||user.role==="super_admin")return {error:new AuthError("Sign in again before adding credentials.",403)};
    await db.query("SAVEPOINT enrollment");
    try{
      validatePassword(fields.password,fields.confirmPassword);
      await attach(db,user,email,await argon2.hash(fields.password,passwordOptions));
      if(user.role==="customer")await db.query(`INSERT INTO verified_email_logins(user_id,email)
        VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING`,[user.id,email]);
      await db.query("DELETE FROM password_grants WHERE user_id=$1",[user.id]);
      await db.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL",[user.id,actor.sessionId]);
      return {result:{ok:true}};
    }catch(e){
      await db.query("ROLLBACK TO enrollment");
      if(e.status===409||e.code==="23505")return {error:Object.assign(new AuthError("That email cannot be linked. Try another address or keep signing in with mobile OTP.",409),{authReason:e.authReason||"account_conflict"})};
      if(e instanceof AuthError)return {error:e};
      throw e;
    }
  }

  async function handle(action,body,ip,actor){
    if(action==="setup-password")throw invalid();
    const login=action==="login", change=action==="change-password";
    const email=login?normalizeEmail(body.email):null;
    const grant=typeof body.grant==="string"?digest(body.grant):"";
    await budget(ip,action,login?email:change?actor.id:grant);
    if(!login)validatePassword(body.password,body.confirmPassword);
    let current;
    if(login||change){
      const password=login?body.password:body.currentPassword;
      if(typeof password!=="string"||password.length>512)throw new AuthError("Invalid credentials.",400);
      const result=await pool.query("SELECT user_id,digest FROM password_credentials WHERE "+(login?"email":"user_id")+"=$1",[login?email:actor.id]);
      current=result.rows[0];
      dummy??=argon2.hash(crypto.randomBytes(32),passwordOptions);
      const valid=await argon2.verify(current?.digest||await dummy,password);
      if(!valid||!current)throw new AuthError(login?"Invalid email or password.":"Check your current password or use mobile OTP to set up credentials.",login?401:400);
    }else{
      current=(await pool.query("SELECT user_id FROM password_grants WHERE digest=$1 AND purpose=$2 AND expires_at>now()",[grant,"reset"])).rows[0];
      if(!current)throw invalid();
    }
    const hash=login?null:await argon2.hash(body.password,passwordOptions);
    return transaction(async db=>{
      const id=current.user_id;
      const {rows:[user]}=await db.query("SELECT * FROM users WHERE id=$1 AND status='active' FOR UPDATE",[id]);
      if(!user||user.role==="super_admin")throw new AuthError("Invalid email or password.");
      if(login||change){
        if(!(await db.query("SELECT 1 FROM password_credentials WHERE user_id=$1 AND digest=$2",[id,current.digest])).rowCount)throw invalid();
        if(login)return createSession(db,user);
        if(!(await db.query("SELECT 1 FROM auth_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now()",[actor.sessionId,id])).rowCount)throw invalid();
      }else if(!(await db.query("DELETE FROM password_grants WHERE digest=$1 AND user_id=$2 AND purpose=$3 AND expires_at>clock_timestamp()",[grant,id,"reset"])).rowCount)throw invalid();
      if(!(await db.query("UPDATE password_credentials SET digest=$1 WHERE user_id=$2",[hash,id])).rowCount)throw invalid();
      await db.query("DELETE FROM password_grants WHERE user_id=$1",[id]);
      await db.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL AND id IS DISTINCT FROM $2::uuid",[id,change?actor.sessionId:null]);
      return {ok:true};
    });
  }
  return {verified,handle,budget,enroll};
}
