import React, { useState } from "react";
import { checkoutPrice as money, CheckoutIcon } from "./AppointmentSummary";
import { formatDate } from "./ui";
import "./billing.css";

function Header({ title, back, children }) {
  return <div className="bill-head"><button aria-label="Back" onClick={back}>←</button><h1>{title}</h1>{children}</div>;
}
function Receipt({ reference, name, date, amount, details, label="Download receipt" }) {
  const text = ["BYS · Book Your Saloon", "Payment receipt", name, details, formatDate(date),
    "Amount received " + money(amount), "Reference " + reference].filter(Boolean).join("\n");
  return <a className="bill-link" download={"BYS-"+reference+".txt"} href={"data:text/plain;charset=utf-8,"+encodeURIComponent(text)}>⇩　{label}</a>;
}

export function Checkout({ salon, order, busy, error, pay, cancel, status, check }) {
  const [method, select] = useState("");
  const states = {created:"Payment pending", authorized:"Payment processing", verifying:"Verifying payment",
    failed:"Payment unsuccessful", expired:"Payment expired", cancelled:"Payment cancelled", late_capture:"Late payment under review",
    order_unknown:"Order pending verification", refund_pending:"Refund pending", refunded:"Refunded", capture_reconciliation_required:"Payment under review"};
  const payable = order.status === "created" && ["created","failed","cancelled"].includes(status) && Date.parse(order.expiresAt)>Date.now();
  return <section className="bill-page">
    <Header title="Complete payment" back={cancel}><svg width="25" height="25" fill="none" stroke="#237B57" strokeWidth="2" viewBox="0 0 24 24"><rect x="3" y="9" width="18" height="13" rx="3"/><path d="M7 9V6a5 5 0 0 1 10 0v3M12 14v4"/></svg></Header>
    {order.testMode && <div className="bill-warning">TEST MODE — No real money charged</div>}
    <div className="bill-hero center">Amount to pay<strong>{money(order.amount/100)}</strong>{salon} · Appointment</div>
    <div role="status">{busy?"Checking payment…":states[status] || "Payment pending verification"}</div>
    {error && <div role="alert">{error}</div>}
    {payable && <>
      <h2>Payment options</h2>
      {[["upi","UPI","Google Pay, PhonePe, Paytm","phone"],["card","Credit / Debit card","Pay securely using a card","card"],["netbanking","Net banking","Select your bank","wallet"]].map(([id,title,sub,icon])=>
        <button className="bill-row" key={id} aria-pressed={method===id} onClick={()=>select(id)}><CheckoutIcon name={icon}/><span>{title}<small>{sub}</small></span>{method===id?"✓":"›"}</button>)}
      <button className="bill-primary" disabled={busy} onClick={()=>pay(method)}>Continue to secure checkout</button>
    </>}
    <small className="center">Powered by Razorpay</small>
    <button className="bill-link" disabled={busy} onClick={check}>Check payment status</button>
    <button className="bill-link" disabled={busy} onClick={cancel}>Back to appointment</button>
  </section>;
}

export function BookingResult({ result, visit, appointment, track }) {
  const paid = result.paid;
  const token = visit?.tokenNumber || appointment?.tokenNumber;
  const status = appointment?.status || result.status;
  return <section className="bill-page center">
    <div className="bill-check">✓</div>
    <h1>{paid?"Payment successful!":status==="confirmed"?"Appointment confirmed!":"Appointment booked"}</h1>
    <span className="bill-tag">{paid ? result.balance ? "Advance paid":"Fully paid":"Pay at salon"}</span>
    <div className="bill-hero">{token?"YOUR TOKEN":"APPOINTMENT"}
      <strong>{token ? "T-"+String(token).replace(/^T-/,"").padStart(3,"0") : status?.replaceAll("_"," ")}</strong>
      {formatDate(result.date,{timeZone:result.zone})}</div>
    <div>{result.salon}<small>{result.services} · {status?.replaceAll("_"," ")}</small></div>
    <div className="bill-sand">{paid?"Amount paid":"Payment due"}<strong>{money(paid || result.balance)}</strong>
      {paid ? "Balance due "+money(result.balance) : "Pay after completing your service."}</div>
    {paid>0 && <small>Payment reference · {result.reference}</small>}
    <button className="bill-primary" onClick={track}>Track appointment</button>
    {paid>0 && <Receipt reference={result.reference} name={result.salon} date={result.paidAt} amount={paid} details={result.services} label="Payment receipt"/>}
  </section>;
}

