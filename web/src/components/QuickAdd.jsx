import React, {useEffect,useRef} from "react";
import "./quick-add.css";

const setup = [
  ["service","Add service","owner-team","M8 8l12 12M8 16 20 4M9 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0"],
  ["hours","Business hours","owner-salons","M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l-3 3"],
  ["barber","Add barber","owner-schedules","M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 21a8 8 0 0 1 11-7M18 14v7m-3.5-3.5h7"],
  ["chair","Add chair","owner-salons","M5 10V6q0-3 3-3h8q3 0 3 3v4M5 19v2m14-2v2M3 17v-5a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v5q0 2-2 2H5q-2 0-2-2Z"],
  ["photos","Salon photos","owner-photos","M13 3H5Q2 3 2 6v13q0 3 3 3h13q3 0 3-3v-7M5 22l10-10 6 6M10 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0M19 2v6m-3-3h6"],
  ["branch","Add branch","owner-salons","M2 8l4-5h12l4 5v2a3.3 3.3 0 0 1-6.7 0 3.3 3.3 0 0 1-6.6 0A3.3 3.3 0 0 1 2 10ZM2 8h20M4 13v7q0 2 2 2h12q2 0 2-2v-7M10 22v-6h4v6"]
];
const daily = [
  ["walk","Walk-in","owner-queue","M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M2 21a6.5 6.5 0 0 1 13 0M21 8a2.8 2.8 0 1 1-5.6 0A2.8 2.8 0 1 1 21 8M16 14q6 0 6 6"],
  ["appointment","Appointment","owner-appointments","M12 22H5q-2 0-2-2V6q0-2 2-2h14q2 0 2 2v6M3 10h18M8 2v5m8-5v5m3 8v7m-3.5-3.5h7"],
  ["away","Break / leave","owner-time-away","M3 8h14v8q0 5-5 5H8q-5 0-5-5ZM17 9h1a4 4 0 0 1 0 8h-1M6 2v2m4-2v2m4-2v2"]
];

export default function QuickAdd({salon,onChoose,onClose}){
  const close=useRef(null);
  useEffect(()=>{
    const previous=document.activeElement;
    const overflow=document.body.style.overflow;
    document.body.style.overflow="hidden";
    close.current.focus({preventScroll:true});
    const escape=e=>{if(e.key==="Escape")onClose()};
    document.addEventListener("keydown",escape);
    return ()=>{
      document.removeEventListener("keydown",escape);
      document.body.style.overflow=overflow;
      previous?.focus({preventScroll:true});
    };
  },[onClose]);
  function tile([id,label,page,path]){
    if(id==="branch"&&salon.branchId)return null;
    const content=<><span><svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg></span>{label}</>;
    if(!page)return <div className="quick-tile quick-pending" key={id}>{content}<small>Coming soon</small></div>;
    return <button type="button" className="quick-tile" key={id} onClick={()=>onChoose({id,page})}>{content}</button>;
  }
  return <div className="quick-overlay" onClick={e=>{if(e.target===e.currentTarget)onClose()}}>
    <div className="quick-brand" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="26" height="26" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round"><path d={setup[0][3]}/></svg>
      <strong>Trim<span>Time</span></strong>
      {typeof salon.isOpen==="boolean"&&<small data-open={salon.isOpen}>{salon.isOpen?"Open":"Closed"}</small>}
    </div>
    <section id="quick-add" role="dialog" aria-labelledby="quick-title">
      <div className="quick-top"><h2 id="quick-title">Quick add</h2>
        <button type="button" aria-label="Close quick add" ref={close} onClick={onClose}>×</button>
      </div>
      <p>Manage your salon in a few taps.</p>
      <h3>Salon setup</h3><div className="quick-add-grid">{setup.map(tile)}</div>
      <h3>Daily operations</h3><div className="quick-add-grid daily">{daily.map(tile)}</div>
    </section>
  </div>;
}
