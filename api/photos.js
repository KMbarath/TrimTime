import { randomUUID } from "node:crypto";
import express from "express";
import {postgresImages,processImage,auditImage} from "./image-store.js";
import { AwsClient } from "aws4fetch";
import { AuthError } from "./errors.js";

const categories = ["Exterior","Interior","Haircut station","Facilities","Portfolio","Other"];
const fail = (message, status=400) => { throw new AuthError(message,status); };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function privateBucket(env) {
  const { R2_ACCOUNT_ID:account, R2_BUCKET:bucket, R2_ACCESS_KEY_ID:accessKeyId, R2_SECRET_ACCESS_KEY:secretAccessKey } = env;
  if (!account && !bucket && !accessKeyId && !secretAccessKey) return null;
  if (!/^[a-f0-9]{32}$/i.test(account || "") || !/^[a-z0-9-]{3,63}$/.test(bucket || "") || !accessKeyId || !secretAccessKey) {
    throw new Error("Incomplete photo storage configuration");
  }
  const client = new AwsClient({accessKeyId,secretAccessKey,service:"s3",region:"auto",retries:0});
  return async (method,id,body)=>{
    const response = await client.fetch(`https://${account}.r2.cloudflarestorage.com/${bucket}/salons/${id}.webp`,{
      method,body,redirect:"error",signal:AbortSignal.timeout(15000),
      headers:body ? {"content-type":"image/webp"} : {}
    });
    if (!response.ok) fail("Storage unavailable",503);
    if (method==="GET") return Buffer.from(await response.arrayBuffer());
  };
}

export async function compress(bytes,maxBytes) {
  return (await processImage(bytes,false,maxBytes)).data;
}

export async function cleanup(pool,store) {
  const {rows}=await pool.query("SELECT id FROM photo_cleanup WHERE due_at<=now() ORDER BY due_at LIMIT 20");
  for(const {id} of rows){
    await store("DELETE",id);
    await pool.query("DELETE FROM photo_cleanup WHERE id=$1",[id]);
  }
}

const uploads=new Map();
export function limitUpload(actor){
  const now=Date.now();
  for(const [key,value] of uploads)if(value.until<=now)uploads.delete(key);
  const value=uploads.get(actor)||{until:now+60000,count:0};
  if(++value.count>20||uploads.size>=10000)fail("Too many uploads. Retry in one minute.",429);
  uploads.set(actor,value);
}