export function PaymentSettings({ settings, back, save, busy, feedback }) {
  const [online,setOnline] = useState(settings.onlinePaymentsEnabled);
  const [advance,setAdvance] = useState(settings.advanceRequired);
  const [type,setType] = useState(settings.advanceType);
  const connected=settings.accountStatus==="verified" && settings.settlementEligible;
  return <section className="bill-page">
    <Header title="Payment settings" back={back}/>
    <small>Choose how customers pay for appointments.</small>
    {feedback}
    <form onSubmit={save}>
      <div className="bill-row"><span>Pay at salon<small>Always available for in-person collection.</small></span>✓</div>
      <label className="bill-row"><span>Online payments<small>Accept payments during appointment booking.</small></span>
        <input type="checkbox" role="switch" name="onlinePaymentsEnabled" checked={online} onChange={e=>setOnline(e.target.checked)}/></label>
      <label className="bill-row"><span>Advance payment<small>Offer a booking deposit.</small></span>
        <input type="checkbox" role="switch" name="advanceRequired" checked={online && advance} disabled={!online} onChange={e=>setAdvance(e.target.checked)}/></label>
      <div className="bill-row" hidden={!online || !advance}>
        <select aria-label="Advance type" name="advanceType" value={type} onChange={e=>setType(e.target.value)}><option value="percent">Percent</option><option value="fixed">Fixed ₹</option></select>
        <input aria-label="Advance value" type="number" required={online&&advance} min={online&&advance?0.01:0} max={online && advance && type==="percent"?100:undefined} step="0.01" name="advanceValue" defaultValue={settings.advanceValue}/></div>
      <div className="bill-card"><b>Razorpay account · {connected?"Connected":settings.accountStatus?.replaceAll("_"," ")}</b>
        <small>{connected?"Eligible for settlements":"Online collection requires verified settlement eligibility"}</small>
        <span className="bill-tag">{settings.providerFeatureEnabled?"Test mode":"Online collection unavailable"}</span></div>
      <button className="bill-primary" disabled={busy}>{busy?"Saving…":"Save settings"}</button>
    </form>
  </section>;
}

