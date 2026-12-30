import React,{useEffect,useState} from "react";
import {request,API_BASE_URL} from "../api.js";
import "./live-flow.css";

const token=n=>n?"T-"+String(n).padStart(3,"0"):"Pending";
export const clock=value=>value?new Date(value).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",hour12:true,timeZone:"Asia/Kolkata"}):"—";
const eta=(data,n)=>n==null?"Pending":clock(data.at+n*60000);
const wait=n=>n==null?"Pending":n+" min";
const countdownLabel=seconds=>{
  if(seconds==null)return "Timer unavailable";
  if(seconds<=0)return "Estimated time reached";
  const hours=Math.floor(seconds/3600),minutes=Math.floor((seconds%3600)/60),remainder=seconds%60;
  return `${hours?String(hours).padStart(2,"0")+":" : ""}${String(minutes).padStart(2,"0")}:${String(remainder).padStart(2,"0")} remaining`;
};
function useQueue(salon,branch,ids=[],barber=""){
  const [state,set]=useState({}),[version,reload]=useState(0);
  const path=salon&&branch&&"/api/engine/salons/"+salon+"/live?"+new URLSearchParams({branchId:branch,services:ids.join(","),barber:barber||""});
  useEffect(()=>{
    if(!path)return;
    let timer,stop=false,delay=8000,seq=0;
    async function poll(){
      clearTimeout(timer);
      const key=++seq;
      if(document.hidden)return;
      try{
        if(!navigator.onLine)throw Error();
        const data=await request(path);
        if(stop||key!==seq)return;
        set({data,path});delay=8000;
      }catch{
        if(stop||key!==seq)return;
        set(old=>({...old,failed:true}));delay=Math.min(60000,delay*2);
      }
      timer=setTimeout(poll,delay);
    }
    poll();
    const events=["online","offline","focus","visibilitychange"];
    events.forEach(e=>window.addEventListener(e,poll));
    return()=>{stop=true;clearTimeout(timer);events.forEach(e=>window.removeEventListener(e,poll))};
  },[path,version]);
  return [state.path===path?state.data:null,!path||state.failed,()=>reload(v=>v+1)];
}
export function Preview({salon,branch,ids,barber,customer=false,book,back}){
  const [data,failed,reload]=useQueue(salon,branch,ids,barber);
  if(!data)return <small>{failed?"Live estimate unavailable":"Checking queue…"}</small>;
  if(!customer)return <div className="lf-preview"><strong>🎟 Next available token · Preview<br/><b>{token(data.preview)}</b></strong>
    <small>Assigned automatically when saved</small>
    {ids.length>0&&<small>{failed?"Last estimate": "Estimated wait"} · {wait(data.minutes)} · Start {eta(data,data.minutes)}</small>}</div>;
  return <section className="lf queue-preview">
    <header><button type="button" aria-label="Back" onClick={back}>‹</button><h2>Live queue</h2><button type="button" aria-label="Refresh queue" onClick={reload}>↻</button></header>
    <div><b>{data.name} · {data.branch}</b><small>{data.address&&data.address+" · "}{data.open?"Open now":"Closed"}</small></div>
    <section className="lf-hero">Estimated waiting time<strong>{data.minutes==null?"Unavailable":"~"+wait(data.minutes)}</strong>
      <div>{data.waiting.length} waiting · {data.serving.length} in service</div></section>
    <b>Now serving · {failed?"Offline — last update":"Live"}</b>
    <div className="lf-grid">{data.serving.map((r,i)=><b key={i}>{token(r.token)}<small>In service</small></b>)}{!data.serving.length&&"No active services"}</div>
    <b>Upcoming tokens</b>
    {data.waiting.slice(0,3).map((r,i)=><div className="lf-row" key={i}><b>{token(r.token)}</b><span>{i?"Waiting":"Up next"}<small>Est. {eta(data,r.minutes)}</small></span>{wait(r.minutes)}</div>)}
    <button type="button" className="lf-light" onClick={book}>Book an appointment instead</button>
    <small>Choose your services below, then continue to add visit details. Estimates change as services progress.</small>
  </section>
}
export function Ticket({visit,branch,salon,services,back}){
  const [data,failed]=useQueue(visit.salonId,visit.branchId);
  const [message,set]=useState("");
  const n=data?.waiting.find(x=>x.token===visit.tokenNumber)?.minutes;
  const waitingIndex=data?.waiting.findIndex(x=>x.token===visit.tokenNumber)??-1;
  const isServing=data?.serving.some(x=>x.token===visit.tokenNumber)??false;
  const position=data
    ? isServing?"Now serving"
      : waitingIndex>=0?`${waitingIndex+1} of ${data.waiting.length} waiting`:"Updating…"
    : failed?"Unavailable":"Loading…";
  const nowServing=data?.serving.map(x=>token(x.token)).join(", ")||"No active service";
  const number=token(visit.tokenNumber);
  async function share(){
    let text="Could not share this token. Please retry.";
    try{
    const result=await request("/api/engine/visits/"+visit.id+"/share",{method:"POST",body:"{}"});
    text=[salon.name,branch?.name,number,"Joined "+clock(visit.createdAt),"Estimated start "+eta(data,n)].filter(Boolean).join(" · ")+"\n"+location.origin+"/#/track-token/"+result.token;
    if(navigator.share)await navigator.share({text});else{await navigator.clipboard.writeText(text);set("Token copied.")}}
    catch(e){if(e.name!=="AbortError")set(text)}
  }
  return <section className="lf lf-ticket"><strong>✓</strong><h1>Token generated!</h1><small>Customer added to the live queue.</small>
    <section className="lf-panel"><b>BYS</b><small>{salon.name} · {branch?.name}</small><hr/>YOUR TOKEN NUMBER
    <strong>{number}</strong><h2>{visit.customer||visit.customerName}</h2>{services.map(s=>s.name).join(", ")}
    <div className="lf-grid"><div>Joined at<br/><b>{clock(visit.createdAt)}</b></div><div>Estimated start<br/><b>{eta(data,n)}</b></div></div>
    <div className="lf-grid lf-ticket-queue">
      <div><small>Now serving</small><b>{nowServing}</b></div>
      <div><small>Your live position</small><b>{position}</b></div>
    </div>
    <mark>{failed?"Offline · ":""}Estimated wait · {wait(n)}</mark></section>
    <small>Your token number stays the same. Your place moves forward as earlier visits finish or are cancelled.</small>
    <div className="lf-grid"><button onClick={share}>↗ Share token</button><button onClick={()=>window.print()}>▣ Print token</button></div>
    {message&&<small>{message}</small>}<button className="lf-purple" onClick={back}>Back to live queue</button></section>
}
export function arrivalLabel(v, fallback) {
  if (!v?.appointmentId) return fallback;
  const life=v.metadata?.lifecycle;
  if (["cancelled","completed","no_show"].includes(v.status)) return v.status==="no_show"?"No-show":v.status;
  if (["serving","paused"].includes(v.status)) return "In service";
  if (life?.needsReview) return "Awaiting salon review";
  if (life?.reviewedAt) return "Reviewed at closing";
  if (v.physicalCheckedIn) return life?.deferredAt?"Late arrival · Waiting":v.status==="waiting"?"Waiting":"Arrived";
  if (life?.deferredAt) return "Deferred";
  if (life?.grace) return "Grace period";
  if (life?.runningLate) return "Running late";
  return v.status==="on_the_way"?"On my way":"Upcoming";
}

