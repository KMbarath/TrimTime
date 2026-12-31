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

export function Subscription({ current, plans, transactions, back, manage, start, help, busy, feedback, dashboard, receiptId }) {
  const [history,showHistory] = useState(false);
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
  return <section className="bill-page">
    <Header title="Subscription" back={back}>♕</Header>{feedback}
    <div className="bill-hero"><span>{current?.planName || current?.plan || "BYS"} · {current?.status || "No active subscription"}</span>
      <b>Your business. Simplified.</b>{current?.endsAt ? (current.autoRenew&&!current.cancelAtCycleEnd?"Renews ":"Ends ")+formatDate(current.endsAt):"Everything you need to manage and grow your salon."}</div>
    {plans.map(p=>{
      const beta=p.betaAvailable || Number(p.pricePaise)===0;
      return <div key={p.id} className="bill-sand">
        <b>{p.name}　♕</b><strong>{beta?"Beta access":money(p.pricePaise/100)+" / "+p.billingInterval}</strong>
        {p.trialDurationDays>0 && <span>{p.trialDurationDays} trial days</span>}
        {p.maxBranches>0 && <span>✓　Up to {p.maxBranches} branches</span>}
        {["Appointment booking","Smart queue management","Barber management","Combo offers and discounts","Revenue analytics","Customer notifications"].map(x=><span key={x}>✓　{x}</span>)}
        <button className="bill-primary" disabled={busy || current?.autoRenew} onClick={()=>start(p)}>{beta?"Activate beta":current?.planId===p.id?"Renew · Test mode":"Subscribe now · Test mode"}</button>
      </div>})}
    {!plans.length && <small>{busy?"Checking plans…":"No plans available"}</small>}
    <button className="bill-row" onClick={manage}>Manage subscription <span/>›</button>
    <button className="bill-row" aria-expanded={history} onClick={()=>showHistory(!history)}>Billing history <span/>›</button>
    {history && (!transactions.length?<small>No billing history</small>:transactions.map(t=><div className="bill-card" key={t.id}>
      {formatDate(t.createdAt)} · {money(t.amountPaise/100)} · {t.status}
      {t.status==="paid" && download(t)}</div>))}
    <button className="bill-row" onClick={help}>Help & support <span/>›</button>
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

export function Collections({ records, visits, services, reference, collect, open, range, changeRange, day, start, branch, back, feedback, loading, ledger }) {
  const [filter,filterBy]=useState("All");
  const [settlements,toggle]=useState(false);
  const dates=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"});
  const inRange=date=>date && dates.format(new Date(date))>=start && dates.format(new Date(date))<=day;
  const entries=records.filter(p=>p.visitId && p.status==="paid" && inRange(p.createdAt));
  const online=entries.filter(p=>p.method==="razorpay");
  const transferIssue=p=>["failed","reversed","reconciliation_required"].includes(p.transferStatus);
  const local=entries.filter(p=>p.method!=="razorpay");
  const total=rows=>money(rows.reduce((s,p)=>s+Number(p.amountInr??p.amount),0));
  const due=visits.filter(v=>v.status==="completed" && inRange(v.completedAt||v.updatedAt||v.createdAt))
    .map(v=>({visitId:v.id,amount:outstanding(v,records,services),method:"due",createdAt:v.completedAt||v.updatedAt}))
    .filter(p=>p.amount===null || p.amount>0);
  const rows=settlements?online:[...entries,...due].sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt))
    .filter(p=>filter==="All" || p.method===filter);
  return <section className="bill-page">
    <Header title={settlements?"Settlement history":ledger?"Transactions":"Payments"} back={settlements?()=>toggle(false):back}/>
    {branch}{feedback}
    <div className="op-tabs">{["Today","Week","Month"].map(r=><button key={r} aria-pressed={range===r} onClick={()=>changeRange(r)}>{r}</button>)}</div>
    {loading?<p role="status">Loading collections…</p>:<>
      {!ledger && !settlements && <>
        <div className="bill-hero">{range==="Today"?"Today’s":"This "+range.toLowerCase()+"’s"} recorded collections<strong>{total(entries)}</strong>
          <div className="bill-pair"><div>Online<b>{total(online)}</b></div><div>At salon<b>{total(local)}</b></div></div></div>
        <div className="bill-pair"><div>Pending collection<b>{total(due.filter(p=>p.amount!==null))}{due.some(p=>p.amount===null) && <small>+ unpriced visits</small>}</b></div>
          <div>Pending settlement<b>{money(online.filter(p=>["pending","on_hold"].includes(bankStatus(p))).reduce((s,p)=>s+Number(p.transferPaise)/100,0))}</b></div></div>
      </>}
      {online.some(transferIssue) && <small role="alert">Salon transfer needs review. Check the linked account.</small>}
      {online.some(p=>bankStatus(p)==="failed") && <small role="alert">Bank settlement failed. Review settlement history.</small>}
      {online.some(p=>["unknown","unconfirmed"].includes(bankStatus(p))) && <small>Unconfirmed settlements are excluded from the pending total.</small>}
      {!settlements && <div className="bill-head"><h2>Transactions</h2><select aria-label="Payment method" value={filter} onChange={e=>filterBy(e.target.value)}>
        {["All","cash","upi","razorpay","due"].map(m=><option key={m} value={m}>{m==="razorpay"?"Online":m==="All"?m:m.toUpperCase()}</option>)}</select></div>}
      {!rows.length && <small>No records for this period.</small>}
      {rows.slice(0,ledger||settlements?undefined:5).map(p=>{
        const v=visits.find(visit=>visit.id===p.visitId);
        const name=v?.customerName||v?.customer||"Visit";
        const amount=settlements && p.transferPaise!=null?p.transferPaise/100:p.amountInr??p.amount;
        return <details key={p.id||p.visitId} className="bill-card">
          <summary className="bill-row bill-transaction"><i>{name[0]}</i><span>{name}<small>{v?reference(v):"Visit"} · {p.method==="razorpay"?"Online":p.method.toUpperCase()}</small></span>
            <div>{amount==null?"—":money(amount)}<small>{settlements?"Transfer amount":p.method==="due"?"Due":p.remainingPaise>0?"Advance":"Paid"}</small></div>
            {p.method==="razorpay" && <PaymentStages payment={p}/>}</summary>
          <small>{formatDate(p.createdAt)} · {p.providerRef || p.id || "Pending collection"}</small>
          <small>{v?.serviceSnapshot?.map?.(s=>s.name).join(" + ")}</small>

          {v && p.method==="due" && <button className="bill-primary" onClick={()=>collect(v.id)}>Record payment</button>}
        </details>;
      })}
      {!settlements && <>
        {!ledger && <button className="bill-link" onClick={()=>open("ledger")}>View transactions</button>}
        <button className="bill-primary" onClick={()=>toggle(true)}>Settlement history →</button>
        <button className="bill-row" onClick={()=>open("settings")}>Payment settings <span/>›</button>
        <button className="bill-link" onClick={()=>open("reports")}>View reports</button>
      </>}
    </>}
  </section>;
}
