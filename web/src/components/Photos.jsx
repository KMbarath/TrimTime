import React, {useEffect,useRef,useState} from "react";
import {request,API_BASE_URL} from "../api.js";

export const photoUrl=id=>/^[a-f0-9-]{36}$/i.test(id||"") ? API_BASE_URL+"/api/photos/"+id : null;
export function Cover({src, fallbackLabel="T", thumbnail=false}){
  const [failed,fail]=useState("");
  const small=thumbnail && src?.startsWith(API_BASE_URL+"/api/photos/") ? src+"?size=thumb" : null;
  const url=small && failed!==small ? small : src;
  return src && src!==failed ? <img loading="lazy" alt="" src={url} onError={()=>fail(url)}/> : <span className="salon-detail-hero-fallback photo-manager-fallback">{fallbackLabel}</span>;
}

export function PhotoStrip({location,imageUrl}){
  const [selected,select]=useState(null);
  const fallbackLabel = location.name?.trim().slice(0,1).toUpperCase() || "T";
  const photos=[...new Set([...(location.photoIds||[]).map(photoUrl),imageUrl].filter(Boolean))];
  const dialog=useRef();
  return <div className="salon-detail-hero photo-strip">
    {!photos.length && <Cover fallbackLabel={fallbackLabel}/>}
    {photos.map((src,i)=><button type="button" key={src} aria-label={"View photo "+(i+1)} onClick={()=>{select(src);dialog.current.showModal();}}>
      <Cover src={src} fallbackLabel={fallbackLabel}/>{photos.length>1&&<small>{i+1} / {photos.length}</small>}</button>)}
    <dialog ref={dialog} className="photo-preview" aria-label="Salon photo">
      <button className="button" type="button" onClick={()=>dialog.current.close()}>Close</button>
      <Cover src={selected}/>
    </dialog>
  </div>;
}

export function PhotoManager({salonId,branchId,done}){
  const path="/api/salons/"+salonId+"/photos";
  const url=(suffix="",params={})=>path+suffix+"?"+new URLSearchParams({...params,...(branchId?{branchId}:{})});
  const [config,configure]=useState(null),[items,set]=useState([]);
  const [saved,confirmSave]=useState(false);
  const [error,report]=useState(""),[progress,show]=useState(""),[pending,stage]=useState([]);
  const lock=useRef(false),urls=useRef(new Set());
  function load(){
    report("");
    request(url()).then(result=>{configure(result);set(result.items)}).catch(()=>report("Photo management unavailable. Check storage and try again."));
  }
  useEffect(()=>{load();return()=>urls.current.forEach(u=>URL.revokeObjectURL(u))},[path,branchId]);
  function drop(row){
    URL.revokeObjectURL(row.src);urls.current.delete(row.src);stage(rows=>rows.filter(r=>r!==row));
  }
  function pick(e,replace){
    const files=Array.from(e.target.files);e.target.value="";
    if(!files.length)return;
    if(files.some(f=>!f.size||f.size>config.bytes||!/^image\/(jpeg|png|webp)$/.test(f.type)))return report("Choose JPEG, PNG or WebP up to "+config.bytes/1048576+" MB.");
    if(!replace&&items.length+pending.filter(r=>!r.replace).length+files.length>config.limit)return report("Maximum "+config.limit+" photos.");
    report("");
    if(replace)pending.filter(r=>r.replace===replace).forEach(drop);
    const batch=files.map(file=>{
      const src=URL.createObjectURL(file);urls.current.add(src);return {src,file,replace,category:"Other"};
    });
    stage(rows=>[...rows,...batch]);
  }
  async function run(fn){
    if(lock.current)return;
    lock.current=true;report("");show("Saving…");
    try{await fn()}catch(e){report(e.message)}finally{lock.current=false;show("")}
  }
  function save(){
    run(async()=>{
      for(const [i,row] of pending.entries()){
        show("Uploading "+(i+1)+" of "+pending.length+"…");
        const params={category:row.category};
        if(row.replace)params.replace=row.replace;
        set(await request(url("",params),{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:row.file}));
        drop(row);
      }
      confirmSave(true);
    });
  }
  const picker=(text,id,camera=false)=><label className="pick">{text}
    <input type="file" disabled={!config||!!progress} multiple={!id&&!camera} accept="image/jpeg,image/png,image/webp"
      capture={camera?"environment":undefined} onChange={e=>pick(e,id)}/></label>;
  const rows=[...items.map(item=>({...item,preview:pending.find(r=>r.replace===item.id)})),...pending.filter(r=>!r.replace).map(preview=>({preview}))];
  function tile({id,preview},i){
    const change=position=>run(async()=>set(await request(url("/"+id),position===null?{method:"DELETE"}:{method:"PATCH",body:JSON.stringify({position})})));
    return <div className={`tile ${i === 0 ? "cover-tile" : "gallery-tile"}`} key={id||preview.src}>
      <Cover src={preview?.src||photoUrl(id)}/>
      {preview?<button type="button" disabled={!!progress} onClick={()=>drop(preview)}>Remove preview</button>:i===0
        ? <fieldset className="photo-actions cover-photo-actions" disabled={!!progress}>
          {picker("Replace",id)}
          <button type="button" onClick={()=>window.confirm("Delete this saved photo?")&&change(null)}>Remove</button>
        </fieldset>
        : <details className="photo-actions"><summary>Edit photo</summary>
      <fieldset disabled={!!progress}>{picker("Replace",id)}
        {i>0&&<button type="button" onClick={()=>change(0)}>Set as cover</button>}
        {i>1&&<button type="button" onClick={()=>change(i-1)}>Earlier</button>}
        {i<items.length-1&&<button type="button" onClick={()=>change(i+1)}>Later</button>}
        <button type="button" onClick={()=>window.confirm("Delete this saved photo?")&&change(null)}>Remove</button>
      </fieldset></details>}
    </div>
  }
  return <div className="salon-media">
    <section className="cover-photo-section">
      <h2>Cover photo</h2>
      {rows.length?tile(rows[0],0):<div className="cover-empty">{picker("＋ Add cover photo")}</div>}
      <small>This photo appears on your Explore listing.</small>
    </section>
    <section className="salon-gallery-section" aria-label="Salon gallery">
      <div className="photo-section-heading"><strong>Salon gallery</strong><small>{Math.max(rows.length-1,0)} {rows.length===2?"photo":"photos"}</small></div>
      <div className="gallery">{rows.slice(1).map((r,i)=>tile(r,i+1))}{picker("＋ Add photos")}</div>
    </section>
    <div className="photo-upload-options">{picker("Camera",null,true)}</div>
    {progress?<small role="status">{progress}</small>:saved&&!pending.length&&<small role="status">Photos saved</small>}
    {error&&<><p role="alert">{error}</p><button disabled={!!progress} onClick={load}>Reload photos</button></>}
    <button className="save" disabled={!config||!!progress} onClick={pending.length?save:done}>{error&&pending.length?"Retry upload":pending.length?"Save photos":"Done"}</button>
  </div>
}

