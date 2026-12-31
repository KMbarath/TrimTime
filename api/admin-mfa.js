import crypto from "node:crypto";
import argon2 from "argon2";
import {Secret,TOTP} from "otpauth";
import {AuthError} from "./errors.js";
import {normalizeEmail} from "./email-login.js";
import {validatePassword,passwordOptions} from "./passwords.js";

const digest=value=>crypto.createHash("sha256").update(value).digest("hex");
const random=()=>crypto.randomBytes(32).toString("base64url");
const denied=()=>new AuthError("Verification failed or expired. Check your details and try again.",401);
const otp=secret=>new TOTP({issuer:"BYS",label:"Super Admin",secret,algorithm:"SHA1",digits:6,period:30});

function seal(key,id,secret){
  const nonce=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv("aes-256-gcm",key,nonce);
  cipher.setAAD(Buffer.from(id));
  const bytes=Buffer.concat([cipher.update(secret.base32,"ascii"),cipher.final()]);
  return Buffer.concat([nonce,cipher.getAuthTag(),bytes]);
}
function unseal(key,id,bytes){
  const cipher=crypto.createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(bytes.subarray(12,28));
  return Secret.fromBase32(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString("ascii"));
}

export function adminAuth(pool,keyText,budget,issue){
  const key=Buffer.from(keyText||"","base64");
  let dummy;
  async function audit(db,id,event){
    await db.query("INSERT INTO audit_logs(id,actor_id,action,resource_type) VALUES(gen_random_uuid(),$1,$2,'admin_auth')",[id,event]);
  }
  return async function handle(action,body,ip){
    if(!pool||key.length!==32||key.toString("base64")!==keyText)throw new AuthError("Administrator login unavailable.",503);
    const login=action==="admin-login", reset=action==="admin-recover";
    const email=login||reset?normalizeEmail(body.email):null;
    const ticket=digest(typeof body.challenge==="string"?body.challenge:"");
    try{await budget(ip,action,email||ticket);}
    catch(e){if(e.status===429)console.warn("Admin authentication rate limited",{action});throw e;}
    const {rows:[candidate]}=await pool.query(`SELECT u.id,c.digest FROM users u JOIN password_credentials c ON c.user_id=u.id
      JOIN admin_mfa m ON m.user_id=u.id WHERE u.role='super_admin' AND u.status='active' AND ${email?"c.email":"m.challenge_digest"}=$1`,[email||ticket]);
    if(login){
      dummy??=argon2.hash(random(),passwordOptions);
      const valid=await argon2.verify(candidate?.digest||await dummy,typeof body.password==="string"&&body.password.length<=512?body.password:"");
      if(!valid||!candidate){
        await audit(pool,null,"admin.login_denied");
        throw denied();
      }
    }
    if(reset){
      validatePassword(body.password,body.confirmPassword);
      if(body.password.length<14)throw new AuthError("Use at least 14 characters.",400);
    }
    if(!candidate){await audit(pool,null,"admin.verification_denied");throw denied();}
    const db=await pool.connect();
    let committed=false;
    try{
      await db.query("BEGIN");
      const id=candidate.id;
      const {rows:[user]}=await db.query("SELECT * FROM users WHERE id=$1 AND role='super_admin' AND status='active' FOR UPDATE",[id]);
      const {rows:[m]}=await db.query(`SELECT m.*,m.challenge_until>clock_timestamp() AS fresh,
        m.activation_expires_at>clock_timestamp() AS invited FROM admin_mfa m JOIN password_credentials c USING(user_id)
        WHERE m.user_id=$1 AND c.digest=$2 FOR UPDATE OF m`,[id,candidate.digest]);
      if(!user||!m)throw denied();
      let result;
      if(login){
        let sealed=m.sealed_secret, uri;
        if(!m.enrolled_at){
          if(!m.invited||typeof body.activation!=="string"||digest(body.activation)!==m.activation_digest)throw denied();
          const secret=new Secret({size:20});
          sealed=seal(key,id,secret);
          uri=otp(secret).toString();
        }
        const challenge=random();
        await db.query(`UPDATE admin_mfa SET sealed_secret=$2,challenge_digest=$3,
          challenge_until=now()+interval '5 minutes',attempts=0 WHERE user_id=$1`,[id,sealed,digest(challenge)]);
        await audit(db,id,uri?"admin.enrollment_started":"admin.password_verified");
        result={challenge,uri};
      }else{
        if(reset?!m.enrolled_at:(!m.fresh||m.challenge_digest!==ticket||m.attempts>=5||(!m.enrolled_at&&!m.invited)))throw denied();
        const timestamp=Date.now();
        const delta=typeof body.code==="string"&&/^\d{6}$/.test(body.code)
          ?otp(unseal(key,id,m.sealed_secret)).validate({token:body.code,timestamp,window:1}):null;
        const counter=Math.floor(timestamp/30000)+delta;
        const recovery=digest(typeof body.recovery==="string"?body.recovery.trim().toLowerCase():"");
        if(delta===null||counter<=Number(m.last_counter)||(reset&&!m.recovery_hashes.includes(recovery))){
          if(!reset)await db.query("UPDATE admin_mfa SET attempts=attempts+1 WHERE user_id=$1",[id]);
          await audit(db,id,reset?"admin.recovery_denied":"admin.factor_denied");
          await db.query("COMMIT");
          committed=true;
          throw denied();
        }
        const codes=m.enrolled_at?undefined:Array.from({length:8},()=>crypto.randomBytes(16).toString("hex"));
        const hashes=codes?codes.map(digest):reset?m.recovery_hashes.filter(h=>h!==recovery):m.recovery_hashes;
        await db.query(`UPDATE admin_mfa SET enrolled_at=coalesce(enrolled_at,now()),last_counter=$2,
          challenge_digest=NULL,challenge_until=NULL,activation_digest=NULL,activation_expires_at=NULL,
          recovery_hashes=$3,attempts=0 WHERE user_id=$1`,[id,counter,hashes]);
        if(reset||codes){
          await db.query("DELETE FROM password_grants WHERE user_id=$1",[id]);
          await db.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",[id]);
        }
        if(reset){
          await db.query("UPDATE password_credentials SET digest=$2 WHERE user_id=$1",[id,await argon2.hash(body.password,passwordOptions)]);
          result={ok:true};
        }else result={...await issue(db,user),codes};
        await audit(db,id,reset?"admin.password_recovered":codes?"admin.enrolled":"admin.signed_in");
      }
      await db.query("COMMIT");
      return result;
    }catch(e){
      if(committed)throw e;
      await db.query("ROLLBACK");
      if(e instanceof AuthError)await audit(db,null,"admin.verification_denied");
      throw e;
    }finally{db.release();}
  };
}