export function photoRoutes(app,pool,wrap,legacy,env={}){
  const store=postgresImages(pool,env);
  const limit=Math.min(6,Number(env.SALON_PHOTO_LIMIT||6)),bytes=Math.min(5242880,Number(env.SALON_PHOTO_BYTES||5242880));
  if(!Number.isInteger(limit)||limit<1||!Number.isInteger(bytes)||bytes<1)throw Error("Invalid photo limits");
  const path="/api/salons/:salon/photos";
  async function transaction(work){
    const db=await pool.connect();
    try{
      await db.query("BEGIN");
      const result=await work(db);
      await db.query("COMMIT");
      return result;
    }catch(e){await db.query("ROLLBACK").catch(()=>{});throw e}
    finally{db.release()}
  }
  function raw(req,res,next){
    try{limitUpload(req.auth.id)}catch(e){return res.status(e.status).json({error:e.message})}
    express.raw({type:["application/octet-stream","image/jpeg","image/png","image/webp"],limit:bytes,inflate:false})(req,res,error=>{
      if(error)return res.status(error.status===413?413:400).json({error:"Upload failed. Check image size."});
      next();
    });
  }
  function validate(id){if(typeof id!=="string"||!uuid.test(id))fail("Invalid image ID")}
  async function send(req,res,id,load,publicImage=false){
    res.type("image/webp").set({"ETag":'"'+id+'"',"X-Content-Type-Options":"nosniff",
      "Cache-Control":publicImage?"public, no-cache, must-revalidate":"private, no-cache, must-revalidate"});
    if(!publicImage)res.vary("Authorization");
    if(req.fresh)return res.status(304).end();
    res.send(await load());
  }
  async function authorize(db,req,lock=false) {
    const id=req.params.salon;
    let branch=req.query.branchId;
    if(branch===undefined&&req.auth.role==="owner"&&uuid.test(id)){
      branch=(await db.query("SELECT branch_id FROM salon_members WHERE salon_id=$1 AND user_id=$2 AND role='owner'",[id,req.auth.id])).rows[0]?.branch_id||undefined;
    }
    req.photoBranch=branch;
    if(branch!==undefined&&(typeof branch!=="string"||!uuid.test(branch)))fail("Invalid branch");
    if(!uuid.test(id) || !["owner","super_admin"].includes(req.auth.role)) fail("Forbidden",403);
    const result=await db.query(`SELECT s.id FROM salons s WHERE s.id=$1 AND s.status='active'
      AND ($3 OR EXISTS(SELECT 1 FROM salon_members m WHERE m.salon_id=s.id AND m.user_id=$2
        AND m.role='owner' AND (m.branch_id IS NULL OR m.branch_id=$4))) AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM salon_branches WHERE id=$4 AND salon_id=s.id)) ${lock?"FOR UPDATE":""}`,
      [id,req.auth.id,req.auth.role==="super_admin",branch||null]);
    if(!result.rowCount)fail("Forbidden",403);
    return id;
  }
  const list=async(db,id,branch)=>(await db.query("SELECT id,category FROM salon_photos WHERE salon_id=$1 AND branch_id IS NOT DISTINCT FROM $2 ORDER BY position,id",[id,branch||null])).rows;
  app.get("/api/photos/:id",wrap(async(req,res)=>{
    const id=req.params.id; validate(id);
    const {rows:[p]}=await pool.query(`SELECT p.storage_provider FROM salon_photos p JOIN salons s ON s.id=p.salon_id
      LEFT JOIN salon_branches b ON b.id=p.branch_id AND b.salon_id=p.salon_id
      WHERE p.id=$1 AND s.status='active' AND (p.branch_id IS NULL OR (b.id IS NOT NULL AND
      COALESCE(to_jsonb(b)->>'active','true')='true' AND COALESCE(to_jsonb(b)->>'status','active')='active'))`,[id]);
    if(!p || (p.storage_provider==="legacy"&&!legacy))fail("Photo unavailable",404);
    const thumbnail=req.query.size==="thumb" && p.storage_provider==="postgres";
    await send(req,res,thumbnail?id+"-thumb":id,()=>p.storage_provider==="legacy"?legacy("GET",id):store.getImage(id,thumbnail),true);
  }));
  app.get(path,wrap(async(req,res)=>{
    const id=await authorize(pool,req);
    res.json({limit,bytes,categories,items:await list(pool,id,req.photoBranch)});
  }));
  async function change(req,res){
    const salon=await authorize(pool,req),target=req.params.id??req.query.replace;
    if(target!==undefined)validate(target);
    const category=req.query.category||"Other";
    if(!categories.includes(category))fail("Unknown category");
    const image=req.method==="POST"?await processImage(req.body,false,bytes):null;
    const result=await transaction(async db=>{
      await authorize(db,req,true);
      const branch=req.photoBranch||null,items=await list(db,salon,branch);
      const index=target?items.findIndex(item=>item.id===target):items.length;
      if(index<0)fail("Photo not found",404);
      if(image){
        if(!target && index>=limit)fail("One cover and five gallery photos maximum",409);
        const id=randomUUID();
        await db.query(`INSERT INTO salon_photos(id,salon_id,position,category,branch_id,storage_provider)
          VALUES($1,$2,$3,$4,$5,'postgres')`,[id,salon,index,category,branch]);
        await store.replaceImage(db,{id,salon,branch,previous:target,image,actor:req.auth.id});
        if(target)await db.query("DELETE FROM salon_photos WHERE id=$1 AND salon_id=$2",[target,salon]);
        items.splice(index,target?1:0,{id});
      }else{
        const [item]=items.splice(index,1);
        if(req.method==="DELETE")await db.query("DELETE FROM salon_photos WHERE id=$1 AND salon_id=$2",[target,salon]);
        else{
          const pos=req.body?.position;
          if(!Number.isInteger(pos)||pos<0||pos>items.length)fail("Invalid position");
          items.splice(pos,0,item);
        }
        await auditImage(db,req.auth.id,req.method==="DELETE"?"image_deleted":"image_reordered",target,salon);
      }
      await db.query("UPDATE salon_photos SET position=array_position($2::uuid[],id)-1 WHERE salon_id=$1 AND id=ANY($2::uuid[])",[salon,items.map(p=>p.id)]);
      return list(db,salon,branch);
    });
    res.json(result);
    if(legacy && target)cleanup(pool,legacy).catch(()=>console.warn("Legacy cleanup pending"));
  }
  app.post(path,(req,res,next)=>["owner","super_admin"].includes(req.auth.role)?raw(req,res,next):res.sendStatus(403),wrap(change));
  app.patch(path+"/:id",wrap(change));
  app.delete(path+"/:id",wrap(change));

  async function profile(db,req,lock=false){
    const {id,role}=req.auth;
    if(role==="customer"){
      if(lock)await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[id]);
      return {user:id,id:(await db.query("SELECT id FROM image_assets WHERE user_id=$1",[id])).rows[0]?.id};
    }
    if(role!=="barber")fail("Forbidden",403);
    const barber=(await db.query(`SELECT id,avatar IS NOT NULL AS legacy FROM barbers WHERE user_id=$1 AND active
      ORDER BY created_at,id LIMIT 1 ${lock?"FOR UPDATE":""}`,[id])).rows[0];
    if(!barber)fail("Barber unavailable",403);
    return {barber:barber.id,id:(await db.query("SELECT id FROM image_assets WHERE barber_id=$1",[barber.id])).rows[0]?.id || (barber.legacy?barber.id:null)};
  }
  const me="/api/me/photo";
  app.get(me,wrap(async(req,res)=>res.set("Cache-Control","no-store").json({id:(await profile(pool,req)).id||null})));
  async function update(req,res){
    if(req.query.replace!==undefined)validate(req.query.replace);
    if(req.params.id!==undefined)validate(req.params.id);
    if(!["customer","barber"].includes(req.auth.role))fail("Forbidden",403);
    const image=req.method==="POST"?await processImage(req.body,true,bytes):null;
    res.json(await transaction(async db=>{
      const {id,user,barber}=await profile(db,req,true);
      if((id||"")!==((image?req.query.replace:req.params.id)??""))fail("Photo changed. Reload before editing.",409);
      if(barber)await db.query("UPDATE barbers SET avatar=NULL WHERE id=$1",[barber]);
      if(image)return {id:await store.replaceImage(db,{image,user,barber,actor:req.auth.id,previous:id===barber?null:id})};
      if(!id)fail("No photo",404);
      if(id!==barber)await store.deleteImage(db,id);
      await auditImage(db,req.auth.id,"image_deleted",id);
      return {id:null};
    }));
  }
  app.post(me,raw,wrap(update));
  app.delete(me+"/:id",wrap(update));
  app.get("/api/profile-photos/:id",wrap(async(req,res)=>{
    const id=req.params.id;validate(id);
    const {rows:[row]}=await pool.query(`SELECT a.id,b.id AS barber FROM barbers b FULL JOIN image_assets a ON b.id=a.barber_id
      WHERE (a.id=$1 OR (a.id IS NULL AND b.id=$1 AND b.avatar IS NOT NULL))
      AND a.photo_id IS NULL AND ($3='super_admin' OR a.user_id=$2 OR (b.active AND (b.user_id=$2 OR
        ($3='owner' AND EXISTS(SELECT FROM salon_members m WHERE m.user_id=$2 AND m.salon_id=b.salon_id
          AND m.role='owner' AND (m.branch_id IS NULL OR m.branch_id=b.branch_id))))))`,[id,req.auth.id,req.auth.role]);
    if(!row)fail("Photo unavailable",404);
    await send(req,res,id,async()=>{
      if(row.id)return store.getImage(id);
      const avatar=(await pool.query("SELECT avatar FROM barbers WHERE id=$1",[id])).rows[0]?.avatar;
      if(!avatar)fail("Photo unavailable",404);
      return Buffer.from(avatar.split(",")[1],"base64");
    });
  }));
  const admin="/api/admin/images";
  function guard(req){if(req.auth.role!=="super_admin")fail("Forbidden",403)}
  app.get(admin,wrap(async(req,res)=>{
    guard(req);
    res.set("Cache-Control","no-store").json(await transaction(db=>store.getStorageUsage(db)));
  }));
  app.delete(admin+"/:id",wrap(async(req,res)=>{
    guard(req);
    const id=req.params.id;validate(id);
    await transaction(async db=>{
      const removed=await db.query("DELETE FROM salon_photos WHERE id=$1 AND storage_provider='postgres' RETURNING salon_id",[id]);
      if(!removed.rowCount && !(await db.query("DELETE FROM image_assets WHERE id=$1 AND photo_id IS NULL",[id])).rowCount)fail("Photo unavailable",404);
      await auditImage(db,req.auth.id,"image_moderated",id,removed.rows[0]?.salon_id);
    });
    res.sendStatus(204);
  }));
}

