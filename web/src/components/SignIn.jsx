import { openWidget } from "../widget.js";
import React, { useEffect, useRef, useState } from "react";
import { request, startSession } from "../api.js";
import { Feedback } from "./ui.jsx";

export default function SignIn({ onSignedIn, onMobileVerified }) {
  const [mode, setMode] = useState("signin");
  const [stage, setStage] = useState("details");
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
  const locale = (() => {
    try { return localStorage.getItem("trimtime.locale") === "ta" ? "ta" : "en"; }
    catch { return "en"; }
  })();
  const submitting = useRef(false);
  const widget = useRef(null);
  const sdkSession = useRef(null);
  useEffect(() => () => sdkSession.current?.close(), []);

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
      if (!input?.matches(".auth-sheet input")) return;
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
    setStage("details");
    setCode("");
    setCodeDigits(["", "", "", "", "", ""]);
    setMessage("");
    setError("");
    setDevelopmentCode("");
    setResendSeconds(0);
    lastRequest.current = null;
  }

  async function requestCode(event) {
    event?.preventDefault();
    if (submitting.current || resendSeconds || !validPhone) return;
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
        body: JSON.stringify({ ...security, mode, requestId: lastRequest.current.requestId,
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
      setMessage("A verification code has been sent.");
      lastRequest.current = null;
      setResendSeconds(result.resendAfterSeconds || 30);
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
        body: JSON.stringify({ ...(byEmail ? { identifier } : { phone: identifier }), ...proof, mode, displayName: name.trim() })
      });
      if (linking) {
        onMobileVerified(result.phone);
        return;
      }
      startSession(result);
      let signedInUser = result.user;
      if (!byEmail && result.created && email.trim()) {
        try {
          await request("/api/me/profile", { method: "PATCH", body: JSON.stringify({ email: email.trim() }) });
          signedInUser = { ...result.user, email: email.trim() };
        } catch {
          onSignedIn(result.user, "Your account is ready. Please check your email address in Profile.");
          return;
        }
      }
      onSignedIn(signedInUser);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const title = mode === "signup"
    ? "Create your account"
    : locale === "ta" ? "மீண்டும் வருக" : "Welcome back.";

  return (
    <main className={`auth-page auth-page--${mode}${stage === "verify" ? " auth-stage-verify" : ""}`}>
      {mode === "signin" ? (
        <div className="auth-hero">
          <div className="auth-brand"><span className="auth-scissors" aria-hidden="true">✂</span><strong>Trim<span>Time</span></strong></div>
          <span className="auth-hero-clock" aria-hidden="true"><span>✂</span></span>
          <h1>{locale === "ta" ? <>உங்கள் மிடுக்கு.<br />உங்கள் நடை.</> : <>Your time.<br />Your style.</>}</h1>
        </div>
      ) : (
        <>
          <header className="auth-signup-header">
            <div className="auth-brand auth-brand-compact"><span className="auth-scissors" aria-hidden="true">✂</span><strong>Trim<span>Time</span></strong></div>
          </header>
          {stage === "details" && <div className="auth-signup-heading">
            <span className="auth-signup-icon" aria-hidden="true">✂</span>
            <h1><span>Good hair.</span><br /><strong>Great timing.</strong></h1>
            <p>Get started with TrimTime.</p>
          </div>}
        </>
      )}

      <section className="auth-sheet" aria-labelledby="auth-title">
        <div className="auth-sheet-grabber" aria-hidden="true"><span /></div>
        {testOtp && <strong role="status">TEST MODE — No real OTP will be sent.</strong>}
        <h2 id="auth-title">{stage === "verify" ? (byEmail ? "Verify your email" : "Verify your number") : linking ? "Verify your mobile" : title}</h2>
        <p className="auth-sheet-subtitle">
          {stage === "verify"
            ? `Enter the 6-digit code sent to ${identifier}`
            : linking ? "Verify your mobile before booking or joining a queue."
            : mode === "signup"
              ? "Create your TrimTime account."
            : locale === "ta" ? "உங்கள் அடுத்த சேவையை முன்பதிவு செய்ய உள்நுழைக." : "Sign in to book your next look."}
        </p>

        {stage === "details" ? (
          <form onSubmit={requestCode} className="stack-form auth-form">
            {mode === "signup" && (
              <label className="field" htmlFor="auth-full-name">
                <span>Full name</span>
                <input
                  id="auth-full-name"
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Enter your name"
                  maxLength={80}
                  required
                />
              </label>
            )}
            <div className="auth-contact">
              {!linking && (testOtp || import.meta.env.VITE_MSG91_WIDGET_TOKEN) && (
                <button type="button" className="auth-change-number contact-switch" disabled={busy}
                  onClick={() => { chooseMode(mode); setByEmail(!byEmail); }}>
                  {byEmail ? "Use mobile" : "Use email"}
                </button>
              )}
              {byEmail ? (
                <label className="field" htmlFor="login-email">
                  <span>Email address</span>
                  <input id="login-email" type="email" autoComplete="email" disabled={busy}
                    maxLength={254} required value={loginEmail} placeholder="Your email address"
                    onChange={event => setLoginEmail(event.target.value)} />
                </label>
              ) : (
            <label className="field" htmlFor="auth-phone">
              <span>{locale === "ta" ? "மொபைல் எண்" : "Mobile number"}</span>
              <span className="auth-phone-control">
                <span className="auth-phone-prefix" aria-label="India country code">🇮🇳 <strong>+91</strong></span>
                <input
                  disabled={busy}
                  id="auth-phone"
                  type="tel"
                  autoComplete="tel-national"
                  inputMode="numeric"
                  pattern="[0-9]{10}"
                  maxLength={24}
                  value={phone}
                  onChange={(event) => {
                    const input = event.target.value.replace(/[()\s.-]/g, "");
                    const national = input.replace(/^(?:\+91|0091|91|0)(?=\d{10}$)/, "");
                    setPhone(national);
                    if (lastRequest.current?.phone !== "+91" + national) lastRequest.current = null;
                  }}
                  placeholder="Enter mobile number"
                  required
                />
              </span>
            </label>
              )}
            </div>
            {!byEmail && mode === "signup" && (
              <label className="field" htmlFor="auth-email">
                <span>Email <span className="auth-optional">Optional</span></span>
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="Your email address"
                  maxLength={320}
                />
              </label>
            )}
            {!byEmail && phone.length >= 10 && !validPhone && <span role="alert">Enter a valid 10-digit Indian mobile number.</span>}
            <button type="submit" className="auth-primary-button" disabled={busy || resendSeconds > 0 || !validPhone || (mode === "signup" && !name.trim())}>
              <span className="auth-button-label">
                {busy ? "Sending code…" : resendSeconds ? `Retry in ${resendSeconds}s` : mode === "signup" ? "Create account" : "Continue"}
              </span>
              <span className="auth-button-arrow" aria-hidden="true">→</span>
            </button>
          </form>
        ) : (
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
              <button type="button" className="auth-change-number" disabled={busy} onClick={() => chooseMode(mode)}>
                {byEmail ? "Change email" : "Change number"}
              </button>
            </div>
            <button type="submit" className="auth-primary-button" disabled={busy || code.length !== 6}>
              <span className="auth-button-label">{busy && !sending ? "Verifying…" : "Verify and continue"}</span>
              <span className="auth-button-arrow" aria-hidden="true">→</span>
            </button>
          </form>
        )}

        <Feedback error={error} success={message} />
        {import.meta.env.DEV && developmentCode && <p className="dev-code">Development code: <strong>{developmentCode}</strong></p>}
        {!linking && (stage === "details" || error) && (
          <p className="auth-mode-switch">
            {mode === "signup" ? "Already registered?" : locale === "ta" ? "TrimTime-க்கு புதியவரா?" : "New to TrimTime?"}{" "}
            <button type="button" disabled={busy} onClick={() => chooseMode(mode === "signup" ? "signin" : "signup")}>
              {mode === "signup" ? "Sign in" : "Create account"}
            </button>
          </p>
        )}
        <p className="auth-terms">
          {mode === "signup"
            ? "By creating an account, you agree to our Terms of Service and Privacy Policy."
            : locale === "ta"
              ? "தொடர்வதன் மூலம் விதிமுறைகள் மற்றும் தனியுரிமைக் கொள்கையை ஏற்கிறீர்கள்."
              : "By continuing, you agree to our Terms of Service and Privacy Policy."}
        </p>
      </section>
    </main>
  );
}
