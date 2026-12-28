import { randomUUID } from "node:crypto";
import express from "express";
import sharp from "sharp";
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

export async function compress(bytes, maxBytes=5242880) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) fail("Choose a JPEG, PNG or WebP image.");
  if (bytes.length>maxBytes) fail("Image exceeds upload limit.",413);
  try {
    const image = sharp(bytes,{limitInputPixels:32000000,failOn:"warning"});
    const info = await image.metadata();
    if (!["jpeg","png","webp"].includes(info.format) || info.pages>1) throw new Error();
    return await image.rotate().resize(1600,1600,{fit:"inside",withoutEnlargement:true}).webp({quality:82}).toBuffer();
  } catch { fail("Choose a valid still JPEG, PNG or WebP photo up to 32 megapixels.",415); }
}

export async function cleanup(pool,store) {
  const {rows}=await pool.query("SELECT id FROM photo_cleanup WHERE due_at<=now() ORDER BY due_at LIMIT 20");
  for(const {id} of rows){
    await store("DELETE",id);
    await pool.query("DELETE FROM photo_cleanup WHERE id=$1",[id]);
  }
}

export function photoRoutes(app,pool,wrap,store,env={}) {
  const limit=Number(env.SALON_PHOTO_LIMIT || 10), bytes=Number(env.SALON_PHOTO_BYTES || 5242880);
  if(!Number.isInteger(limit)||limit<1||limit>50||!Number.isInteger(bytes)||bytes<1||bytes>10485760) throw Error("Invalid photo limits");
  const path="/api/salons/:salon/photos";
  async function authorize(db,req,lock=false) {
    const id=req.params.salon;
    let branch=req.query.branchId;
    if(branch===undefined&&req.auth.role==="owner"&&uuid.test(id)){
      branch=(await db.query("SELECT branch_id FROM salon_members WHERE salon_id=$1 AND user_id=$2 AND role='owner'",[id,req.auth.id])).rows[0]?.branch_id||undefined;
    }
    req.photoBranch=branch;
    if(branch!==undefined&&!uuid.test(branch))fail("Invalid branch");
    if(!uuid.test(id) || !["owner","super_admin"].includes(req.auth.role)) fail("Forbidden",403);
    const result=await db.query(`SELECT s.id FROM salons s WHERE s.id=$1 AND s.status='active'
      AND ($3 OR EXISTS(SELECT 1 FROM salon_members m WHERE m.salon_id=s.id AND m.user_id=$2
        AND m.role='owner' AND (m.branch_id IS NULL OR m.branch_id=$4))) AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM salon_branches WHERE id=$4 AND salon_id=s.id)) ${lock?"FOR UPDATE":""}`,
      [id,req.auth.id,req.auth.role==="super_admin",branch||null]);
    if(!result.rowCount)fail("Forbidden",403);
    if(!store)fail("Photo storage unavailable",503);
    return id;
  }
  const list=async(db,id,branch)=>(await db.query("SELECT id,category FROM salon_photos WHERE salon_id=$1 AND branch_id IS NOT DISTINCT FROM $2 ORDER BY position,id",[id,branch||null])).rows;
  app.get("/api/photos/:id",wrap(async(req,res)=>{
    const id=req.params.id;
    if(!store || !uuid.test(id) || !(await pool.query(`SELECT 1 FROM salon_photos p JOIN salons s ON s.id=p.salon_id
      WHERE p.id=$1 AND s.status='active'`,[id])).rowCount) fail("Photo unavailable",404);
    res.set("Cache-Control","private, no-cache").type("image/webp").send(await store("GET",id));
  }));
  app.get(path,wrap(async(req,res)=>{
    const id=await authorize(pool,req);
    res.json({limit,bytes,categories,items:await list(pool,id,req.photoBranch)});
  }));
  async function change(req,res){
    const salon=await authorize(pool,req);
    const upload=req.method==="POST";
    const id=upload?randomUUID():null;
    const category=req.query.category || "Other";
    if(!categories.includes(category)) fail("Unknown category");
    const photo=upload?await compress(req.body,bytes):null;
    const db=await pool.connect();
    try{
      if(upload) await db.query("INSERT INTO photo_cleanup(id,due_at) VALUES ($1,now()+interval '1 hour')",[id]);
      await db.query("BEGIN");
      await authorize(db,req,true);
      const items=await list(db,salon,req.photoBranch);
      if(upload){
        const target=req.query.replace;
        const index=target===undefined?items.length:items.findIndex(p=>p.id===target);
        if(index<0) fail("Photo not found",404);
        if(index>=limit) fail("Photo limit reached",409);
        await store("PUT",id,photo);
        if(target) await db.query("DELETE FROM salon_photos WHERE id=$1 AND salon_id=$2",[target,salon]);
        await db.query("INSERT INTO salon_photos(id,salon_id,position,category,branch_id) VALUES($1,$2,$3,$4,$5)",[id,salon,index,category,req.photoBranch||null]);
        await db.query("DELETE FROM photo_cleanup WHERE id=$1",[id]);
      } else {
        const index=items.findIndex(p=>p.id===req.params.id);
        if(index<0)fail("Photo not found",404);
        const [item]=items.splice(index,1);
        if(req.method==="DELETE") await db.query("DELETE FROM salon_photos WHERE id=$1 AND salon_id=$2",[item.id,salon]);
        else {
          const pos=req.body?.position;
          if(!Number.isInteger(pos)||pos<0||pos>items.length)fail("Invalid position");
          items.splice(pos,0,item);
        }
        await db.query("UPDATE salon_photos SET position=array_position($2::uuid[],id)-1 WHERE salon_id=$1 AND id=ANY($2::uuid[])",[salon,items.map(p=>p.id)]);
      }
      const result=await list(db,salon,req.photoBranch);
      await db.query("COMMIT");
      res.json(result);
    }catch(error){
      await db.query("ROLLBACK").catch(()=>{});
      throw error;
    }finally{db.release();}
  }
  app.post(path,(req,res,next)=>{
    if(!["owner","super_admin"].includes(req.auth.role))return res.sendStatus(403);
    express.raw({type:"application/octet-stream",limit:bytes,inflate:false})(req,res,error=>{
      if(error)return res.status(error.status===413?413:400).json({error:"Upload failed. Check image size."});
      next();
    });
  },wrap(change));
  app.patch(path+"/:id",wrap(change));
  app.delete(path+"/:id",wrap(change));
}

export function localPhotos(app,wrap,{authorizeSalon,mutate,readData,writeData}){
  const path="/api/salons/:salon/photos",limit=10,bytes=5242880;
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
