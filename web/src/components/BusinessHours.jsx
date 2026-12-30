import React,{useState} from "react";
import "./business-hours.css";

const days=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const defaults={opensAt:"09:00",closesAt:"21:00"};
const times=({opensAt,closesAt})=>({opensAt,closesAt});
const valid=p=>p.opensAt && p.closesAt && p.opensAt<p.closesAt;

function TimePair({period,label,change,disabled,common}){
  return ["opensAt","closesAt"].map((key,index)=>{
    const title=index?"Closing time":"Opening time";
    const input=<input key={key} lang="en-US" type="time" aria-label={label+" "+title} value={period[key]}
      disabled={disabled} onChange={e=>change({...period,[key]:e.target.value})}/>;
    return common?<label key={key}>{title}{input}</label>:input;
  });
}

export default function BusinessHours({initial,onSave,onBack,busy,branch}){
  const [common,setCommon]=useState(()=>{
    const counts=new Map();
    for(const p of initial){
      const key=p.opensAt+"-"+p.closesAt;
      const entry=counts.get(key)||{period:p,count:0};
      entry.count++;
      counts.set(key,entry);
    }
    return times([...counts.values()].sort((a,b)=>b.count-a.count)[0]?.period||defaults);
  });
  const [week,setWeek]=useState(()=>days.map((_,i)=>{
    const weekday=(i+1)%7;
    const periods=initial.filter(p=>Number(p.weekday)===weekday).map(times);
    return {weekday,open:!!periods.length,periods:periods.length?periods:[common]};
  }));
  const [error,setError]=useState("");
  function update(i,changes){
    setError("");
    setWeek(old=>old.map((d,j)=>j===i?{...d,...changes}:d));
  }
  function apply(){
    if(!valid(common))return setError("Choose a closing time after opening.");
    if(week.some(d=>d.periods.length>1)&&!window.confirm("Replace split shifts with these hours on all seven days?"))return;
    setError("");
    setWeek(week.map(d=>({...d,open:true,periods:[common]})));
  }
  function save(e){
    e.preventDefault();
    if(busy)return;
    const hours=[];
    for(const [i,d] of week.entries()){
      if(!d.open)continue;
      const sorted=[...d.periods].sort((a,b)=>a.opensAt.localeCompare(b.opensAt));
      for(const [j,p] of sorted.entries()){
        if(!valid(p))return setError(days[i]+" needs a closing time after opening.");
        if(j&&sorted[j-1].closesAt>p.opensAt)return setError(days[i]+" has overlapping hours.");
        hours.push({...p,weekday:d.weekday});
      }
    }
    setError("");
    onSave(hours);
  }
  return <form className="business-hours" onSubmit={save}>
    <header><button type="button" disabled={busy} aria-label="Back to business settings" onClick={onBack}>
      <svg width="20" height="22" viewBox="0 0 20 22" aria-hidden="true"><path d="M14 3 6 11l8 8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"/></svg>
    </button><h1>Business hours</h1></header>
    <p>{branch||"When is your salon open?"}</p>
    <fieldset disabled={busy}>
      <div className="hours-common">
        <h2><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l-3 3"/></svg>Set common hours</h2>
        <TimePair label="Common" common period={common} change={setCommon}/>
        <button type="button" onClick={apply}>Apply to all days</button>
      </div>
      <h2>Weekly schedule</h2>
      <div className="hours-line hours-label"><span>Day</span><span>Opens</span><span>Closes</span><span>Open</span></div>
      {week.map((day,i)=><div className="hours-day" key={day.weekday}>
        {day.periods.map((period,j)=><div className="hours-line" key={j}>
          {j===0?<button type="button" className="hours-name" aria-label={"Add split shift for "+days[i]} disabled={!day.open}
            onClick={()=>update(i,{periods:[...day.periods,{opensAt:"",closesAt:""}]})}>{days[i]}<sup>+</sup></button>:<span/>}
          <TimePair label={days[i]+(j?" shift "+(j+1):"")} period={period} disabled={!day.open}
            change={next=>update(i,{periods:day.periods.map((p,k)=>k===j?next:p)})}/>
          {j===0?<label className="hours-toggle"><input aria-label={days[i]+" open"} type="checkbox" checked={day.open} onChange={e=>update(i,{open:e.target.checked})}/></label>:
            <button type="button" aria-label={"Remove extra "+days[i]+" shift"} onClick={()=>update(i,{periods:day.periods.filter((p,k)=>k!==j)})}>×</button>}
        </div>)}
      </div>)}
    </fieldset>
    {error&&<div role="alert">{error}</div>}
    <button type="submit" disabled={busy}>{busy?"Saving…":"Save business hours"}</button>
  </form>;
}
