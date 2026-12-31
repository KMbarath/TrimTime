import {createHash,randomUUID} from "node:crypto";
import sharp from "sharp";
import {AuthError} from "./errors.js";

const reject=(message,status)=>{throw new AuthError(message,status)};
let running=0;
export async function processImage(bytes,profile=false,max=5242880){
  if(!Buffer.isBuffer(bytes)||!bytes.length) reject("Choose an image",400);
  if(bytes.length>Math.min(max,5242880)) reject("Image exceeds upload limit",413);
  if(running>=2) reject("Image processing busy. Retry shortly.",429);
  running++;
  try {
    const input=sharp(bytes,{limitInputPixels:32000000,failOn:"warning"});
    const meta=await input.metadata();
    const magic={jpeg:"ffd8ff",png:"89504e470d0a1a0a",webp:"52494646"}[meta.format];
    if(!magic || !bytes.subarray(0,8).toString("hex").startsWith(magic) || meta.pages>1 ||
       (meta.format==="webp" && bytes.toString("ascii",8,12)!=="WEBP")) throw Error();
    const target=profile?40000:100000, limit=profile?60000:150000;
    let best;
    for(const [scale,quality] of [[1,84],[1,68],[.82,65],[.65,60],[.48,55],[.35,50]]){
      const side=Math.floor((profile?256:1024)*scale);
      const {data,info}=await input.clone().rotate().resize(side,side,{fit:"inside",withoutEnlargement:true})
        .webp({quality,alphaQuality:quality}).toBuffer({resolveWithObject:true});
      if(data.length<=limit && !best)best={data,width:info.width,height:info.height};
      if(data.length<=target)return {data,width:info.width,height:info.height};
    }
    if(best)return best;
    reject("Photo could not be compressed enough. Choose a smaller image.",413);
  }catch(e){
    if(e instanceof AuthError)throw e;
    reject("Choose a valid still JPEG, PNG or WebP up to 32 megapixels.",415);
  }finally{running--}
}
export async function auditImage(db,actor,action,id,salon=null){
  await db.query(`INSERT INTO audit_logs(id,salon_id,actor_id,action,resource_type,resource_id)
    VALUES(gen_random_uuid(),$1,$2,$3,'image',$4)`,[salon,actor,action,id]);
}
export function postgresImages(pool,env=process.env){
  const thresholds=["WARN","HIGH","STOP"].map((name,i)=>Number(env["IMAGE_"+name+"_MB"]??[600,700,800][i])*1e6);
  const project=Number(env.NEON_PROJECT_BYTES||0);
  if(!thresholds.every((v,i)=>Number.isSafeInteger(v)&&v>(thresholds[i-1]||0))||!Number.isSafeInteger(project)||project<0)throw Error("Invalid image storage thresholds");
  async function budget(db,delta=0){
    // All writers share one row across Render workers. Never credit physical space until resampled.
    const {rows:[b]}=await db.query(`SELECT *,sampled_at IS NULL OR sampled_at<now()-interval '60 seconds' AS stale
      FROM image_budget FOR UPDATE`);
    if(b.stale){
      const {rows:[sample]}=await db.query(`UPDATE image_budget SET database_bytes=pg_database_size(current_database()),
        sampled_at=now(),added_bytes=0 RETURNING *`);
      Object.assign(b,sample);
    }
    const projectGrowth=Number(b.project_sample)===project?Number(b.project_growth):0;
    const used=Math.max(Number(b.database_bytes)+Number(b.added_bytes),project+projectGrowth);
    if(delta>0){
      if(used+delta>=thresholds[2])reject("Image storage limit reached. Delete or replace with a smaller photo.",507);
      await db.query("UPDATE image_budget SET added_bytes=added_bytes+$1,project_sample=$2,project_growth=$3",
        [delta,project,project?projectGrowth+delta:0]);
    }
    return {used,project,thresholds,level:["normal","warning","high","restricted"][thresholds.filter(v=>used>=v).length]};
  }
  async function replaceImage(db,{id=randomUUID(),salon=null,branch=null,user=null,barber=null,previous=null,image,actor}){
    const {data,width,height}=image;
    const hash=createHash("sha256").update(data).digest("hex");
    const old=previous && (await db.query(`SELECT size_bytes,content_hash FROM image_assets
      WHERE id=$1 AND salon_id IS NOT DISTINCT FROM $2 AND user_id IS NOT DISTINCT FROM $3
        AND barber_id IS NOT DISTINCT FROM $4 FOR UPDATE`,[previous,salon,user,barber])).rows[0];
    if(old?.content_hash===hash || (salon && (await db.query(`SELECT 1 FROM image_assets a JOIN salon_photos p ON p.id=a.photo_id
      WHERE a.salon_id=$1 AND a.content_hash=$2 AND p.branch_id IS NOT DISTINCT FROM $3`,[salon,hash,branch])).rowCount))
      reject("This photo already exists",409);
    await budget(db,data.length-(old?.size_bytes||0));
    if(old)await deleteImage(db,previous);
    await db.query(`INSERT INTO image_assets(id,salon_id,photo_id,user_id,barber_id,category,size_bytes,width,height,content_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[id,salon,salon?id:null,user,barber,salon?"salon":barber?"barber":"customer",data.length,width,height,hash]);
    await db.query("INSERT INTO image_bytes(id,content) VALUES($1,$2)",[id,data]);
    await auditImage(db,actor,previous?"image_replaced":"image_uploaded",id,salon);
    return id;
  }
  async function deleteImage(db,id){await db.query("DELETE FROM image_assets WHERE id=$1",[id]);}
  // Only public derivatives are cached. The route rechecks visibility on every request.
  const thumbnails=new Map();
  async function getImage(id,thumbnail=false){
    if(thumbnail && thumbnails.has(id))return thumbnails.get(id);
    const row=(await pool.query("SELECT content FROM image_bytes WHERE id=$1",[id])).rows[0];
    if(!row)reject("Photo unavailable",404);
    if(!thumbnail)return row.content;
    if(running>=2)reject("Image processing busy. Retry shortly.",429);
    running++;
    try {
      const small=await sharp(row.content).resize(384,384,{fit:"inside",withoutEnlargement:true})
        .webp({quality:72}).toBuffer();
      if(thumbnails.size>=64)thumbnails.delete(thumbnails.keys().next().value);
      thumbnails.set(id,small);
      return small;
    } finally { running--; }
  }
  async function getStorageUsage(db){
    const stats=await budget(db);
    const {rows}=await db.query(`SELECT a.id,a.category,a.salon_id,a.user_id,a.barber_id,a.size_bytes,
      b.id IS NULL OR octet_length(b.content)<>a.size_bytes AS invalid
      FROM image_assets a LEFT JOIN image_bytes b USING(id)
      UNION ALL SELECT id,'salon',salon_id,NULL,NULL,0,true FROM salon_photos p
      WHERE storage_provider='postgres' AND NOT EXISTS(SELECT FROM image_assets a WHERE a.id=p.id)`);
    return {...stats,items:rows,total:rows.reduce((n,r)=>n+r.size_bytes,0)};
  }
  return {uploadImage:replaceImage,replaceImage,deleteImage,getImage,getStorageUsage};
}