const glyphs={
  shop:"M3 10v11h18V10M2 9l3-6h14l3 6q-2 4-5 1-2 3-5 0-3 3-5 0-3 3-5-1M9 21v-6h6v6",
  pin:"M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z M12 10a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  clock:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 6v6l4 2",
  branch:"M3 3v18M3 6h12l-2-2m2 2-2 2M3 18h12l-2-2m2 2-2 2",
  team:"M14 21a6 6 0 0 0-12 0M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 4a4 4 0 0 1 0 8m0 3q6 0 6 6",
  offer:"M4 20L20 4M10 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  photo:"M3 3h18v18H3zM3 16l6-6 10 11M17 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  settings:"M10 2h4l1 3 4-1 3 5-2 3 2 3-3 5-4-1-1 3h-4l-1-3-4 1-3-5 2-3-2-3 3-5 4 1zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  qr:"M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM14 21v-7h7m0 6v1M12 12h1",
  chat:"M5 18Q-3 5 12 3C26 3 24 22 12 21l-4-1-5 1z",
  bell:"M3 18h18l-2-4V9a7 7 0 0 0-14 0v5zM10 21q2 3 4 0",
  help:"M2 15v-3a10 10 0 0 1 20 0v3M2 13h5v8H4q-2 0-2-3zM22 13h-5v8h3q2 0 2-3z",
  exit:"M10 3H4v18h6M10 12h12l-5-5m5 5-5 5",
  receipt:"M4 22V2h16v20l-4-3-4 3-4-3zM8 8h8m-8 5h5",
  crown:"M2 5l5 5 5-8 5 8 5-5-3 13H5zM6 22h12",
  download:"M12 2v13l5-5m-5 5-5-5M3 16v5h18v-5"
};
function Icon({name}){
  return glyphs[name]?<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[name]}/></svg>:<CheckoutIcon name={name}/>;
}
function MenuRow({icon,title,hint,onClick}){
  return <button className="biz-row" onClick={onClick}><i><Icon name={icon}/></i><span>{title}{hint&&<small>{hint}</small>}</span></button>;
}
export function OwnerMenu({salon,go,switchMode,signOut,openSettings}){
  const owner=salon?.membershipRole==="owner";
  const groups=[
    ["Business management",[
      owner&&["shop","Edit salon profile","Name and customer-facing description","salons"],
      owner&&["pin","Location & address","Update the salon map pin",()=>openSettings("location")],
      owner&&["clock","Business hours","Set weekly opening hours",()=>openSettings("hours")],
      owner&&["branch","Branches","Manage salon locations","branches"],
      ["cut","Services","Manage pricing and duration","team"],
      ["team","Team","Barbers and working schedules","schedules"],
      owner&&["offer","Combo offers","Bundles and discounts","offers"],
      owner&&["photo","Salon photos","Cover and gallery","photos"],
    ]],
    ["Business tools",[
      ["qr","QR & queue display","Walk-ins and live tokens","qr"],
      owner&&["wallet","Finance","Earnings and transactions","reports"],
      owner&&["card","Subscription","Manage your platform plan","subscription"],
      ["chat","Customers & feedback","Customer visits and reviews","customers"]]],
    ["Account & support",[
      ["bell","Notifications","Manage alerts","alerts"],
      ["help","Help & support","Get assistance","help"],
      switchMode&&["person","Customer mode","Switch workspace",()=>switchMode("customer")],
      ["exit","Sign out","Manage your session",()=>{if(window.confirm("Sign out of BYS?"))signOut();}]]]
  ];
  return <section className="bill-page business biz-menu">
    <MenuRow icon="shop" title={salon?.name||"Profile"} hint="Salon owner · Manage profile" onClick={()=>go("owner-account")}/>
    {groups.map(([name,items])=><React.Fragment key={name}><h2>{name}</h2><div className="biz-group">
      {items.filter(Boolean).map(([icon,title,hint,route])=><MenuRow key={title} {...{icon,title,hint}} onClick={typeof route==="function"?route:()=>go("owner-"+route)}/>)}
    </div></React.Fragment>)}
  </section>;
}
export function Subscription({ info, back, plans, start, cancel, recurring, consent, changeConsent, help, busy, feedback, dashboard, receiptId, children }) {
  const {subscription:current,transactions,betaAccess,checkoutEnabled,enforcement}=info;
  const [panel,show]=useState("");
  const toggle=name=>()=>show(panel===name?"":name);
  const price=p=>p?.pricePaise!=null?money(p.pricePaise/100)+" / "+p.billingInterval:null;
  const beta=betaAccess&&!enforcement;
  const receipt=transactions.find(t=>t.status==="paid" && (t.id===receiptId || t.paymentAttemptId===receiptId));
  const download=t=><Receipt reference={t.providerPaymentId||t.id} amount={t.amountPaise/100} name="BYS subscription · Test mode" date={t.createdAt}/>;
  if(receipt && receiptId) return <section className="bill-page center">
    <div className="bill-check">✓</div><h1>Subscription payment successful</h1>
    <span className="bill-tag">{current?.status} · Test mode</span>
    <div className="bill-hero">{current?.planName || "BYS membership"}<strong>{money(receipt.amountPaise/100)}</strong>
      {current?.endsAt && (current.autoRenew&&!current.cancelAtCycleEnd?"Renewal ":"Period ends ")+formatDate(current.endsAt)}</div>
    <div className="bill-sand">Payment status · Paid</div>
    <button className="bill-primary" onClick={dashboard}>Back to dashboard</button>{download(receipt)}
  </section>;
  const history=transactions.filter(t=>panel==="history"||t.status==="paid");
  return <section className="bill-page business">
    <Header title="Subscription" back={back}/>{feedback}
    <small>Manage your BYS business membership.</small>
    <div className="bill-hero">
      <div className="biz-line">YOUR CURRENT PLAN <span className="biz-chip">{current?.status||(beta?"Beta access":"Inactive")}</span></div>
      <strong>{current?.planName||(beta?"Free Beta":"No active plan")}</strong>
      {price(current)}
      {current?.endsAt&&<span>{current.autoRenew&&!current.cancelAtCycleEnd?"Renews ":"Ends "}{formatDate(current.endsAt)}</span>}
      {beta&&<span className="biz-rule">Enjoy platform access during the beta period.</span>}
      {enforcement===false&&<span>✓　Subscription enforcement disabled</span>}
      {current?.autoRenew&&!current.cancelledAt&&<>
        {!current.cancelAtCycleEnd&&<button className="bill-primary" disabled={busy} onClick={()=>cancel(true)}>Stop renewal at period end</button>}
        <button className="bill-primary" disabled={busy} onClick={()=>cancel(false)}>Cancel immediately</button></>}
    </div>
    {children}
    <h2>Available plans</h2>
    {!plans.length&&<div className="bill-card">No plans are currently available.</div>}
    {plans.map(p=><div className="bill-card biz-plan" key={p.id}>
      <div className="biz-line"><b>{p.name}</b><Icon name="crown"/></div>
      <b>{price(p)}</b>
      {p.trialDurationDays>0&&<span>{p.trialDurationDays} trial days</span>}
      {p.maxBranches>0&&<span>Up to {p.maxBranches} branches</span>}
      {["Online appointment management","Live queue and digital tokens","Barber and team management","Salon gallery and discovery","Business analytics and reports","Customer management"].map(x=><span className="biz-benefit" key={x}>{x}</span>)}
      <button className="bill-primary" disabled={!checkoutEnabled||busy||current?.autoRenew} onClick={()=>start(p)}>
        {!checkoutEnabled?(beta?"Upgrade unavailable during beta":"Checkout unavailable"):current?.autoRenew?"Automatic renewal enabled":p.betaAvailable||Number(p.pricePaise)===0?"Activate beta":current?.planId===p.id?"Renew · Test mode":"Subscribe · Test mode"}</button>
      {checkoutEnabled&&p.recurringEnabled&&!current?.autoRenew&&<>
        <label><input type="checkbox" checked={!!consent[p.id]} onChange={e=>changeConsent({...consent,[p.id]:e.target.checked})}/> I authorize automatic billing every {p.billingInterval}. I can cancel renewal.</label>
        <button className="bill-primary" disabled={busy||!consent[p.id]} onClick={()=>recurring(p)}>Authorize renewal · Test mode</button>
      </>}
    </div>)}
    <h2>Billing & account</h2>
    <div className="biz-group">
      <MenuRow title="Billing history" icon="receipt" onClick={toggle("history")}/>
      <MenuRow title="Receipts" icon="wallet" onClick={toggle("receipts")}/>
      {panel&&<div className="bill-card">{!history.length?(panel==="history"?"No billing history.":"No receipts available."):history.map(t=><div key={t.id}>
        {formatDate(t.createdAt)} · {money(t.amountPaise/100)} · {t.status}
        {t.status==="paid"&&download(t)}</div>)}</div>}
      <MenuRow title="Subscription support" icon="help" onClick={help}/>
    </div>
    <small>No automatic charges without explicit owner consent.</small>
  </section>;
}
export function PaymentReceipt({ payments=[],visit,salon }) {
  return payments.filter(p=>p.visitId===visit.id && p.status==="paid").map(p=>
    <Receipt key={p.id} reference={p.providerRef||p.id} name={salon} details={p.paymentMethod||p.method}
      amount={p.amountInr??p.amount} date={p.createdAt} label={"Receipt · "+money(p.amountInr??p.amount)}/>);
}

