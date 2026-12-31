import React,{useState} from "react";
import {QRCodeSVG} from "qrcode.react";
import {request,startSession} from "../api.js";
import "./AdminLogin.css";

const titles={login:"Super Admin sign in",setup:"First-time setup",verify:"Verify your identity",scan:"Set up your authenticator",codes:"Save your recovery codes",recover:"Reset password"};
const submitText={login:"Continue",setup:"Continue",scan:"Activate authenticator",verify:"Verify and sign in",recover:"Reset password",codes:"Open dashboard"};

export default function AdminLogin({onSignedIn}){
  const [step,setStep]=useState("login");
  const [pending,setPending]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [visible,setVisible]=useState(false);
  const recovery=step==="recover", factor=step==="scan"||step==="verify";
  function move(next,data=null){
    setStep(next);setPending(data);setError("");setNotice("");setVisible(false);
  }
  function finish(data){
    startSession(data);
    onSignedIn(data.user);
  }
  async function submit(event){
    event.preventDefault();
    if(busy)return;
    if(step==="codes")return finish(pending);
    const fields=Object.fromEntries(new FormData(event.currentTarget));
    if(factor)fields.challenge=pending.challenge;
    setBusy(true);setError("");setNotice("");
    try{
      const action=factor?"verify":recovery?"recover":"login";
      const result=await request("/api/auth/admin-"+action,{method:"POST",body:JSON.stringify(fields)});
      if(recovery){
        move("login");setNotice("Password reset. Sign in with your new password and a fresh authenticator code.");
      }else if(factor){
        if(result.codes)move("codes",result);
        else finish(result);
      }else move(result.uri?"scan":"verify",result);
    }catch(e){setError(e.message);}
    finally{setBusy(false);}
  }
  return <main className="bys-admin-login"><section>
    <div className="admin-brand"><strong>BYS</strong> Book Your Saloon</div>
    <form key={step} onSubmit={submit}>
      <h1>{titles[step]}</h1>
      {notice&&<p role="status">{notice}</p>}
      {step==="codes"?<>
        <p>Keep these eight single-use codes offline. Password recovery also requires your authenticator. These codes appear only once.</p>
        <button type="button" onClick={()=>setVisible(!visible)}>{visible?"Hide codes":"Show recovery codes"}</button>
        {visible&&<pre>{pending.codes.join("\n")}</pre>}
        <label><input type="checkbox" required/> I saved my codes securely</label>
      </>:<>
        {!factor&&<>
          <label>Administrator email<input type="email" name="email" autoComplete="username" required/></label>
          <label>{recovery?"New password":"Password"}<input name="password" type="password" autoComplete={recovery?"new-password":"current-password"} required minLength={recovery?14:1} maxLength={512}/></label>
          {step==="setup"&&<label>Private activation code<input name="activation" autoComplete="off" type="password" required/></label>}
          {recovery&&<>
            <p>Use at least 14 characters.</p>
            <label>Confirm password<input name="confirmPassword" type="password" autoComplete="new-password" required/></label>
            <label>Single-use recovery code<input name="recovery" type="password" autoComplete="off" required/></label>
          </>}
        </>}
        {step==="scan"&&<>
          <p>Scan this private QR code in Google Authenticator or Microsoft Authenticator. Choose Other account if prompted.</p>
          <QRCodeSVG value={pending.uri} size={208} marginSize={4}/>
        </>}
        {(factor||recovery)&&<>
          <label>Authenticator code<input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required/></label>
          <p>Enter a fresh six-digit code from your authenticator app.</p>
        </>}
      </>}
      {error&&<p role="alert">{error}</p>}
      <button disabled={busy} type="submit">{busy?"Checking…":submitText[step]}</button>
      {step==="login"?<div>
        <button type="button" disabled={busy} onClick={()=>move("setup")}>First-time setup</button>
        <button type="button" disabled={busy} onClick={()=>move("recover")}>Forgot password?</button>
      </div>:step!=="codes"&&<button type="button" disabled={busy} onClick={()=>move("login")}>Back to sign in</button>}
    </form>
    <small>Restricted access · Authenticator required</small>
  </section></main>;
}
