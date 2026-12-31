import {adminSession} from "./admin-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes,randomUUID,randomInt } from "node:crypto";
import pg from "pg";
import sharp from "sharp";
import {assertDisposableTestDatabase} from "../config.js";
import {processImage,postgresImages} from "../image-store.js";

const url=process.env.TRIMTIME_PG_TEST_URL;
const solid=color=>sharp({create:{width:900,height:600,channels:3,background:color}}).png().toBuffer();

test("JPEG PNG and WebP compression limits, orientation and invalid bytes",async t=>{
  const pixels=randomBytes(1600*1000*3);
  for(const format of ["jpeg","png","webp"]){
    const file=await sharp(pixels,{raw:{width:1600,height:1000,channels:3}})[format]().withMetadata({orientation:6}).toBuffer();
    const salon=await processImage(file),profile=await processImage(file,true);
    t.diagnostic(format+" bytes "+file.length+" -> salon "+salon.data.length+", profile "+profile.data.length);
    for(const [result,side,bytes] of [[salon,1024,150000],[profile,256,60000]]){
      const info=await sharp(result.data).metadata();
      assert.equal(info.format,"webp");
      assert.equal(info.exif,undefined);
      assert.ok(info.height>info.width && info.height<=side && result.data.length<=bytes);
    }
    await assert.rejects(processImage(file.subarray(0,100)),{status:415});
  }
  await assert.rejects(processImage(Buffer.alloc(5242881)),{status:413});
  const huge=await sharp({create:{width:6000,height:5400,channels:3,background:"red"}}).png().toBuffer();
  await assert.rejects(processImage(huge),{status:415});
});

