import {NewPassword, PasswordField} from "./PasswordFields.jsx";
import { openWidget } from "../widget.js";
import React, { useEffect, useRef, useState } from "react";
import { request, startSession } from "../api.js";

import BottomSheet from "./BottomSheet.jsx";

export default function SignIn({ onSignedIn, onMobileVerified }) {
  const [mode, setMode] = useState(onMobileVerified?"signin":"register");
  const [password,setPassword]=useState(""),[confirm,setConfirm]=useState(""),[grant,setGrant]=useState("");
  const registration=mode==="register", login=mode==="login";
  const [stage, setStage] = useState("details");
  const newPassword=registration||stage==="password";
  const [testOtp, setTestOtp] = useState(false);
  useEffect(() => {
    if (import.meta.env.DEV && ["localhost", "127.0.0.1"].includes(location.hostname)) {
      request("/api/health").then(data => setTestOtp(data.testOtp === true)).catch(() => {});
    }
  }, []);
  const linking = Boolean(onMobileVerified);
  const [byEmail, setByEmail] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeDigits, setCodeDigits] = useState(["", "", "", "", "", ""]);
  const codeInputs = useRef([]);
  const [developmentCode, setDevelopmentCode] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [customerTermsAgreed, setCustomerTermsAgreed] = useState(false);
  const [customerTermsOpen, setCustomerTermsOpen] = useState(false);
  const [customerTermsReachedEnd, setCustomerTermsReachedEnd] = useState(false);
  const customerTermsContentRef = useRef(null);
  const locale = (() => {
    try { return localStorage.getItem("trimtime.locale") === "ta" ? "ta" : "en"; }
    catch { return "en"; }
  })();
  const submitting = useRef(false);
  const widget = useRef(null);
  const sdkSession = useRef(null);
  useEffect(() => () => sdkSession.current?.close(), []);
  useEffect(() => {
    if (!customerTermsOpen) return;
    setCustomerTermsReachedEnd(false);
    const frame = window.requestAnimationFrame(() => {
      const element = customerTermsContentRef.current;
      if (element && element.scrollHeight <= element.clientHeight) setCustomerTermsReachedEnd(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [customerTermsOpen]);

  const lastRequest = useRef(null);
  const identifier = byEmail ? loginEmail.trim().toLowerCase() : "+91" + phone;
  const validPhone = byEmail ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier) : /^[6-9]\d{9}$/.test(phone);

  useEffect(() => {
    if (resendSeconds <= 0) return undefined;
    const timer = window.setInterval(() => {
      setResendSeconds((seconds) => Math.max(0, seconds - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSeconds]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    function revealInput() {
      const input = document.activeElement;
      if (!input?.matches(".credential-card input")) return;
      const rect = input.getBoundingClientRect();
      const top = viewport.offsetTop + 16;
      const bottom = viewport.offsetTop + viewport.height - 16;
      if (rect.bottom > bottom) window.scrollBy(0, rect.bottom - bottom);
      else if (rect.top < top) window.scrollBy(0, rect.top - top);
    }
    viewport.addEventListener("resize", revealInput);
    document.addEventListener("focusin", revealInput);
    return () => {
      viewport.removeEventListener("resize", revealInput);
      document.removeEventListener("focusin", revealInput);
    };
  }, []);

  function chooseMode(nextMode) {
    sdkSession.current?.close();
    sdkSession.current = null;
    widget.current = null;
    setMode(nextMode);
    setByEmail(nextMode==="email");
    setPassword("");setConfirm("");setGrant("");
    setStage("details");
    setCode("");
    setCodeDigits(["", "", "", "", "", ""]);
    setMessage("");
    setError("");
    setDevelopmentCode("");
    setResendSeconds(0);
    setCustomerTermsAgreed(false);
    setCustomerTermsOpen(false);
    setCustomerTermsReachedEnd(false);
    lastRequest.current = null;
  }

  async function requestCode(event) {
    event?.preventDefault();
    if (submitting.current || resendSeconds || !validPhone) return;
    if(registration&&(!name.trim()||!email.trim())){setError("Enter your name and email.");return}
    if(registration&&password!==confirm){setError("Passwords do not match.");return}
    if (registration && !customerTermsAgreed) {
      setError("Please read and accept the Customer Terms & Conditions to create your account.");
      return;
    }
    submitting.current = true;
    const number = identifier;
    if (lastRequest.current?.phone !== number) {
      lastRequest.current = { phone: number, requestId: globalThis.crypto?.randomUUID?.() };
    }
    setSending(true);
    setBusy(true);
    setError("");
    setMessage("");
    setDevelopmentCode("");
    try {
      const tokenAuth = import.meta.env.VITE_MSG91_WIDGET_TOKEN;
      const browserSdk = !testOtp && Boolean(tokenAuth);
      const security = browserSdk ? { browserSdk } : {};
      const result = await request(linking ? "/api/auth/request-mobile" : "/api/auth/request-otp", {
        method: "POST",
        body: JSON.stringify({ ...security, mode:byEmail||mode==="mobile"?"signin":mode, requestId: lastRequest.current.requestId,
          ...(byEmail ? { identifier } : { phone: number }) })
      });
      if (browserSdk) {
        sdkSession.current?.close();
        sdkSession.current = null;
        widget.current = null;
        lastRequest.current = null;
        setResendSeconds(result.resendAfterSeconds || 30);
        if (!result.exchangeKey || !result.challengeId) throw new Error("Verification unavailable.");
        const session = await openWidget(tokenAuth, result);
        try { await session.send(number); }
        catch (error) { session.close(); throw error; }
        sdkSession.current = session;
        widget.current = { challengeId: result.challengeId, exchangeKey: result.exchangeKey };
      } else {
        widget.current = result.challengeId ? { challengeId: result.challengeId } : null;
        lastRequest.current = null;
      }
      if (import.meta.env.DEV && result.developmentCode) setDevelopmentCode(result.developmentCode);
      setStage("verify");
      setCode("");
      setCodeDigits(["", "", "", "", "", ""]);
      setMessage(testOtp ? "Enter the local test code. No message was sent." : "A verification code has been sent.");
      lastRequest.current = null;
      setResendSeconds(result.resendAfterSeconds ?? 30);
    } catch (requestError) {
      if (requestError.status) lastRequest.current = null;
      setError(requestError.message);
    } finally {
      submitting.current = false;
      setSending(false);
      setBusy(false);
    }
  }

  async function verifyCode(event) {
    event.preventDefault();
    if (submitting.current || code.length !== 6) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const proof = sdkSession.current
        ? { ...widget.current, widgetToken: await sdkSession.current.verify(code.trim()) }
        : { ...widget.current, code: code.trim() };
      const result = await request(linking ? "/api/auth/verify-mobile" : "/api/auth/verify-otp", {
        method: "POST",
        body: JSON.stringify({
          ...(byEmail ? { identifier } : { phone: identifier }),
          ...proof,
          mode:byEmail||mode==="mobile"?"signin":mode,
          ...(registration?{email,password,confirmPassword:confirm}:{}),
          displayName: name.trim(),
          termsAccepted: registration ? customerTermsAgreed : undefined,
          termsAcceptedAt: registration ? new Date().toISOString() : undefined,
        })
      });
      if (linking) {
        onMobileVerified(result.phone);
        return;
      }
      if(result.grant){
        setGrant(result.grant);setStage("password");setMessage("");setCode("");setDevelopmentCode("");return;
      }
      startSession(result);
      onSignedIn(result.user);
    } catch (requestError) {
      if(registration && requestError.status===409){
        // The verified registration challenge is spent. Discard its SDK session
        // and password fields before offering a different, purpose-bound flow.
        const next=["setup","login"].includes(requestError.nextStep)?requestError.nextStep:"register";
        chooseMode(next);
        setResendSeconds(resendSeconds);
        if(next==="login")setEmail("");
        if(next!=="register"){
          setMessage(requestError.message);
          return;
        }
      }
      setError(requestError.message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function save(event){
    event.preventDefault();
    if(submitting.current)return;
    if(newPassword&&password!==confirm){setError("Passwords do not match.");return}
    submitting.current=true;setBusy(true);setError("");setMessage("");
    try{
      const action=login?"login":mode==="reset"?"reset-password":"setup-password";
      const result=await request("/api/auth/"+action,{method:"POST",body:JSON.stringify({
        password,...(login?{email}:{grant,confirmPassword:confirm,...(mode==="setup"?{email}:{})})
      })});
      if(mode==="reset"){
        chooseMode("login");setMessage("Password reset successfully.");return;
      }
      startSession(result);onSignedIn(result.user);
    }catch(e){
      if(stage==="password"&&e.nextStep==="restart"){
        chooseMode(mode);
        setResendSeconds(resendSeconds);
        setError("Verification expired or already used. Request a new code.");
      }else{
        if(stage==="password"&&mode==="setup"&&e.status===409){
          setLoginEmail(email);
          setEmail("");
          setPassword("");
          setConfirm("");
        }
        setError(e.message);
      }
    }finally{submitting.current=false;setBusy(false)}
  }
  const title=stage==="verify"?(mode==="reset"?"Verify recovery OTP":byEmail?"Verify email":"Verify mobile number"):
    stage==="password"?(mode==="reset"?"Reset password":"Set up email sign-in"):
    linking?"Verify mobile number":({login:"Sign in",register:"Create account",reset:"Forgot password?",setup:"Mobile sign-in",mobile:"Sign in with mobile OTP",email:"Verified email sign-in"})[mode];
  const mobile=stage==="details"&&!login&&!byEmail;
  const needsEmail=login||registration||stage==="password"&&mode==="setup";
  return (<main className="credential-page">
    <section className="credential-card" aria-labelledby="auth-title">
      <div className="credential-brand"><img src="/favicon.svg" alt=""/>BYS <small>Book Your Saloon</small></div>
      <h1 id="auth-title">{title}</h1>
      {testOtp&&!login&&stage!=="password"&&<small>Local test mode · No SMS sent</small>}
      {message&&<p role="status">{message}</p>}
      {stage==="verify"?<><p>Enter the 6-digit code for <b>{identifier}</b>.</p>
          <form onSubmit={verifyCode} className="stack-form auth-form">
            <label className="field" htmlFor="auth-code">
              <span>{locale === "ta" ? "சரிபார்ப்பு குறியீடு" : "Verification code"}</span>
              <div className="auth-code-grid" onPaste={(event) => {
                const pasted = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
                if (!pasted) return;
                event.preventDefault();
                const digits = Array.from({ length: 6 }, (_, i) => pasted[i] || "");
                setCodeDigits(digits);
                setCode(digits.join(""));
                codeInputs.current[Math.min(pasted.length, 5)]?.focus();
              }}>
                {codeDigits.map((digit, index) => (
                  <input
                    key={index}
                    ref={(element) => { codeInputs.current[index] = element; }}
                    id={index === 0 ? "auth-code" : undefined}
                    type="text"
                    inputMode="numeric"
                    autoComplete={index === 0 ? "one-time-code" : "off"}
                    pattern="[0-9]*"
                    maxLength={index === 0 ? 6 : 1}
                    value={digit}
                    aria-label={`Verification digit ${index + 1}`}
                    onChange={(event) => {
                      const value = event.target.value.replace(/\D/g, "");
                      if (value.length === 6) {
                        setCodeDigits(value.split(""));
                        setCode(value);
                        codeInputs.current[5]?.focus();
                        return;
                      }
                      const nextDigit = value.slice(-1);
                      const next = [...codeDigits];
                      next[index] = nextDigit;
                      setCodeDigits(next);
                      setCode(next.join(""));
                      if (nextDigit && index < 5) codeInputs.current[index + 1]?.focus();
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Backspace" && !codeDigits[index] && index > 0) {
                        codeInputs.current[index - 1]?.focus();
                      }
                    }}
                    required
                  />
                ))}
              </div>
            </label>
            <div className="auth-resend-row">
              <button type="button" className="auth-resend" disabled={busy || resendSeconds > 0} onClick={requestCode}>
                {sending ? "Sending…" : resendSeconds > 0 ? `Resend in ${resendSeconds}s` : "Resend code"}
              </button>
              <button type="button" className="auth-change-number" disabled={busy} onClick={() => {setStage("details");setError("");setMessage("");setCode("");setResendSeconds(0);sdkSession.current?.close();sdkSession.current=null;widget.current=null}}>
                {byEmail ? "Change email" : "Change number"}
              </button>
            </div>
            <button type="submit" className="auth-primary-button" disabled={busy || code.length !== 6}>
              <span className="auth-button-label">{busy && !sending ? "Verifying…" : "Verify and continue"}</span>
              <span className="auth-button-arrow" aria-hidden="true">→</span>
            </button>
          </form>
        </>:<form className="credentials" onSubmit={login||stage==="password"?save:requestCode}>
          {registration&&<label>Full name<input autoComplete="name" value={name} maxLength={80} required pattern=".*[^ ].*" onChange={e=>setName(e.target.value)}/></label>}
          {(needsEmail||byEmail)&&<label>Email address<input type="email" maxLength={254} autoComplete={login?"username":"email"} required
            pattern="[^@ ]+@[^@ ]+[.][^@ ]+" value={byEmail?loginEmail:email} onChange={e=>(byEmail?setLoginEmail:setEmail)(e.target.value)}/></label>}
          {mobile&&<>
            {mode==="reset"&&<small>Enter the mobile number registered to your account.</small>}
            <label>Mobile number<span className="credential-phone">+91<input type="tel" inputMode="numeric" autoComplete="tel-national" required pattern="[6-9][0-9]{9}"
              placeholder="10-digit mobile number" value={phone} onChange={e=>setPhone(e.target.value.replace(/\D/g,"").replace(/^91(?=\d{10}$)/,"").slice(0,10))}/></span></label>
            {phone.length===10&&!validPhone&&<small role="alert">Enter a valid Indian mobile number.</small>}
          </>}
          {newPassword&&<NewPassword {...{password,setPassword,confirm,setConfirm}} label={registration?"Password":"New password"}/>}
          {login&&<><PasswordField current label="Password" value={password} onChange={setPassword}/>
            <button type="button" className="forgot" onClick={()=>chooseMode("reset")}>Forgot password?</button></>}
          {registration&&<div className="credential-terms"><input type="checkbox" required aria-label="Accept terms and privacy policy" checked={customerTermsAgreed} disabled={!customerTermsAgreed} onChange={e=>setCustomerTermsAgreed(e.target.checked)}/>
            <button type="button" onClick={()=>setCustomerTermsOpen(true)}>Read the Terms &amp; Conditions and Privacy Policy</button></div>}
          <button className="credential-action" disabled={busy||resendSeconds>0&&stage==="details"&&!login}>
            {busy?"Please wait…":resendSeconds>0&&stage==="details"&&!login?`Try again in ${resendSeconds}s`:registration?"Create account":login?"Sign in":stage==="password"?(mode==="reset"?"Reset password":"Save and sign in"):"Send OTP"}
          </button>
        </form>}
        {error&&<p role="alert">{error}</p>}
        {import.meta.env.DEV&&developmentCode&&<small>Development code: {developmentCode}</small>}
        {!linking&&<footer>
          {mode==="setup"&&stage==="password"&&<button disabled={busy} onClick={()=>{
            chooseMode("mobile");
            setResendSeconds(resendSeconds);
            setMessage("Request a fresh sign-in code to access your existing account without changing its email.");
          }}>Sign in with mobile instead</button>}
          {mode==="setup"&&stage==="password"&&error&&<button disabled={busy} onClick={()=>{
            chooseMode("email");
            setMessage("Verify the email to open its original account. This won’t link the two accounts.");
          }}>Use verified email OTP</button>}
          {login&&<><button disabled={busy} onClick={()=>chooseMode("setup")}>Previously signed in with mobile OTP?</button>
            <button disabled={busy} onClick={()=>chooseMode("email")}>Use verified email OTP</button></>}
          <div>{registration?"Already have an account? ":login?"Don't have an account? ":""}
          <button disabled={busy} onClick={()=>chooseMode(login?"register":"login")}>{login?"Create account":registration?"Sign in":"Back to sign in"}</button></div>
        </footer>}
        {customerTermsOpen && (
          <BottomSheet title="Customer Terms & Privacy Policy" className="customer-terms-sheet" onClose={() => setCustomerTermsOpen(false)}>
            <article className="customer-terms-content" ref={customerTermsContentRef} onScroll={(event) => {
              const element = event.currentTarget;
              if (element.scrollHeight - element.scrollTop - element.clientHeight < 24) setCustomerTermsReachedEnd(true);
            }}>
              <p><strong>Welcome to BYS!</strong></p>
              <p>BYS is an online platform that allows customers to discover nearby barber shops, explore services, check availability, book appointments and manage bookings.</p>
              <p>By creating an account or using BYS, you agree to the following Terms &amp; Conditions.</p>

              <h3>1. Acceptance of Terms</h3>
              <p>By registering or using BYS, you confirm that you have read and understood these terms, agree to comply with applicable policies, are legally capable of entering an agreement, and will provide accurate information.</p>

              <h3>2. Account Registration</h3>
              <ul><li>Provide accurate registration information.</li><li>Protect login credentials and report suspected unauthorized access.</li><li>Do not create accounts using another person's identity without authorization.</li><li>BYS may suspend misuse or false-account activity.</li></ul>

              <h3>3. Booking Appointments</h3>
              <p>Availability depends on schedules supplied by registered barber shops. Confirmation is displayed or communicated through BYS. Review service, price, barber and appointment details before confirming.</p>

              <h3>4. Cancellation and Rescheduling</h3>
              <p>Cancellation and rescheduling follow the applicable shop policy. Repeated no-shows or misuse may lead to booking restrictions. Refund eligibility depends on the disclosed payment and cancellation policy.</p>

              <h3>5. Payments and Refunds</h3>
              <p>Pay at the shop or through supported online methods. Advance payments and deposits must be disclosed before payment. Refund processing time depends on providers and banks.</p>

              <h3>6. Barber Shop Services</h3>
              <p>Registered shops independently provide services. BYS connects customers and shops but does not guarantee service quality or outcomes.</p>

              <h3>7. Customer Responsibilities</h3>
              <ul><li>Do not provide false information or make fraudulent bookings.</li><li>Do not misuse offers, threaten staff or customers, access another account, damage systems or use the platform unlawfully.</li></ul>

              <h3>8. Location Services</h3>
              <p>Location permission helps identify nearby shops and directions. You may disable it and search manually.</p>

              <h3>9. Notifications and Communication</h3>
              <p>BYS may send confirmations, reminders, cancellations and account notices. Promotional messages follow applicable consent and preference settings.</p>

              <h3>10. Account Suspension and Termination</h3>
              <p>BYS may suspend or terminate an account for violations, fraud, abuse, unlawful use or security threats. Account deletion requests may be submitted through settings or support.</p>

              <h3>11. Limitation of Liability</h3>
              <p>To the extent permitted by law, BYS is not responsible for service disputes, shop cancellations, service quality, inaccurate shop information or technical interruptions. Mandatory liability cannot be excluded.</p>

              <h3>12. Privacy and Personal Information</h3>
              <p>Customer information is handled according to the BYS Privacy Policy and applicable Indian data protection laws.</p>

              <h3>13. Changes to These Terms</h3>
              <p>BYS may update these terms and communicate important changes through the app or registered channels. Continued use is subject to applicable law and required acceptance.</p>

              <h3>14. Governing Law and Jurisdiction</h3>
              <p>These terms are governed by Indian law. Subject to mandatory consumer and jurisdictional requirements, disputes are subject to competent courts in Tamil Nadu, India.</p>

              <h3>15. Contact Information</h3>
              <p>Platform: BYS. Questions or complaints may be sent through BYS support.</p>

              <p className="customer-terms-confirmation">By selecting “Agree”, you confirm that you have read and accepted these Customer Terms &amp; Conditions and Privacy Policy.</p>
            </article>
            <div className="customer-terms-actions">
              <small>{customerTermsReachedEnd ? "You’ve reached the end of the terms." : "Scroll to the end to enable agreement."}</small>
              <button type="button" className="auth-primary-button customer-terms-agree" disabled={!customerTermsReachedEnd} onClick={() => { setCustomerTermsAgreed(true); setCustomerTermsReachedEnd(false); setCustomerTermsOpen(false); }}>
                <span>Agree &amp; continue</span><span aria-hidden="true">✓</span>
              </button>
            </div>
          </BottomSheet>
        )}
      </section>
    </main>
  );
}
