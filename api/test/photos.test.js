import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import express from "express";
import sharp from "sharp";
import { randomInt, randomUUID } from "node:crypto";
import { assertDisposableTestDatabase } from "../config.js";
import { cleanup, compress, photoRoutes } from "../photos.js";

const url=process.env.TRIMTIME_PG_TEST_URL;
const image=(background="purple")=>sharp({create:{width:2000,height:100,channels:3,background}}).jpeg().withMetadata().toBuffer();

test("photo processing checks bytes and removes metadata",async()=>{
  const input=await image();
  const result=await sharp(await compress(input)).metadata();
  assert.equal(result.format,"webp");
  assert.equal(result.width,1024);
  assert.equal(result.exif,undefined);
  await assert.rejects(compress(input,1),{status:413});
  await assert.rejects(compress(Buffer.from("invalid")),{status:415});
  await assert.rejects(compress(Buffer.from('<svg width="10" height="10"></svg>')),{status:415});
});

test("private photo storage, owner scope, ordering and cleanup", {skip:!url},async t=>{
  assertDisposableTestDatabase(url);
  const pool=new pg.Pool({connectionString:url});
  const owner=randomUUID(),salon=randomUUID(),branch=randomUUID(),other=randomUUID();
  const phone="+916"+String(randomInt(100000000,1000000000));
  const objects=new Map();
  let offline=false;
  let server;
  const existingCleanup=(await pool.query("SELECT id FROM photo_cleanup")).rows.map(row=>row.id);
  t.after(async()=>{
    if(server){
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }
    await pool.query("DELETE FROM salon_photos WHERE salon_id=ANY($1::uuid[])",[[salon,other]]);
    await pool.query("DELETE FROM photo_cleanup WHERE NOT (id=ANY($1::uuid[]))",[existingCleanup]);
    await pool.query("DELETE FROM salon_members WHERE salon_id=ANY($1::uuid[])",[[salon,other]]);
    await pool.query("DELETE FROM audit_logs WHERE actor_id=$1",[owner]);
    await pool.query("DELETE FROM salons WHERE id=ANY($1::uuid[])",[[salon,other]]);
    await pool.query("DELETE FROM users WHERE id=$1",[owner]);
    await pool.end();
  });
  const store=async(method,id,body)=>{
    if(offline)throw Error();
    if(method==="GET")return objects.get(id);
    if(method==="PUT")objects.set(id,body);
    if(method==="DELETE")objects.delete(id);
  };
  await pool.query("INSERT INTO users(id,phone,role,status) VALUES($1,$2,'owner','active')",[owner,phone]);
  await pool.query("INSERT INTO salons(id,name,status) VALUES($1,'Test','active'),($2,'Other','active')",[salon,other]);
  await pool.query("INSERT INTO salon_branches(id,salon_id,name) VALUES($1,$2,'Main branch')",[branch,salon]);
  await pool.query("INSERT INTO salon_members(salon_id,user_id,role,branch_id) VALUES($1,$2,'owner',$3)",[salon,owner,branch]);
  const app=express();
  app.use(express.json(),(req,res,next)=>{req.auth={role:req.get("role")||"owner",id:owner};next();});
  photoRoutes(app,pool,handler=>async(req,res)=>{try{await handler(req,res);}catch(e){res.sendStatus(e.status||500);}},store,{SALON_PHOTO_LIMIT:2});
  server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  const base="http://127.0.0.1:"+server.address().port+"/api/";
  const path=base+"salons/"+salon+"/photos";
  let bytes=await image();
  const upload=(target=path,role="owner")=>fetch(target,{method:"POST",headers:{"Content-Type":"application/octet-stream",role},body:bytes});
  assert.equal((await upload(path,"customer")).status,403);
  assert.equal((await upload(path.replace(salon,other))).status,403);
  const legacy=randomUUID();
  await pool.query("INSERT INTO salon_photos(id,salon_id,position,category) VALUES($1,$2,0,'Other')",[legacy,other]);
  objects.set(legacy,await compress(bytes));
  assert.equal((await fetch(base+"photos/"+legacy)).status,200);
  offline=true;
  assert.equal((await fetch(base+"photos/"+legacy)).status,500);
  offline=false;
  await pool.query("DELETE FROM salon_photos WHERE id=$1",[legacy]);
  await cleanup(pool,store);
  assert.equal(objects.size,0);
  const [first]=await (await upload()).json();
  assert.equal((await upload()).status,409);
  bytes=await image("yellow");
  const [,second]=await (await upload()).json();
  assert.equal((await upload()).status,409);
  await fetch(path+"/"+second.id,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({position:0})});
  assert.equal((await (await fetch(path)).json()).items[0].id,second.id);
  bytes=await image("blue");
  const [replacement]=await (await upload(path+"?replace="+second.id)).json();
  assert.notEqual(replacement.id,second.id);
  await fetch(path+"/"+first.id,{method:"DELETE"});
  await cleanup(pool,store);
  assert.equal(objects.size,0);
  const read=()=>fetch(base+"photos/"+replacement.id);
  assert.equal((await read()).status,200);
  await pool.query("UPDATE salons SET status='pending' WHERE id=$1",[salon]);
  assert.equal((await read()).status,404);
  assert.equal((await upload()).status,403);
});