test("authenticated PostgreSQL salon, private profiles, deletion, moderation and budgets",{skip:!url},async t=>{
  assertDisposableTestDatabase(url);
  Object.assign(process.env,{NODE_ENV:"test",DATABASE_URL:url,TRIMTIME_STORAGE:"postgres",TRIMTIME_DEV_AUTH:"true",AUTH_TOKEN_SECRET:randomBytes(32).toString("hex")});
  const pool=new pg.Pool({connectionString:url});
  process.env.ADMIN_MFA_KEY=Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    const {app,closePersistence}=await import("../server.js");
  const server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  t.after(async()=>{server.closeAllConnections();server.close();await closePersistence();await pool.end()});
  const salon=randomUUID(),other=randomUUID();
  await pool.query("INSERT INTO salons(id,name,status) VALUES ($1,'Images','active'),($2,'Other','active')",[salon,other]);
  await pool.query("INSERT INTO barbers(id,salon_id,name,active) VALUES(gen_random_uuid(),$1,'Test',true)",[salon]);
  const base="http://127.0.0.1:"+server.address().port+"/api/";
  async function login(role){
    if(role==="super_admin")return (await (await adminSession(pool,base)).json()).token;
    const r=await fetch(base+"auth/dev-login",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({role,phone:"+916"+randomInt(100000000,1000000000),salonId:salon})});
    assert.equal(r.status,200);
    return (await r.json()).token;
  }
  const owner=await login("owner"),customer=await login("customer"),otherUser=await login("customer"),barber=await login("barber"),admin=await login("super_admin");
  const call=(path,token,method="GET",body,headers={})=>fetch(base+path,{method,body,headers:{
    ...(token?{authorization:"Bearer "+token}:{}),...(body?{"content-type":"application/octet-stream"}:{}),...headers}});
  const path="salons/"+salon+"/photos",file=await solid("red");
  assert.equal((await call(path,null,"POST",file)).status,401);
  assert.equal((await call(path.replace(salon,other),owner,"POST",file)).status,403);
  const race=await Promise.all([1,2].map(()=>call(path,owner,"POST",file)));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const first=(await race.find(r=>r.ok).json())[0].id;
  const response=await call("photos/"+first);
  assert.equal(response.status,200);
  assert.match(response.headers.get("cache-control"),/^public/);
  const thumb=await call("photos/"+first+"?size=thumb");
  assert.notEqual(thumb.headers.get("etag"),response.headers.get("etag"));
  assert.ok((await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).width<=384);
  assert.equal((await call("photos/"+first,null,"GET",null,{"if-none-match":response.headers.get("etag"),"cache-control":"max-age=0"})).status,304);
  for(const color of ["blue","pink","black","white","yellow"])
    assert.equal((await call(path,owner,"POST",await solid(color))).status,200);
  assert.equal((await call(path,owner,"POST",await solid("purple"))).status,409);
  const replace=path+"?replace="+first;
  assert.equal((await call(replace,owner,"POST",Buffer.from("bad"))).status,415);
  assert.equal((await call("photos/"+first)).status,200);
  const newId=(await (await call(replace,owner,"POST",await solid("orange"))).json())[0].id;
  assert.equal((await call("photos/"+first)).status,404);
  assert.equal((await call("admin/images",customer)).status,403);
  const usage=await (await call("admin/images",admin)).json();
  assert.equal(usage.items.filter(p=>p.salon_id===salon).length,6);
  assert.equal((await call("admin/images/"+newId,admin,"DELETE")).status,204);
  assert.equal((await call("photos/"+newId)).status,404);
  for(const token of [customer,barber]){
    const uploaded=await call("me/photo",token,"POST",file);
    assert.equal(uploaded.status,200);
    const {id}=await uploaded.json();
    const src="profile-photos/"+id;
    assert.equal((await call(src,null)).status,401);
    assert.equal((await call(src,otherUser)).status,404);
    assert.equal((await call(src,owner)).status,token===customer?404:200);
    const read=await call(src,token);
    assert.equal(read.status,200);
    assert.match(read.headers.get("cache-control"),/^private/);
    assert.equal((await call("me/photo?replace="+id,token,"POST",file)).status,409);
    const changed=await call("me/photo?replace="+id,token,"POST",await solid("green"));
    assert.equal(changed.status,200);
    assert.equal((await call(src,token)).status,404);
    assert.equal((await call("me/photo/"+(await changed.json()).id,token,"DELETE")).status,200);
  }
  const candidates=(await pool.query("SELECT id FROM users WHERE role='customer' AND id NOT IN (SELECT user_id FROM image_assets WHERE user_id IS NOT NULL) LIMIT 2")).rows;
  const picture=await processImage(file,true);
  const nearLimit=postgresImages(pool,{NEON_PROJECT_BYTES:800000000-picture.data.length-1});
  async function reserve({id}){
    const db=await pool.connect();
    try{
      await db.query("BEGIN");
      const result=await nearLimit.uploadImage(db,{image:picture,user:id,actor:id});
      await db.query("COMMIT");
      return result;
    }catch(e){
      await db.query("ROLLBACK");
      throw e;
    }finally{db.release()}
  }
  const concurrent=await Promise.allSettled(candidates.map(reserve));
  assert.equal(concurrent.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(concurrent.find(r=>r.status==="rejected").reason.status,507);
  const reserved=concurrent.find(r=>r.status==="fulfilled").value;
  await pool.query("DELETE FROM image_assets WHERE id=$1",[reserved]);
  const db=await pool.connect();
  try{
    await db.query("BEGIN");
    const store=postgresImages(pool,{NEON_PROJECT_BYTES:800000000});
    const image=await processImage(file,true);
    const user=(await db.query("SELECT id FROM users LIMIT 1")).rows[0].id;
    await assert.rejects(store.uploadImage(db,{image,user,actor:user}),{status:507});
    const id=await postgresImages(pool).uploadImage(db,{image,user,actor:user});
    await assert.rejects(db.query("SELECT 1/0"));
    await db.query("ROLLBACK");
    assert.equal((await db.query("SELECT FROM image_bytes WHERE id=$1",[id])).rowCount,0);
  }finally{db.release()}
});