export function outstanding(visit, records, services) {
  const paid=records.filter(p=>p.visitId===visit.id && p.status==="paid");
  if(paid.some(p=>p.method!=="razorpay")) return 0;
  if(paid.length) return Number(paid[0].remainingPaise||0)/100;
  const ids=visit.serviceIds?.length ? visit.serviceIds : [visit.serviceId];
  let amount=Number(visit.offerPriceInr || 0);
  for(const id of ids) {
    if(visit.offerPriceInr && visit.offerSnapshot?.serviceIds?.includes(id)) continue;
    const item=visit.serviceSnapshot?.find?.(s=>s.id===id)||services.find(s=>s.id===id);
    const price=item?.priceInr??item?.price??item?.price_inr;
    if(price==null) return null;
    amount+=Number(price);
  }
  return amount;
}

function bankStatus(p) {
  if (["failed","settled"].includes(p.settlementStatus)) return p.settlementStatus;
  if (p.transferStatus === "failed") return "not started";
  if (p.transferStatus !== "processed") return "unconfirmed";
  return p.settlementStatus || "unknown";
}

function PaymentStages({ payment }) {
  const stages = [["Payment capture","captured"],["Salon transfer",payment.transferStatus || "unknown"],
    ["Bank settlement",bankStatus(payment)]];
  return <span className="bill-stages">{stages.map(([label,state])=>
    <span key={label}>{label}<b data-state={state}>{state.replaceAll("_"," ")}</b></span>)}</span>;
}

