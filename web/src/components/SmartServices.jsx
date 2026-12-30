import {ServiceEditor} from "./ServiceEditor.jsx";
import React, {useRef,useState} from "react";
import {request} from "../api.js";
import {formatCurrency} from "./ui.jsx";

// Illustrative INR and minutes. Unisex includes both collections.
const templates = [
  ["Haircuts & styling", [
    ["Haircut",200,30],["Hair wash",100,15],["Blow dry",250,25],
    ["Fade haircut",300,40,"men"],["Layer cut",500,45,"women"],["Kids haircut",150,20]
  ]],
  ["Beard & shave", [
    ["Haircut + Beard",300,45,"men"],["Beard trim",100,15,"men"],["Clean shave",120,20,"men"],["Beard styling",180,25,"men"]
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

export default function SmartServices({salon,branchId,catalog,categories,back,refresh,finish,draft,onCustomSaved}){
  const label=(salon.category||salon.businessCategory||"").toLowerCase();
  const [mode,setMode]=useState(/women/.test(label)?"women":/men|barber/.test(label)?"men":"unisex");
  const [rows,setRows]=useState(draft||defaults);
  const [search,filter]=useState("");
  const [error,report]=useState("");
  const [progress,show]=useState("");
  const [saved,setSaved]=useState([]);
  const lock=useRef(false);
  const [expanded,expand]=useState(false);
  const [editing,setEditing]=useState(false);
  const [creatingOffer,setCreatingOffer]=useState(false);
  const [offerName,setOfferName]=useState("");
  const [offerCategory,setOfferCategory]=useState("Combo deals");
  const [offerPrice,setOfferPrice]=useState("");
  const [offerValidFrom,setOfferValidFrom]=useState("");
  const [offerValidUntil,setOfferValidUntil]=useState("");
  const [offerServiceIds,setOfferServiceIds]=useState([]);
  const [offerError,setOfferError]=useState("");
  const known=new Set([...catalog.map(s=>key(s.name)),...saved]);
  const visible=rows.filter(r=>((mode==="unisex"||!r.audience||r.audience===mode)
    &&key(r.name+" "+r.group).includes(key(search))));
  const available=visible.filter(r=>!known.has(key(r.name)));
  const selected=rows.filter(r=>r.selected&&!saved.includes(key(r.name)));

  const update=(row,patch)=>{report("");setRows(old=>old.map(r=>r.id===row.id?{...r,...patch}:r));};
  const busy=!!progress;
  function custom(){setEditing(true);window.scrollTo(0,0)}
  if(editing)return <ServiceEditor categories={categories} salonId={salon.id} branchId={branchId} catalog={catalog}
    back={()=>setEditing(false)} saved={result=>onCustomSaved(result,rows.map(r=>key(r.name)===key(result.name)?{...r,selected:false}:r))}/>;
  const offerServices=catalog.filter(service=>service.active!==false);
  const selectedOfferServices=offerServices.filter(service=>offerServiceIds.includes(service.id));
  const offerRegularPrice=selectedOfferServices.reduce((total,service)=>
    total+Number(service.priceInr??service.price??0),0);
  async function submitOffer(event){
    event.preventDefault();
    setOfferError("");
    if(offerServiceIds.length<2)return setOfferError("Choose at least two services.");
    if(!offerName.trim())return setOfferError("Enter an offer name.");
    const price=Number(offerPrice);
    if(!Number.isFinite(price)||price<=0||price>=offerRegularPrice)
      return setOfferError("Combo price must be lower than the regular service total.");
    show("Saving combo offer…");
    try{
      await request("/api/offers",{method:"POST",body:JSON.stringify({
        salonId:salon.id,branchId:branchId||null,name:offerName.trim(),category:offerCategory.trim()||"Combo deals",
        serviceIds:offerServiceIds,offerPriceInr:price,validFrom:offerValidFrom||null,
        validUntil:offerValidUntil||null,active:true
      })});
      await refresh();
      setCreatingOffer(false);
      setOfferName("");setOfferCategory("Combo deals");setOfferPrice("");
      setOfferValidFrom("");setOfferValidUntil("");setOfferServiceIds([]);
      setProgress("");setOfferError("");
    }catch(error){
      setProgress("");setOfferError(error.message);
    }
  }
  if(creatingOffer)return <form className="owner-page smart-services smart-offer-creator" onSubmit={submitOffer} noValidate>
    <header><button type="button" aria-label="Back to add services" disabled={busy} onClick={()=>{setCreatingOffer(false);setOfferError("");}}>‹</button><h1>Create combo offer</h1></header>
    <p>Choose existing services and set a discounted price for the bundle.</p>
    <fieldset disabled={busy}>
    {offerServices.length<2&&<p className="smart-offer-requirement">
      Add at least two active services to this salon before you can create a combo offer.
    </p>}
      <label className="smart-offer-field">Offer name
        <input required maxLength={100} value={offerName} onChange={event=>setOfferName(event.target.value)} placeholder="e.g. Weekend refresh"/>
      </label>
      <label className="smart-offer-field">Category
        <input required maxLength={60} value={offerCategory} onChange={event=>setOfferCategory(event.target.value)} placeholder="e.g. Hair & beard"/>
      </label>
      <section className="smart-offer-services">
        <div className="smart-tools"><h2>Choose services</h2><small>{offerServiceIds.length} selected</small></div>
        {offerServices.map(service=>{
          const checked=offerServiceIds.includes(service.id);
          return <label className="smart-offer-service" key={service.id}>
            <input type="checkbox" checked={checked} onChange={()=>setOfferServiceIds(current=>
              checked?current.filter(id=>id!==service.id):[...current,service.id])}/>
            <span>{service.name}<small>{service.durationMinutes??service.duration??"—"} min</small></span>
            <strong>{formatCurrency(service.priceInr??service.price)}</strong>
          </label>;
        })}
        {!offerServices.length&&<p>No active services found. Add services first, then create the combo.</p>}
      </section>
      <p className="smart-offer-total">Regular total <strong>{offerServiceIds.length?formatCurrency(offerRegularPrice):"Select services"}</strong></p>
      <label className="smart-offer-field">Combo price (₹)
        <input type="number" min="0.01" max={offerRegularPrice>0?(offerRegularPrice-.01).toFixed(2):undefined}
          step="0.01" inputMode="decimal" required value={offerPrice} onChange={event=>setOfferPrice(event.target.value)}/>
      </label>
      <div className="smart-offer-dates">
        <label className="smart-offer-field">Starts (optional)
          <input type="date" value={offerValidFrom} onChange={event=>setOfferValidFrom(event.target.value)}/>
        </label>
        <label className="smart-offer-field">Ends (optional)
          <input type="date" min={offerValidFrom||undefined} value={offerValidUntil} onChange={event=>setOfferValidUntil(event.target.value)}/>
        </label>
      </div>
    </fieldset>
    <footer><small>{offerError&&<span role="alert">{offerError}</span>}</small>
      <button type="submit" disabled={busy||offerServices.length<2||offerServiceIds.length<2||!offerName.trim()}>
        {busy?"Saving…":"Create combo offer"}
      </button>
    </footer>
  </form>;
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
        setRows(old=>old.map(x=>x.id===r.id?{...x,selected:false}:x));
      }
      await refresh();
      finish(saved.length+added.length);
    }catch(err){
      report((added.length?added.length+" saved. ":"")+err.message);
      await refresh().catch(()=>{});
      setRows(old=>old.map(r=>added.includes(key(r.name))?{...r,selected:false}:r));
    }finally{lock.current=false;show("");}
  }

  const popular=["Haircut","Beard trim","Haircut + Beard","Hair wash","Facial","Layer cut","Blow dry"];
  const suggestions=visible;
  const featured=[...suggestions].sort((a,b)=>{
    const rank=r=>(known.has(key(r.name))?100:0)+(popular.includes(r.name)?popular.indexOf(r.name):20);
    return rank(a)-rank(b);
  }).slice(0,5);
  const rest=suggestions.filter(r=>!featured.includes(r));
  const groups=[[search?"Search results":"Popular services",featured],
    ...templates.map(([title])=>[title,rest.filter(r=>r.group===title)])];
  const shown=expanded||search?available:available.filter(r=>featured.includes(r));
  const checked=shown.length>0&&shown.every(r=>r.selected);
  return <form className="owner-page smart-services" onSubmit={submit} noValidate>
    <header><button type="button" aria-label="Back" disabled={busy} onClick={back}>‹</button><h1>Add services</h1></header>
    <p>Choose services your salon offers.</p>
    <fieldset disabled={busy}>
      <div className="smart-tabs">
        <label>Suggested<select aria-label="Suggested services by salon type" value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="men">Men’s</option><option value="women">Women’s</option><option value="unisex">Unisex</option>
        </select></label>
        <button type="button" onClick={custom}>+ Custom service</button>
      </div>
      <button type="button" className="smart-custom smart-create-offer" disabled={busy}
        onClick={()=>{setOfferError("");setCreatingOffer(true);window.scrollTo(0,0);}}>
        <span aria-hidden="true">%</span><strong>Create combo offer<small>Bundle services at a discounted price.</small></strong><span>›</span>
      </button>
      <div className="smart-find"><input type="search" value={search} onChange={e=>filter(e.target.value)} placeholder="Search services" aria-label="Search services" onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}}/>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg></div>
      {selected.some(r=>!visible.includes(r))&&<button className="op-link" type="button" onClick={()=>{filter("");setMode("unisex");expand(true)}}>Show all selected services</button>}
      {!suggestions.length&&<p>No matches. Add a custom service below.</p>}
      {groups.map(([group,items],i)=>items.length>0&&(i===0||search||expanded)&&<section key={group}>
        <div className="smart-tools"><h2>{group}</h2>{i===0&&<button type="button" disabled={!shown.length} onClick={()=>setRows(rows.map(r=>shown.includes(r)?{...r,selected:!checked}:r))}>{checked?"Deselect all":"Select all"}</button>}</div>
        <div className="smart-line smart-label"><span>Service</span><span>Price (₹)</span><span>Minutes</span></div>
        {items.map(r=>{
          const exists=known.has(key(r.name));
          return <div key={r.id} className="smart-line smart-item" data-checked={r.selected&&!exists}>
            <label><input type="checkbox" checked={r.selected&&!exists} disabled={exists} aria-label={"Select "+(r.name||"custom service")} onChange={()=>update(r,{selected:!r.selected})}/>
              {r.name}</label>
            {exists?<small>Already added</small>:<>
              <input aria-label={(r.name||"Custom")+" price"} type="number" min="0" step="0.01" inputMode="decimal" value={r.price} onChange={e=>update(r,{price:e.target.value,selected:true})}/>
              <input aria-label={(r.name||"Custom")+" minutes"} type="number" min="1" step="1" inputMode="numeric" value={r.duration} onChange={e=>update(r,{duration:e.target.value,selected:true})}/>
            </>}
          </div>;
        })}
      </section>)}
      {!search&&rest.length>0&&<button type="button" className="smart-more" aria-expanded={expanded} onClick={()=>expand(!expanded)}>{expanded?"Show fewer suggestions":"More suggestions ("+rest.length+")"}</button>}
      <button type="button" className="smart-custom" onClick={custom}><span>⊕</span><strong>Add custom service<small>Create a service not listed above.</small></strong><span>›</span></button>
    </fieldset>
    <footer><small>{selected.length} service{selected.length===1?"":"s"} selected</small>{error&&<div role="alert">{error}</div>}<button type="submit" disabled={busy||!selected.length}>{progress||"Add selected services ("+selected.length+")"}</button></footer>
  </form>;
}