export function ArrivalNote({visit}) {
  const life=visit?.metadata?.lifecycle;
  if (!life) return null;
  const time=value=>new Date(value).toLocaleTimeString([], {hour:"numeric",minute:"2-digit",timeZone:life.timezone,timeZoneName:"short"});
  if (life.needsReview || life.reviewedAt) return <p>You checked in before closing. Contact the salon about your unserved booking.</p>;
  if (life.deferredAt) return <p>{visit.physicalCheckedIn
    ? "You joined the end of the queue at check-in. Your original token stays the same."
    : "Reserved priority ended. Check in before "+time(life.closing)+" to join the end of the queue. Service depends on availability."}</p>;
  return !visit.physicalCheckedIn && life.deadline ? <p>Check in by {time(life.deadline)} to keep appointment priority.</p> : null;
}

export function MyToken({cover,visit,salon,services,close,travel,late,arrive,cancel,scan,busy,error,reschedule}){
  const [data,failed,reload]=useQueue(visit.salonId,visit.branchId);
  useEffect(()=>{reload()},[visit.status]);
  const [leaving,confirmLeave]=useState(false);
  const mine=data?.mine?.id===visit.id?data.mine:null;
  const items=mine?.items?.filter(Boolean)||visit.serviceSnapshot||services.filter(s=>visit.serviceIds?.includes(s.id));
  const status=mine?.status||visit.status;
  const startedAt=visit.startedAt||visit.started_at;
  const [timerNow,setTimerNow]=useState(()=>Date.now());
  const servingClockKey=data?.barbers?.map(item=>
    [item.id,item.status,item.token,item.startedAt,item.durationMinutes].join(":")).join("|")||"";
  useEffect(()=>{
    const hasRunningTimer=(status==="serving"&&startedAt)||
      data?.barbers?.some(item=>item.status==="serving"&&item.startedAt);
    if(!hasRunningTimer)return undefined;
    setTimerNow(Date.now());
    const timer=window.setInterval(()=>setTimerNow(Date.now()),1000);
    return()=>window.clearInterval(timer);
  },[status,startedAt,servingClockKey]);
  const startedAtMs=startedAt?Date.parse(startedAt):NaN;
  const plannedSeconds=items.reduce((total,item)=>
    total+Math.max(0,Number(item.durationMinutes??item.duration)||0)*60,0)
    +Math.max(0,Number(visit.durationExtensionMinutes||0))*60;
  const remainingSeconds=status==="serving"&&Number.isFinite(startedAtMs)&&plannedSeconds>0
    ? Math.max(0,plannedSeconds-Math.max(0,Math.floor((timerNow-startedAtMs)/1000)))
    : null;
  const dest=data?.latitude!=null&&data?.longitude!=null?data.latitude+","+data.longitude:data?.address||salon?.address;
  const waitingAhead=mine?data.waiting.slice(0,mine.ahead):[];
  const servingAhead=mine&&!["serving","paused"].includes(status)?data.serving:[];
  const ahead=[...servingAhead.map(item=>({...item,queueState:"In service"})),
    ...waitingAhead.map(item=>({...item,queueState:"Waiting"}))];
  const serviceTime=item=>{
    if(item.status==="paused")return "Paused";
    if(!item.startedAt||item.durationMinutes==null)return "Time unavailable";
    const seconds=Math.max(0,Number(item.durationMinutes)*60-
      Math.max(0,Math.floor((timerNow-Date.parse(item.startedAt))/1000)));
    return countdownLabel(seconds);
  };
  const [expanded,setExpanded]=useState(false);
  const active=["serving","paused"].includes(status);
  return <section className="lf lf-token customer-token">
    <header><button onClick={close} aria-label="Back to bookings">‹</button><h2>Live queue</h2>
      <small role="status">{failed?"Disconnected":visit.metadata?.lifecycle?.deferredAt&&!visit.physicalCheckedIn?"Deferred":mine?"Live":"Updating"}</small></header>
    <div className="token-salon">
      <div className="token-cover">{cover&&<img alt="" src={cover}/>}</div>
      <div><b>{data?.name||salon?.name}</b>
      <small>{data?.branch||data?.address||salon?.address}</small>
      <small>{items.map(s=>s.name).join(", ")} · {items.reduce((n,s)=>n+Number(s.durationMinutes??s.duration??0),0)} min · ₹{visit.offerPriceInr??items.reduce((n,s)=>n+Number(s.priceInr??s.price),0)}</small></div>
    </div>
    <section className="lf-hero">
      <div className="token-staff-overview">
        <b>{data?.barberCount!=null
          ?`${data.barberCount} ${data.barberCount===1?"barber":"barbers"} at this salon`
          :"Barbers at this salon"}</b>
        <div className="token-barber-grid">
          {data?.barbers?.length
            ?data.barbers.map((barber,index)=><div className="token-barber-card" key={barber.id||index}>
                <b>{barber.name||`Barber ${index+1}`}</b>
                {barber.status==="serving"
                  ?<span>{token(barber.token)} · {serviceTime(barber)}</span>
                  :barber.status==="paused"
                    ?<span>{token(barber.token)} · Service paused</span>
                    :barber.status==="break"
                      ?<span>On break</span>
                      :barber.status==="leave"
                        ?<span>On leave</span>
                        :<span>Not serving</span>}
              </div>)
            :<span>Barber details unavailable</span>}
        </div>
      </div>
      <b>Your token</b><strong>{token(visit.tokenNumber)}</strong>
      <span>{visit.customer||visit.customerName} · {mine?.delayed?"Delayed":mine?.called&&["checked_in","waiting"].includes(status)?"Called":arrivalLabel(visit,label(status))}</span>
      <div className="token-stats">
        <span><b>{mine?(active?0:ahead.length):"—"}</b> tokens ahead</span>
        <span>{active?"Started":"Approx. wait"}<b>{active?clock(visit.startedAt):wait(mine?.minutes)}</b></span>
      </div>
      {!active&&<small>Approx. start · {eta(data,mine?.minutes)}</small>}
    </section>
    <ArrivalNote visit={visit}/>
    <div className="token-serving">
      <span className="token-serving-label">Now serving <b>{data?.serving.map(s=>token(s.token)).join(", ")||(status==="serving"&&visit.tokenNumber?token(visit.tokenNumber):"—")}</b></span>
      {active&&<span className="token-service-countdown" role="timer">{status==="paused"?"Timer paused":countdownLabel(remainingSeconds)}</span>}
    </div>
    {!active&&mine&&<section className="token-line">
      <h3>Tokens ahead of you</h3>
      <progress aria-label="Queue progress" max={Math.max(1,data.serving.length+data.waiting.length)} value={Math.max(1,data.serving.length+mine.ahead+1)}/>
      {ahead.slice(0,expanded?ahead.length:3).map((r,i)=><div className="lf-row" key={`${r.queueState}-${r.token}-${i}`}>
        <b>{token(r.token)}</b><small>{r.queueState}{r.queueState==="Waiting"&&r.minutes!=null?` · Approx. start ${eta(data,r.minutes)}`:""}</small>
      </div>)}
      {!ahead.length&&<small>No tokens ahead of you.</small>}
      {ahead.length>3&&<button aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?"Show fewer":"Show "+(ahead.length-3)+" more"}</button>}
    </section>}
    <small role="status">{failed?"Disconnected · Last known estimates":!active&&mine?.minutes!=null&&mine.minutes<=10?"Your turn is close. Please be ready.":"Keep this page open for queue updates."}</small>
    {error&&<p role="alert">{error}</p>}
    {visit.appointmentId && !visit.physicalCheckedIn && !visit.metadata?.lifecycle?.deferredAt && !visit.metadata?.lifecycle?.runningLate &&
      <button className="lf-light" disabled={busy} onClick={late}>Running late</button>}
    {status==="requested"&&<button className="lf-yellow" disabled={busy} onClick={travel}>I’m on my way</button>}
    {["requested","on_the_way"].includes(status)&&<div className="lf-grid"><button disabled={busy} className="lf-purple" onClick={arrive}>I've arrived</button><button onClick={scan}>Scan salon QR</button></div>}
    {dest&&<a className="lf-light" href={"https://www.google.com/maps/dir/?api=1&destination="+encodeURIComponent(dest)} target="_blank" rel="noreferrer">Get directions</a>}
    <small>Token generated · {clock(visit.createdAt)}</small>
    {reschedule&&<button onClick={reschedule}>Reschedule appointment</button>}
    {!["serving","paused"].includes(status)&&(leaving?<div role="group" aria-label="Confirm cancellation">
      <p>Leave the queue and cancel this visit?</p>
      <div className="lf-grid"><button onClick={()=>confirmLeave(false)}>Stay in queue</button>
      <button className="lf-red" disabled={busy} onClick={cancel}>Confirm leaving</button></div></div>
      :<button className="lf-red" disabled={busy} onClick={()=>confirmLeave(true)}>Leave queue</button>)}
  </section>
}