function exportReport(rows,day){
  const csv=[["Visit ID","Amount","Method","Status","Recorded at"],...rows.map(p=>[p.visitId,p.amountInr??p.amount,p.method,p.status,p.createdAt])]
    .map(row=>row.map(x=>'"'+String(x??"").replaceAll('"','""')+'"').join(",")).join("\n");
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  a.download="BYS-finance-"+day+".csv";
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
export function Collections({records,visits,services,reference,collect,open,range,changeRange,day,start,branch,back,feedback,loading,tab,salon,refund}){
  const [filter,filterBy]=useState("All");
  const [query,search]=useState("");
  const dates=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"});
  const date=x=>x?dates.format(new Date(x)):"";
  const inRange=x=>date(x)>=start&&date(x)<=day;
  const entries=records.filter(p=>p.visitId&&p.status==="paid"&&inRange(p.createdAt));
  const online=entries.filter(p=>p.method==="razorpay");
  const sum=rows=>rows.reduce((s,p)=>s+Number(p.amountInr??p.amount??0),0);
  const collected=sum(entries);
  const periodVisits=visits.filter(v=>inRange(v.completedAt||v.updatedAt||v.createdAt));
  const waits=periodVisits.map(v=>v.estimatedWaitMinutes).filter(n=>n!=null&&Number.isFinite(Number(n)));
  const completed=visits.filter(v=>v.status==="completed"&&inRange(v.completedAt||v.updatedAt||v.createdAt));
  const due=completed.map(v=>({visitId:v.id,amount:outstanding(v,records,services),method:"due",createdAt:v.completedAt||v.updatedAt||v.createdAt}))
    .filter(p=>p.amount===null||p.amount>0);
  const pending=sum(due);
  const settlements=tab==="settlements";
  const rows=settlements?online:[...entries,...due].sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt));
  const trend=new Map();
  for(let d=new Date(start+"T00:00:00Z");d.toISOString().slice(0,10)<=day;d.setUTCDate(d.getUTCDate()+1))trend.set(d.toISOString().slice(0,10),0);
  for(const p of [...entries,...due]){
    const key=date(p.createdAt);
    trend.set(key,trend.get(key)+sum([p]));
  }
  const buckets=[];
  const span=Math.ceil(trend.size/7);
  Array.from(trend).forEach(([key,value],i)=>{
    if(i%span===0)buckets.push({from:key,value:0});
    const b=buckets.at(-1);
    b.value+=value;
    b.to=key;
  });
  const peak=Math.max(...buckets.map(b=>b.value),0);
  const settings=<div className="biz-group"><MenuRow title="Payment settings" hint="UPI, cash and online collection" icon="settings" onClick={()=>open("settings")}/></div>;
  const items=rows.map(p=>{
    const visit=visits.find(v=>v.id===p.visitId);
    const name=visit?.customerName||visit?.customer||"Visit";
    const token=visit?reference(visit):p.visitId;
    const ids=visit?.serviceIds?.length?visit.serviceIds:[visit?.serviceId];
    const names=visit?.serviceSnapshot?.map?.(s=>s.name).filter(Boolean).join(" + ")||
      ids.map(id=>services.find(s=>s.id===id)?.name).filter(Boolean).join(" + ");
    return {p,visit,name,token,names};
  }).filter(({p,name,token,names})=>settlements||((filter==="All"||filter===p.method)&&
    [name,token,names,p.providerRef].join(" ").toLowerCase().includes(query.trim().toLowerCase())));
  return <section className="bill-page business">
    <Header title={<>Finance<small>{salon}</small></>} back={back}><button aria-label="Export report" disabled={loading||!entries.length} onClick={()=>exportReport(entries,day)}><Icon name="download"/></button></Header>
    {branch}{feedback}
    <div className="biz-line"><small>Business performance</small><select aria-label="Date range" value={range} onChange={e=>changeRange(e.target.value)}>
      {["Today","Week","Month"].map(r=><option key={r} value={r}>{r==="Today"?r:"This "+r.toLowerCase()}</option>)}</select></div>
    {loading?<div className="billing-skeleton" role="status" aria-label="Loading finance"/>:<>
      <div className="bill-hero">Total revenue<strong>{money(collected+pending)}</strong>
        <div className="biz-totals biz-rule"><span>Collected<b>{money(collected)}</b></span><span>Pending<b>{money(pending)}</b></span></div></div>
      {due.some(p=>p.amount===null)&&<small>Unpriced visits excluded.</small>}
      {online.length>0&&<small>Includes Razorpay test records. No real online funds moved.</small>}
      <div className="biz-tabs">{["Overview","Transactions","Settlements"].map(t=><button key={t} aria-pressed={tab===t.toLowerCase()} onClick={()=>open(t.toLowerCase())}>{t}</button>)}</div>
      {tab==="overview"?<>
        <div className="bill-card"><b>Revenue trend</b>
          {!peak?<small>No revenue for this period.</small>:<div className="biz-chart">{buckets.map(({from:key,to,value:n})=>
            <div key={key} title={key+" – "+to+" · "+money(n)} aria-label={key+" – "+to+" · "+money(n)}>
              <i style={{height:90*n/peak,background:n===peak?"var(--orange,#F38C2B)":undefined}}/>
              <span>{key.slice(-2)+(key===to?"":"–"+to.slice(-2))}</span></div>)}</div>}
        </div>
        <div className="bill-card"><b>Payment breakdown</b>
          {Array.from(new Set(["cash","upi","razorpay",...entries.map(p=>p.method)]),method=>{
            const amount=sum(entries.filter(p=>p.method===method));
            return <div key={method}><div className="biz-line">{method==="razorpay"?"Online":method==="cash"?"Cash":method?.toUpperCase()}<span>{money(amount)}</span></div>
              <div className="biz-track"><i style={{width:(collected?100*amount/collected:0)+"%"}}/></div></div>;
          })}
        </div>
        {settings}
        <details className="bill-card"><summary>Business report</summary>
          <p>Completed visits · {completed.length}</p>
          <p>No-shows · {visits.filter(v=>v.status==="no_show"&&inRange(v.updatedAt||v.createdAt)).length}</p>
          <p>Average estimated wait · {waits.length?Math.round(waits.reduce((s,n)=>s+Number(n),0)/waits.length)+" min":"Unavailable"}</p>
          <p>Paid receipts · {entries.length}</p>
          <small>Revenue includes receipts recorded and outstanding balances on completed visits in this period. Export includes paid receipts.</small>
        </details>
      </>:<>
        {settlements?<div className="bill-card">
          <b>Settlement history · Test mode</b>
          <span>Pending bank settlement · {money(online.filter(p=>["pending","on_hold"].includes(bankStatus(p))).reduce((s,p)=>s+Number(p.transferPaise||0)/100,0))}</span>
          <small>Cash, direct UPI and unconfirmed settlements are excluded. Test transfers do not settle to a real bank account.</small>
          {online.some(p=>["failed","reversed","reconciliation_required"].includes(p.transferStatus)||bankStatus(p)==="failed")&&<small role="alert">Transfer or settlement needs review.</small>}
        </div>:<div className="biz-search"><input type="search" aria-label="Search transactions" placeholder="Search name or token" value={query} onChange={e=>search(e.target.value)}/>
          <select aria-label="Payment method" value={filter} onChange={e=>filterBy(e.target.value)}>{["All","cash","upi","razorpay","due"].map(m=><option key={m} value={m}>{m==="razorpay"?"Online":m==="All"?m:m.toUpperCase()}</option>)}</select></div>}
        {!items.length&&<div className="bill-card">{settlements?"No online settlements for this period.":"No matching transactions."}</div>}
        {items.map(({p,visit,name,token,names})=>{
          const paid=records.filter(r=>r.visitId===p.visitId&&r.status==="paid");
          const advance=paid.find(r=>r.method==="razorpay"&&r.remainingPaise>0);
          const balance=visit?outstanding(visit,paid,services):null;
          return <details className="bill-card" key={p.id||p.visitId}>
            <summary><div className="biz-line"><b>{name}</b><b>{p.amount==null?"—":money(p.amount)}</b></div>
              <small>{token} · {p.method==="razorpay"?"Online":p.method.toUpperCase()} · {p.method==="due"?"Outstanding":p.remainingPaise>0?"Advance":"Paid"}</small>
              <small>{names} · {date(visit?.completedAt||visit?.createdAt||p.createdAt)}</small>
              {settlements&&<PaymentStages payment={p}/>}</summary>
            <small>{formatDate(p.createdAt)} · {p.providerRef||p.id||"Pending collection"}</small>
            {settlements?<p>Transfer amount · {p.transferPaise==null?"Unconfirmed":money(p.transferPaise/100)}</p>:<>
              {balance!=null&&<p>Total {money(sum(paid)+balance)} · Advance {money(advance?sum([advance]):0)} · Balance {money(balance)}</p>}
              {p.method==="due"?<button className="bill-primary" onClick={()=>collect(visit.id)}>Record payment</button>:
                <PaymentReceipt payments={[p]} visit={{id:p.visitId}} salon={salon}/>}
              {p.method==="razorpay"&&refund(p)}
            </>}
          </details>;
        })}
        {settlements&&settings}
      </>}
    </>}
  </section>;
}
