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

export function PhotoManager({salonId,done}){
  const path="/api/salons/"+salonId+"/photos";
  const [config,configure]=useState(null), [items,set]=useState([]), [category,choose]=useState("Other");
  const [error,report]=useState(""),[progress,show]=useState("");
  const [previews,preview]=useState([]);
  const lock=useRef(false);
  function load(){
    report("");
    request(path).then(result=>{configure(result);set(result.items);}).catch(()=>report("Photo management unavailable. Check storage or try again later."));
  }
  useEffect(load,[path]);
  async function run(fn){
    if(lock.current)return;
    lock.current=true;report("");show("Saving…");
    try{await fn();}
    catch(e){report(e.message);}
    finally{lock.current=false;show("");}
  }
  function upload(event,replace){
    const files=Array.from(event.target.files);
    event.target.value="";
    if(!files.length)return;
    run(async()=>{
      if(!replace && files.length+items.length>config.limit)throw Error("Maximum "+config.limit+" photos.");
      if(files.some(f=>f.size>config.bytes||!/^image\/(jpeg|png|webp)$/.test(f.type)))throw Error("Choose JPEG, PNG or WebP up to "+config.bytes/1048576+" MB each.");
      const urls=files.map(f=>URL.createObjectURL(f));
      preview(urls);
      try{
        for(const [i,file] of files.entries()){
          show("Uploading "+(i+1)+" of "+files.length+"…");
          const params=new URLSearchParams({category});
          if(replace)params.set("replace",replace);
          set(await request(path+"?"+params,{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:file}));
        }
      }finally{urls.forEach(url=>URL.revokeObjectURL(url));preview([]);}
    });
  }
  const picker=(text,id,camera=false)=><label className="button button-quiet">{text}
    <input type="file" disabled={!config||!!progress} multiple={!id&&!camera} accept="image/jpeg,image/png,image/webp"
      capture={camera?"environment":undefined} onChange={e=>upload(e,id)}/></label>;
  return <section className="photo-manager owner-gallery">
    {!items.length && <div className="cover-slot">{picker(<><b>+</b>Add cover photo<small>Front of salon or interior</small></>)}</div>}
    <div className="op-title"><h2>Gallery</h2>{picker("Add photos")}</div>
    {items.length<2 && <div className="gallery-slots">{[0,1].map(i=><React.Fragment key={i}>{picker(<><b>+</b>Upload photo</>)}</React.Fragment>)}</div>}
    <small>Use clear, real photos. You can change them anytime.</small>
    {config && <>
      <label className="field">Category<select value={category} onChange={e=>choose(e.target.value)}>{config.categories.map(c=><option key={c}>{c}</option>)}</select></label>
      <small>{items.length} / {config.limit} · JPEG, PNG or WebP · {config.bytes/1048576} MB each</small>
      {picker("Camera",null,true)}
      {previews.map(src=><img key={src} src={src} alt="Uploading"/>)}
      {progress && <p role="status">{progress}</p>}
      {items.map(({id,category},i)=>{
        const change=position=>run(async()=>set(await request(path+"/"+id,position===null?{method:"DELETE"}:{method:"PATCH",body:JSON.stringify({position})})));
        return <fieldset disabled={!!progress} key={id}>
          <legend>{i?"Gallery":"Cover photo"} · {category}</legend>
          <Cover src={photoUrl(id)}/>
          <div>{i>0&&<button onClick={()=>change(0)}>Set as cover</button>}
          {i>0&&<button onClick={()=>change(i-1)}>Earlier</button>}
          {i<items.length-1&&<button onClick={()=>change(i+1)}>Later</button>}
          {picker("Replace",id)}
          <button onClick={()=>window.confirm("Delete this photo?")&&change(null)}>Delete</button></div>
        </fieldset>;
      })}
    </>}
    {error&&<><p role="alert">{error}</p><button className="button" onClick={load}>Reload photos</button></>}
    <button className="op-primary" disabled={!!progress} onClick={done}>Done</button>
  </section>;
}