export function PrivatePhoto({id}){
  const [src,set]=useState("");
  useEffect(()=>{
    let active=true,url;
    set("");
    request("/api/profile-photos/"+id).then(blob=>{
      if(active){url=URL.createObjectURL(blob);set(url)}
    }).catch(()=>{});
    return ()=>{active=false;if(url)URL.revokeObjectURL(url)};
  },[id]);
  return src?<img src={src} alt="Profile"/>:<span>◎</span>;
}

export function ProfilePhoto(){
  const [id,set]=useState(),[file,pick]=useState(null),[preview,show]=useState("");
  const [busy,lock]=useState(false),[error,report]=useState("");
  const path="/api/me/photo";
  useEffect(()=>{request(path).then(r=>set(r.id)).catch(e=>report(e.message))},[]);
  useEffect(()=>{
    if(!file){show("");return}
    const url=URL.createObjectURL(file);show(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  async function save(remove){
    if(busy || (remove&&!window.confirm("Remove your profile photo?")))return;
    lock(true);report("");
    try{
      const result=remove?await request(path+"/"+id,{method:"DELETE"}):
        await request(path+(id?"?replace="+id:""),{method:"POST",body:file,headers:{"Content-Type":"application/octet-stream"}});
      set(result.id);pick(null);
    }catch(e){report(e.message)}finally{lock(false)}
  }
  return <fieldset className="image-controls" disabled={busy||id===undefined}>
    <legend>Profile photo</legend>
    {preview?<img src={preview} alt="Preview"/>:id&&<PrivatePhoto id={id}/>}
    <label>{id?"Replace":"Choose photo"}<input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e=>{
      const next=e.target.files[0];e.target.value="";report("");
      if(next?.size>5242880){pick(null);return report("Maximum size is 5 MB.")}
      pick(next);
    }}/></label>
    {file?<><button type="button" onClick={()=>save(false)}>{busy?"Uploading…":error?"Retry upload":"Save photo"}</button>
      <button type="button" onClick={()=>pick(null)}>Cancel</button></>:id&&<button type="button" onClick={()=>save(true)}>Remove</button>}
    {error&&<small role="alert">{error}</small>}
  </fieldset>;
}

export function ImageAdmin(){
  const [stats,set]=useState(),[error,report]=useState("");
  const path="/api/admin/images";
  async function load(id){
    report("");
    try{
      if(id && window.confirm("Remove this image permanently? This action is audited."))await request(path+"/"+id,{method:"DELETE"});
      set(await request(path));
    }catch(e){report(e.message)}
  }
  const owners=new Map();
  for(const row of stats?.items||[]){
    const key=row.salon_id||row.user_id||row.barber_id;
    if(!owners.has(key))owners.set(key,[]);
    owners.get(key).push(row);
  }
  return <details className="image-admin" onToggle={e=>{if(e.target===e.currentTarget&&e.target.open)load()}}>
    <summary>Image storage & moderation</summary>
    {error&&<p role="alert">{error}</p>}
    {stats&&<>
      <p>{stats.level.toUpperCase()} · Estimated usage {(stats.used/1e6).toFixed(2)} MB
        {stats.project?" (includes configured Neon project snapshot)":" (application database only, excludes other branches)"}</p>
      <p>{stats.items.length} PostgreSQL images · {stats.total} bytes · {stats.items.filter(r=>r.invalid).length} invalid</p>
      {Array.from(owners,([key,rows])=><details key={key}><summary>{rows[0].category} · {key} · {rows.length} images</summary>
        {rows.map(r=><details key={r.id}><summary>{r.invalid?"Invalid":r.size_bytes+" bytes"} · {r.id}</summary>
          <ImageReview row={r}/><button onClick={()=>load(r.id)}>Remove image</button>
        </details>)}</details>)}
    </>}
  </details>;
}

function ImageReview({row}){
  const [open,set]=useState(false);
  if(!open)return <button onClick={()=>set(true)}>Review</button>;
  return row.category==="salon"?<Cover src={photoUrl(row.id)}/>:<PrivatePhoto id={row.id}/>;
}