export function localPhotos(app,wrap,{authorizeSalon,mutate,readData,writeData}){
  const path="/api/salons/:salon/photos",limit=6,bytes=5242880;
  app.get("/api/photos/:id",wrap(async(req,res)=>{
    const data=await readData(),item=data.salonPhotos?.find(p=>p.id===req.params.id);
    if(!item||!data.salons.some(s=>s.id===item.salonId&&s.status==="active"))fail("Photo unavailable",404);
    res.type("image/webp").send(Buffer.from(item.image,"base64"));
  }));
  const handle=wrap(async(req,res)=>{
    const salonId=req.params.salon,branchId=req.query.branchId||null;
    await authorizeSalon(req,salonId,["owner"],branchId);
    return mutate(async()=>{
      const data=await readData();
      if(branchId&&!data.branches.some(b=>b.id===branchId&&b.salonId===salonId))fail("Invalid branch",403);
      const match=p=>p.branchId===branchId&&p.salonId===salonId;
      const all=data.salonPhotos||[],items=all.filter(match);
      const list=()=>items.map(({id,category})=>({id,category}));
      if(req.method==="GET")return res.json({limit,bytes,categories,items:list()});
      const target=req.params.id||req.query.replace,index=target?items.findIndex(p=>p.id===target):items.length;
      if(index<0)fail("Photo not found",404);
      if(req.method==="POST"){
        const category=req.query.category||"Other";
        if(!categories.includes(category)||index>=limit)fail("Invalid category or limit");
        const image=(await compress(req.body,bytes)).toString("base64");
        items.splice(index,target?1:0,{salonId,branchId,id:randomUUID(),category,image});
      }else{
        const [item]=items.splice(index,1);
        if(req.method==="PATCH"){
          const pos=req.body?.position;
          if(!Number.isInteger(pos)||pos<0||pos>items.length)fail("Invalid position");
          items.splice(pos,0,item);
        }
      }
      data.salonPhotos=[...all.filter(p=>!match(p)),...items];await writeData(data);res.json(list());
    });
  });
  app.get(path,handle);
  app.post(path,express.raw({type:"application/octet-stream",limit:bytes}),handle);
  app.patch(path+"/:id",handle);
  app.delete(path+"/:id",handle);
}