function label(status){
  return ({requested:"Waiting in queue",on_the_way:"On the way",checked_in:"Arrived",assigned:"Ready",serving:"In service"})[status]||status.replaceAll("_"," ");
}
export function SharedToken(){
  const [data,set]=useState(null),[error,fail]=useState("");
  useEffect(()=>{
    const token=location.hash.split("/").pop();
    let timer,stopped=false,delay=10000;
    async function refresh(){
      if(stopped||document.hidden)return;
      try{
        const response=await fetch(API_BASE_URL+"/api/public/visit-token",{method:"POST",credentials:"omit",headers:{"Content-Type":"application/json"},body:JSON.stringify({token})});
        if([403,404].includes(response.status)){set(null);fail("Token unavailable or link expired.");return}
        if(!response.ok)throw Error();
        set(await response.json());fail("");delay=10000;
      }catch{fail("Disconnected · retrying");delay=Math.min(delay*2,60000)}
      if(!stopped)timer=setTimeout(refresh,delay);
    }
    function resume(){clearTimeout(timer);refresh()}
    refresh();document.addEventListener("visibilitychange",resume);
    return ()=>{stopped=true;clearTimeout(timer);document.removeEventListener("visibilitychange",resume)};
  },[]);
  return <main className="lf lf-token"><h2>BYS · Live token</h2>{error&&<p role="alert">{error}</p>}
    {data?<section className="lf-hero"><strong>{token(data.token)}</strong>{label(data.status)}
      {data.minutes!=null&&<p>Estimated start {eta(data,data.minutes)} · {wait(data.minutes)}</p>}</section>:!error&&"Checking token…"}</main>
}
