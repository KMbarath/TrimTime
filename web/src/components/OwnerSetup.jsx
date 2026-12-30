import React,{useState,useEffect} from "react";
import {request} from "../api.js";
import "./owner-setup.css";

export function Setup({title,back,children}){
  return <section className="owner-page setup"><header><button type="button" aria-label="Back" onClick={back}>‹</button><h1>{title}</h1></header>{children}</section>
}
const days=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
export function NewBarber({branches,current,services,save,back,busy,feedback}){
  const [branch,set]=useState(current),[custom,toggle]=useState(false),[avatar,photo]=useState(""),[error,report]=useState("");
  const [reading,read]=useState(false);
  async function select(file){
    if(!file)return;
    read(true);report("");
    try{
      if(file.size>5242880||!/^image\/(jpeg|png|webp)$/.test(file.type))throw Error();
      const img=await createImageBitmap(file),canvas=document.createElement("canvas"),size=Math.min(img.width,img.height);
      canvas.width=canvas.height=192;
      canvas.getContext("2d").drawImage(img,(img.width-size)/2,(img.height-size)/2,size,size,0,0,192,192);
      img.close();photo(canvas.toDataURL("image/webp",.82));
    }catch{report("Choose a valid JPEG, PNG or WebP under 5 MB.")}finally{read(false)}
  }
  return <Setup title="Add barber" back={back}><form onSubmit={e=>{
    e.preventDefault();const f=new FormData(e.currentTarget);
    save({name:f.get("name").trim(),contactPhone:f.get("phone"),avatar,branchId:branch,serviceIds:f.getAll("skill"),useBusinessHours:!custom,
      schedules:days.flatMap((day,weekday)=>f.has(day)?[{weekday,startsAt:f.get(day+"start"),endsAt:f.get(day+"end")}]:[])});
  }}>
    <label className="portrait">{avatar?<img src={avatar} alt="Barber"/>:<svg viewBox="0 0 24 24"><path d="M3 7h5l2-3h4l2 3h5v13H3Z"/><circle cx="12" cy="13" r="4"/></svg>}Profile photo (optional)<input hidden type="file" accept="image/jpeg,image/png,image/webp" disabled={reading} onChange={e=>select(e.target.files[0])}/></label>
    {error&&<small role="alert">{error}</small>}
    <label>Barber name<input required name="name" maxLength="100" placeholder="Enter name"/></label>
    <label>Mobile number<span className="line">+91<input name="phone" required type="tel" placeholder="Enter mobile number"/></span></label>
    <label>Branch<select required value={branch||""} onChange={e=>set(e.target.value)}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    <h2>Services this barber can perform</h2>
    <div className="skills" key={branch}>{services.filter(x=>!x.branchId||x.branchId===branch).map(x=><label key={x.id}><input type="checkbox" name="skill" value={x.id}/>{x.name}</label>)}</div>
    <small>No selection allows all services. Login requires separate account linking.</small>
    <label className="line"><strong>Use salon business hours</strong><input type="checkbox" checked={!custom} onChange={()=>toggle(!custom)}/></label>
    {custom&&[1,2,3,4,5,6,0].map(i=><div className="line" key={i}><input type="checkbox" aria-label={days[i]} defaultChecked={i!==0} name={days[i]}/>{days[i]}{["start","end"].map((k,j)=><input key={k} lang="en-US" type="time" aria-label={days[i]+k} name={days[i]+k} defaultValue={j?"21:00":"09:00"}/>)}</div>)}
    {feedback}<button className="save" disabled={busy||reading||!branch}>Add barber</button>
  </form></Setup>
}

function Status({branch:b}){
  const [hours,set]=useState(null);
  useEffect(()=>{let live=true;request("/api/me/salons/"+b.salonId+"/branches/"+b.id+"/working-hours").then(h=>live&&set(h)).catch(()=>{});return()=>{live=false}},[b.id]);
  if(!hours)return null;
  const time=new Date().toLocaleString("en-GB",{timeZone:b.timezone||"Asia/Kolkata",weekday:"short",hour:"2-digit",minute:"2-digit"});
  const t=time.slice(-5),open=b.active!==false&&hours.some(h=>Number(h.weekday)===days.indexOf(time.slice(0,3))&&h.opensAt.slice(0,5)<=t&&t<h.closesAt.slice(0,5));
  return <small className={open?"open":""}>{open?"Open":"Closed"}</small>
}
export function BranchList({branches,data,choose,add,back}){
  return <Setup title="My branches" back={back}>{branches.map(b=>{
    const count=items=>items.filter(x=>x.salonId===b.salonId&&(!x.branchId||x.branchId===b.id)&&x.active!==false).length;
    return <article key={b.id}><button className="line" onClick={()=>choose(b,false)}><svg viewBox="0 0 24 24"><path d="M2 9l3-6h14l3 6v3H2ZM4 12v9h16v-9M10 21v-6h4v6"/></svg><strong>{b.name}<small>{[b.locality,b.city].filter(Boolean).join(", ")||b.address}</small></strong><Status branch={b}/></button>
    <div className="stats">{[[b.chairCount??"—","Chairs"],[count(data.barbers),"Barbers"],[count(data.services),"Services"]].map(([n,label])=><strong key={label}>{n}<small>{label}</small></strong>)}</div>
    <button className="manage" onClick={()=>choose(b,true)}>Manage branch</button></article>})}
    {add&&<button className="save" onClick={add}>＋ Add new branch</button>}</Setup>
}
export function BranchForm({back,branches,current,location,save,busy,error,chairs}){
  const [count,set]=useState(chairs?.chairCount??1),[source,pick]=useState(current),[off,disable]=useState(chairs?.unavailableChairs||[]);
  return <Setup title={chairs?"Manage chairs":"Add new branch"} back={back}><form onSubmit={e=>{
    e.preventDefault();const f=new FormData(e.currentTarget);
    save(chairs?{chairCount:count,unavailableChairs:off.filter(i=>i<=count)}:{name:f.get("name").trim(),chairCount:count,copyServicesFrom:f.has("services")?source:null,copyHoursFrom:f.has("hours")?source:null});
  }}>
  {chairs?<h2>{chairs.name}</h2>:<><label>Branch name<input required name="name" placeholder="e.g. Studio 18 – Adyar"/></label>{location}</>}
  <div className="line"><strong>Number of chairs<small>Service seats</small></strong><button type="button" disabled={count<=1} onClick={()=>set(count-1)}>−</button>{count}<button type="button" disabled={count>=500} onClick={()=>set(count+1)}>＋</button></div>
  {chairs?<><small>Checked chairs are available.</small><div className="skills">{Array.from({length:count},(_,i)=>i+1).map(i=><label key={i}><input type="checkbox" checked={!off.includes(i)} onChange={()=>disable(off.includes(i)?off.filter(n=>n!==i):[...off,i])}/>Chair {i}</label>)}</div></>:branches.length>0&&<aside><h2>Save setup time</h2>
  <select aria-label="Copy from branch" value={source} onChange={e=>pick(e.target.value)}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select>
  <label className="line"><input type="checkbox" name="services"/>Copy services and prices</label>
  <label className="line"><input type="checkbox" name="hours"/>Copy business hours</label></aside>}
  {error&&<p role="alert">{error}</p>}<button disabled={busy} className="save">{chairs?"Save chairs":"Create branch"}</button></form></Setup>
}
