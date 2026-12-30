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
  return <><button type="button" className="profile-setting-row profile-security-setting-row" onClick={()=>{setDone(false);show(true)}}>
      <span className="profile-setting-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3" /></svg></span>
      <span><strong>Account settings</strong><small>Change password</small></span>
      <span className="profile-setting-chevron" aria-hidden="true">›</span>
    </button>
    {open&&<BottomSheet title="Change password" onClose={()=>{if(!busy){clear();show(false)}}}>
      {done?<p role="status">Password changed. Other sessions have been signed out.</p>:
      <form className="credentials" onSubmit={submit}>
        <PasswordField current label="Current password" value={current} onChange={setCurrent}/>
        <NewPassword {...{password,setPassword,confirm,setConfirm}}/>
        <small>OTP-only account? Sign out and choose “Previously signed in with mobile OTP?” to set up a password.</small>
        {error&&<p role="alert">{error}</p>}
        <button className="credential-action" disabled={busy}>{busy?"Saving…":"Change password"}</button>
      </form>}
    </BottomSheet>}</>
}
