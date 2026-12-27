import React, {useRef,useState} from "react";
import {request} from "../api.js";

// Illustrative INR and minutes. Unisex includes both collections.
const templates = [
  ["Haircuts & styling", [
    ["Haircut",200,30],["Hair wash",100,15],["Blow dry",250,25],
    ["Fade haircut",300,40,"men"],["Layer cut",500,45,"women"],["Kids haircut",150,20]
  ]],
  ["Beard & shave", [
    ["Beard trim",100,15,"men"],["Clean shave",120,20,"men"],["Beard styling",180,25,"men"]
  ]],
  ["Hair care & colour", [
    ["Head massage",200,20],["Hair spa",650,45],["Root touch-up",550,40],["Hair colouring",950,75]
  ]],
  ["Skin & beauty", [
    ["Facial",750,50],["Clean-up",350,30],["Eyebrow threading",60,10,"women"],
    ["Full arms waxing",350,30,"women"],["Manicure",400,35,"women"],["Pedicure",500,45,"women"]
  ]]
];
const defaults=templates.flatMap(([group,items])=>items.map(([name,price,duration,audience])=>({
  id:name,name,price,duration,group,audience,selected:false
})));
const key=name=>name.trim().replace(/\s+/g," ").toLowerCase();

export default function SmartServices({salon,branchId,catalog,categories,back,refresh,finish,heading}){
  const label=(salon.category||salon.businessCategory||"").toLowerCase();
  const [mode,setMode]=useState(/women/.test(label)?"women":/men|barber/.test(label)?"men":"unisex");
  const [rows,setRows]=useState(defaults);
  const [search,filter]=useState("");
  const [error,report]=useState("");
  const [progress,show]=useState("");
  const [saved,setSaved]=useState([]);
  const lock=useRef(false);
  const serial=useRef(0);
  const known=new Set([...catalog.map(s=>key(s.name)),...saved]);
  const visible=rows.filter(r=>r.custom||((mode==="unisex"||!r.audience||r.audience===mode)
    &&key(r.name+" "+r.group).includes(key(search))));
  const available=visible.filter(r=>!known.has(key(r.name)));
  const selected=rows.filter(r=>r.selected&&!saved.includes(key(r.name)));
  const all=available.length>0&&available.every(r=>r.selected);
  const update=(row,patch)=>{report("");setRows(old=>old.map(r=>r.id===row.id?{...r,...patch}:r));};
  const busy=!!progress;
  function custom(){
    const id="custom-"+ ++serial.current;
    setRows(old=>[{id,custom:true,group:"Custom",name:"",duration:30,price:"",selected:true},...old]);
    filter("");report("");
    requestAnimationFrame(()=>document.getElementById(id)?.focus());
  }
  async function submit(e){
    e.preventDefault();
    if(lock.current||!selected.length)return;
    const seen=new Set(known);
    for(const r of selected){
      const name=key(r.name);
      if(!name)return report("Enter a name for each custom service.");
      if(seen.has(name))return report(r.name+" already exists. Check selected and inactive services.");
      seen.add(name);
      if(r.price===""||!Number.isFinite(+r.price)||+r.price<0||!/^\d+(\.\d{1,2})?$/.test(String(r.price))||
        !Number.isInteger(+r.duration)||+r.duration<1)return report("Check the price and whole minutes for "+r.name+".");
    }
    lock.current=true;report("");
    const added=[];
    try{
      for(const r of selected){
        show("Adding "+(added.length+1)+" of "+selected.length+"…");
        const categoryId=r.categoryId||categories.find(c=>key(c.name)===key(r.group))?.id||null;
        await request("/api/services",{method:"POST",body:JSON.stringify({
          name:r.name.trim(),price:+r.price,duration:+r.duration,active:true,salonId:salon.id,branchId,categoryId
        })});
        added.push(key(r.name));
        setSaved([...saved,...added]);
        setRows(old=>old.filter(x=>x.id!==r.id||!x.custom).map(x=>x.id===r.id?{...x,selected:false}:x));
      }
      await refresh();
      finish(saved.length+added.length);
    }catch(err){
      report((added.length?added.length+" saved. ":"")+err.message);
      await refresh().catch(()=>{});
      setRows(old=>old.map(r=>added.includes(key(r.name))?{...r,selected:false}:r));
    }finally{lock.current=false;show("");}
  }

  return <form className="owner-page smart-services" onSubmit={submit} noValidate>
    {heading(()=>{if(!busy)back();},<button type="button" disabled={busy} onClick={custom}>＋ Custom</button>)}
    <fieldset disabled={busy}>
      <div className="op-tabs">{[["men","Men’s"],["women","Women’s"],["unisex","Unisex"]].map(([id,title])=>
        <button type="button" key={id} aria-pressed={mode===id} onClick={()=>setMode(id)}>{title}</button>)}</div>
      <input type="search" value={search} onChange={e=>filter(e.target.value)} placeholder="Search services" aria-label="Search services"/>
      <small>Illustrative prices and times. Edit any suggestion before adding it.</small>
      <div className="smart-tools"><label><input type="checkbox" disabled={!available.length} checked={all} onChange={()=>setRows(rows.map(r=>available.includes(r)?{...r,selected:!all}:r))}/> Select all{search?" results":""}</label>
      <b>{selected.length} selected</b></div>
      {selected.some(r=>!visible.includes(r))&&<button className="op-link" type="button" onClick={()=>{filter("");setMode("unisex");}}>Show all selected services</button>}
      {!visible.length&&<p>No matches. Use ＋ Custom to add your own.</p>}
      {[...new Set(visible.map(r=>r.group))].map(group=><section key={group}>
        <div className="smart-line smart-label"><h2>{group}</h2><span>Price ₹</span><span>Min</span></div>
        {visible.filter(r=>r.group===group).map(r=>{
          const exists=known.has(key(r.name));
          return <div key={r.id} className="smart-line smart-item" data-checked={r.selected&&!exists}>
            <label><input type="checkbox" checked={r.selected&&!exists} disabled={exists&&!r.custom} aria-label={"Select "+(r.name||"custom service")} onChange={()=>update(r,{selected:!r.selected})}/>
              {r.custom?<input id={r.id} aria-label="Custom service name" placeholder="Service name" value={r.name} onChange={e=>update(r,{name:e.target.value})}/>:r.name}</label>
            {exists?<small>Already added</small>:<>
              <input aria-label={(r.name||"Custom")+" price"} type="number" min="0" step="0.01" inputMode="decimal" value={r.price} onChange={e=>update(r,{price:e.target.value,selected:true})}/>
              <input aria-label={(r.name||"Custom")+" minutes"} type="number" min="1" step="1" inputMode="numeric" value={r.duration} onChange={e=>update(r,{duration:e.target.value,selected:true})}/>
            </>}
            {r.custom&&<div className="smart-extra"><select aria-label="Custom category" value={r.categoryId||""} onChange={e=>update(r,{categoryId:e.target.value})}><option value="">Uncategorized</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
              <button className="op-link" type="button" onClick={()=>{report("");setRows(rows.filter(x=>x.id!==r.id));}}>Remove</button></div>}
          </div>;
        })}
      </section>)}
    </fieldset>
    <footer>{error&&<div role="alert">{error}</div>}<button type="submit" disabled={busy||!selected.length}>{progress||"Add Selected Services"}<b>{selected.length}</b></button></footer>
  </form>;
}
