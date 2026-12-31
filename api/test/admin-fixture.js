import crypto from "node:crypto";
import fs from "node:fs/promises";
import {URI} from "otpauth";
import argon2 from "argon2";
import {passwordOptions} from "../passwords.js";
import {assertDisposableTestDatabase} from "../config.js";

export async function invite(pool,phone=null){
  assertDisposableTestDatabase(process.env.TRIMTIME_PG_TEST_URL);
  const id=crypto.randomUUID(),email=id+"@example.test";
  const password=crypto.randomBytes(24).toString("base64url");
  const activation=crypto.randomBytes(32).toString("base64url");
  await pool.query("INSERT INTO users(id,email,phone,role) VALUES($1,$2,$3,'super_admin')",[id,email,phone]);
  await pool.query("INSERT INTO password_credentials(user_id,email,digest) VALUES($1,$2,$3)",[id,email,await argon2.hash(password,passwordOptions)]);
  await pool.query("INSERT INTO admin_mfa(user_id,activation_digest,activation_expires_at) VALUES($1,$2,now()+interval '15 minutes')",[id,crypto.createHash("sha256").update(activation).digest("hex")]);
  return {email,password,activation,id};
}

export async function adminSession(pool,base,phone){
  const post=(path,body)=>fetch(new URL("/api/auth/admin-"+path,base),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const {uri,challenge}=await (await post("login",await invite(pool,phone))).json();
  return post("verify",{challenge,code:URI.parse(uri).generate()});
}

// JSON authorization tests seed an already authenticated principal in their disposable store.
export async function jsonAdminFixture(file,phone){
  if(!process.env.NODE_TEST_CONTEXT)throw Error("Test only");
  const data=JSON.parse(await fs.readFile(file,"utf8"));
  const user={id:crypto.randomUUID(),role:"super_admin",phone,status:"active"};
  const sid=crypto.randomUUID(),iat=Math.floor(Date.now()/1000);
  (data.users??=[]).push(user);
  (data.authSessions??=[]).push({id:sid,userId:user.id,adminMfaAt:new Date(),expiresAt:new Date(Date.now()+900000)});
  await fs.writeFile(file,JSON.stringify(data));
  const input=[{alg:"HS256",typ:"JWT"},{iss:"trimtime",sub:user.id,sid,iat,exp:iat+900}].map(v=>Buffer.from(JSON.stringify(v)).toString("base64url")).join(".");
  const token=input+"."+crypto.createHmac("sha256",process.env.AUTH_TOKEN_SECRET).update(input).digest("base64url");
  return {status:200,body:{user,token}};
}
