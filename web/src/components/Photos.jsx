import React, {useEffect,useRef,useState} from "react";
import {request,API_BASE_URL} from "../api.js";

export const photoUrl=id=>/^[a-f0-9-]{36}$/i.test(id||"") ? API_BASE_URL+"/api/photos/"+id : null;
export function Cover({src, fallbackLabel="T"}){
  const [failed,fail]=useState("");
  return src && src!==failed ? <img loading="lazy" alt="" src={src} onError={()=>fail(src)}/> : <span className="salon-detail-hero-fallback">{fallbackLabel}</span>;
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
  const [config,configure]=useState(null),[items,set]=useState([]),[category,choose]=useState("Other");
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
      const src=URL.createObjectURL(file);urls.current.add(src);return {src,file,replace,category};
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
      done();
    });
  }
  const picker=(text,id,camera=false)=><label className="pick">{text}
    <input type="file" disabled={!config||!!progress} multiple={!id&&!camera} accept="image/jpeg,image/png,image/webp"
      capture={camera?"environment":undefined} onChange={e=>pick(e,id)}/></label>;
  const rows=[...items.map(item=>({...item,preview:pending.find(r=>r.replace===item.id)})),...pending.filter(r=>!r.replace).map(preview=>({preview}))];
  function tile({id,preview},i){
    const change=position=>run(async()=>set(await request(url("/"+id),position===null?{method:"DELETE"}:{method:"PATCH",body:JSON.stringify({position})})));
    return <div className="tile" key={id||preview.src}>
      <Cover src={preview?.src||photoUrl(id)}/>
      {preview?<button disabled={!!progress} onClick={()=>drop(preview)}>Remove preview</button>:<details><summary>Edit photo</summary>
      <fieldset disabled={!!progress}>{picker("Replace",id)}
        {i>0&&<button onClick={()=>change(0)}>Set as cover</button>}
        {i>1&&<button onClick={()=>change(i-1)}>Earlier</button>}
        {i<items.length-1&&<button onClick={()=>change(i+1)}>Later</button>}
        <button onClick={()=>window.confirm("Delete this saved photo?")&&change(null)}>Remove</button>
      </fieldset></details>}
    </div>
  }
  return <div className="salon-media">
    <h2>Cover photo</h2>{rows.length?tile(rows[0],0):picker("＋ Add cover photo")}
    <small>This photo appears on your Explore listing.</small>
    <div className="line"><strong>Salon gallery</strong><small>{Math.max(rows.length-1,0)} photos</small></div>
    <div className="gallery">{rows.slice(1).map((r,i)=>tile(r,i+1))}{picker("＋ Add photos")}</div>
    <div className="line">{picker("Camera",null,true)}<label>Category<select value={category} onChange={e=>choose(e.target.value)}>{config?.categories.map(c=><option key={c}>{c}</option>)}</select></label></div>
    {progress&&<small role="status">{progress}</small>}
    {error&&<><p role="alert">{error}</p><button disabled={!!progress} onClick={load}>Reload photos</button></>}
    <button className="save" disabled={!config||!!progress} onClick={save}>{error&&pending.length?"Retry upload":"Save photos"}</button>
  </div>
}
