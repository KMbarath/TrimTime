import React,{useState,useRef} from "react";
import {request} from "../api.js";
import "./service-editor.css";

const minutes=item=>item.durationMinutes??item.duration;
const price=item=>item.priceInr??item.price;
const key=name=>name.trim().replace(/\s+/g," ").toLowerCase();
const scissors=<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="6" r="3"/><circle cx="5" cy="18" r="3"/><path d="m7 8 14 10M7 16 21 6"/></svg>;
export function ServiceEditor({item,categories,catalog,salonId,branchId,back,saved}){
  const [duration,setDuration]=useState(minutes(item||{})??30),[active,toggle]=useState(item?.active!==false);
  const [error,report]=useState(""),[busy,setBusy]=useState(false);
  const lock=useRef(false);
  async function save(event){
    event.preventDefault();
    if(lock.current)return;
    const remove=event.nativeEvent.submitter?.value==="remove";
    const f=new FormData(event.currentTarget),name=f.get("name").trim(),amount=f.get("price");
    if(remove){
      if(!window.confirm("Remove from booking? The service will stay in Inactive for history and can be restored."))return;
    }else{
      if(!name)return report("Enter a service name.");
      if(catalog.some(s=>s.id!==item?.id&&key(s.name)===key(name)))return report("Service already exists. Check inactive services too.");
      if(!/^\d+(\.\d{1,2})?$/.test(amount)||Number(amount)>=1e10)return report("Enter a non-negative price with up to two decimal places.");
      if(!Number.isInteger(+duration)||+duration<=0)return report("Enter a positive whole number of minutes.");
      if(item?.active&&!active&&!window.confirm("Hide this service from new bookings?"))return;
    }
    const body=remove?{active:false}:{name,price:+amount,duration:+duration,categoryId:f.get("categoryId")||null,description:f.get("description").trim(),active,...(!item?{salonId,branchId}:{})};
    lock.current=true;setBusy(true);report("");
    try{
      const result=await request("/api/services"+(item?"/"+item.id:""),{method:item?"PATCH":"POST",body:JSON.stringify(body)});
      await saved(result);
    }catch(e){report(e.message)}finally{lock.current=false;setBusy(false)}
  }
  const number=<input aria-label="Duration in minutes" type="number" inputMode="numeric" min="1" step="1" required value={duration} onChange={e=>setDuration(e.target.value)}/>;
  return <form className="owner-page service-ui" onSubmit={save}>
    <header><button aria-label="Back" type="button" disabled={busy} onClick={back}>‹</button><h1>{item?"Edit service":"Custom service"}</h1>{item&&<Badge item={item}/>}</header>
    {item?<div className="svc-summary">{scissors}<strong>{item.name}<small>{categories.find(c=>c.id===item.categoryId)?.name||"Other"}</small></strong><b>₹{price(item)}<small>{minutes(item)} min</small></b></div>:scissors}
    <label>Service name<input name="name" placeholder="e.g. Premium haircut" defaultValue={item?.name} required/></label>
    <label>Category<select name="categoryId" defaultValue={item?.categoryId||""}><option value="">Uncategorized</option>{categories.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></label>
    <div className="svc-pair"><label>{item?"Price":"Service price"} (₹)<input name="price" type="number" step="0.01" min="0" inputMode="decimal" required placeholder="Enter price" defaultValue={item?price(item):""}/></label>
    {item&&<label>Duration (min){number}</label>}</div>
    <div>{!item&&<span>Estimated duration</span>}<div className="svc-times">{[10,15,20,30,45,60].map(t=><button type="button" key={t} aria-pressed={+duration===t} onClick={()=>setDuration(t)}>{t} min</button>)}</div>
    {!item&&<>{number}<small>Choose a duration or enter your own minutes.</small></>}</div>
    <label>Description (optional)<textarea name="description" rows="2" maxLength={1000} placeholder="Enter service details" defaultValue={item?.description||""}/></label>
    <label className="svc-toggle"><strong>Available for booking<small>{item?"Turn off to temporarily hide this service.":"Customers can select this service."}</small></strong><input type="checkbox" checked={active} onChange={e=>toggle(e.target.checked)}/></label>
    {item&&<small className="svc-note">Price and duration changes apply to new bookings. Existing confirmed bookings remain unchanged.</small>}
    {error&&<p role="alert">{error}</p>}
    <button className="svc-save" disabled={busy}>{busy?"Saving…":item?"Save changes":"Create service"}</button>
    {item&&item.active!==false&&<button className="svc-remove" value="remove" formNoValidate disabled={busy}>Remove service</button>}
  </form>
}
function Badge({item}){return <small className={item.active===false?"svc-off":"svc-on"}>{item.active===false?"Inactive":"Active"}</small>}
export function ServiceCard({item,category,edit}){
  return <button className="svc-card" onClick={edit} aria-label={"Edit "+item.name}>
    {scissors}<strong>{item.name}<small>{category} · {minutes(item)} min</small></strong>
    <b>₹{price(item)}<Badge item={item}/></b>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16 13-13q1-1 3 1t1 3L8 20l-5 1zM14 6l4 4"/></svg>
  </button>
}
