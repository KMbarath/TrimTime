import SignIn from "./SignIn.jsx";
import React,{useState} from "react";
import {request} from "../api.js";
import BottomSheet from "./BottomSheet.jsx";
import "./credentials.css";

export function PasswordField({label,value,onChange,current=false}){
  const [visible,set]=useState(false);
  return <div className="credential-field"><label>{label}
    <input type={visible?"text":"password"} required autoComplete={current?"current-password":"new-password"}
      minLength={current?1:6} maxLength={512} value={value} onChange={e=>onChange(e.target.value)}/>
  </label><button type="button" aria-label={(visible?"Hide ":"Show ")+label} aria-pressed={visible} onClick={()=>set(!visible)}>{visible?"Hide":"Show"}</button></div>
}
export function NewPassword({password,setPassword,confirm,setConfirm,label="New password"}){
  return <>
    <PasswordField label={label} value={password} onChange={setPassword}/>
    <small>Use at least 6 characters. Avoid common or easily guessed passwords.</small>
    <PasswordField label="Confirm password" value={confirm} onChange={setConfirm}/>
    {confirm&&confirm!==password&&<small role="alert">Passwords do not match.</small>}
  </>
}
export function AccountSecurity(){
  const [enroll,setEnroll]=useState(false);
  const [open,show]=useState(false),[current,setCurrent]=useState(""),[password,setPassword]=useState(""),[confirm,setConfirm]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState(false);
  function clear(){setCurrent("");setPassword("");setConfirm("");setError("")}
  async function submit(e){
    e.preventDefault();
    if(busy||confirm!==password)return;
    setBusy(true);setError("");
    try{
      await request("/api/auth/change-password",{method:"POST",body:JSON.stringify({currentPassword:current,password,confirmPassword:confirm})});
      clear();setDone(true);
    }catch(e){setError(e.message)}finally{setBusy(false)}
  }
  return <><button type="button" className="profile-setting-row profile-security-setting-row" onClick={()=>{setEnroll(false);setDone(false);show(true)}}>
      <span className="profile-setting-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3" /></svg></span>
      <span><strong>Account settings</strong><small>Password and sign-in options</small></span>
      <span className="profile-setting-chevron" aria-hidden="true">›</span>
    </button>
    {open&&<BottomSheet title="Account settings" onClose={()=>{if(!busy){clear();show(false)}}}>
      {done?<p role="status">{enroll?"Email verified and password added. You can still sign in with mobile OTP.":"Password changed."} Other sessions have been signed out.</p>:
      enroll?<SignIn onEnrolled={()=>setDone(true)}/>:
      <form className="credentials" onSubmit={submit}>
        <button type="button" className="credential-action" onClick={()=>{clear();setEnroll(true)}}>Add Email and Password</button>
        <small>Optional for mobile accounts. Verify your email within 15 minutes of signing in.</small>
        <PasswordField current label="Current password" value={current} onChange={setCurrent}/>
        <NewPassword {...{password,setPassword,confirm,setConfirm}}/>
        {error&&<p role="alert">{error}</p>}
        <button className="credential-action" disabled={busy}>{busy?"Saving…":"Change password"}</button>
      </form>}
    </BottomSheet>}</>
}
