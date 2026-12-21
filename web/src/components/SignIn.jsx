import React, { useEffect, useRef, useState } from "react";
import { request, setAccessToken } from "../api.js";
import { Feedback } from "./ui.jsx";

export default function SignIn({ onSignedIn }) {
  const [mode, setMode] = useState("signin");
  const [stage, setStage] = useState("details");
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
  const [resendSeconds, setResendSeconds] = useState(0);
  const locale = (() => {
    try { return localStorage.getItem("trimtime.locale") === "ta" ? "ta" : "en"; }
    catch { return "en"; }
  })();
  const validPhone = /^\d{10}$/.test(phone);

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
    setMode(nextMode);
    setStage("details");
    setCode("");
    setCodeDigits(["", "", "", "", "", ""]);
    setMessage("");
    setError("");
    setDevelopmentCode("");
    setResendSeconds(0);
  }

  async function requestCode(event) {
    event?.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    setDevelopmentCode("");
    try {
      const result = await request("/api/auth/request-otp", {
        method: "POST",
        body: JSON.stringify({ phone: `+91${phone}` })
      });
      if (import.meta.env.DEV && result.developmentCode) setDevelopmentCode(result.developmentCode);
      setStage("verify");
      setCode("");
      setCodeDigits(["", "", "", "", "", ""]);
      setMessage("If this number can sign in, a verification code has been sent.");
      setResendSeconds(24);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await request("/api/auth/verify-otp", {
        method: "POST",
        body: JSON.stringify({ phone: `+91${phone}`, code: code.trim() })
      });
      setAccessToken(result.token);
      let signedInUser = result.user;
      if (mode === "signup") {
        try {
          const profileUpdate = { displayName: name.trim() };
          if (email.trim()) profileUpdate.email = email.trim();
          await request("/api/me/profile", {
            method: "PATCH",
            body: JSON.stringify(profileUpdate)
          });
          signedInUser = {
            ...result.user,
            displayName: name.trim(),
            email: email.trim() || result.user.email || null,
          };
        } catch (profileError) {
          onSignedIn(result.user, `Your account was created, but your profile details could not be saved: ${profileError.message}`);
          return;
        }
      }
      onSignedIn(signedInUser);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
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
        <h2 id="auth-title">{stage === "verify" ? "Verify your number" : title}</h2>
        <p className="auth-sheet-subtitle">
          {stage === "verify"
            ? `Enter the 6-digit code sent to +91 ${phone}`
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
            <label className="field" htmlFor="auth-phone">
              <span>{locale === "ta" ? "மொபைல் எண்" : "Mobile number"}</span>
              <span className="auth-phone-control">
                <span className="auth-phone-prefix" aria-label="India country code">🇮🇳 <strong>+91</strong></span>
                <input
                  id="auth-phone"
                  type="tel"
                  autoComplete="tel-national"
                  inputMode="numeric"
                  pattern="[0-9]{10}"
                  maxLength={10}
                  value={phone}
                  onChange={(event) => setPhone(event.target.value.replace(/\D/g, "").slice(0, 10))}
                  placeholder="Enter mobile number"
                  required
                />
              </span>
            </label>
            {mode === "signup" && (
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
            <button type="submit" className="auth-primary-button" disabled={busy || !validPhone || (mode === "signup" && !name.trim())}>
              <span className="auth-button-label">
                {busy ? "Sending code…" : mode === "signup" ? "Create account" : "Continue"}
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
                {resendSeconds > 0 ? `Resend in ${resendSeconds}s` : "Resend code"}
              </button>
              <button type="button" className="auth-change-number" onClick={() => chooseMode(mode)}>
                Change number
              </button>
            </div>
            <button type="submit" className="auth-primary-button" disabled={busy || code.length !== 6}>
              <span className="auth-button-label">{busy ? "Verifying…" : "Verify and continue"}</span>
              <span className="auth-button-arrow" aria-hidden="true">→</span>
            </button>
          </form>
        )}

        <Feedback error={error} success={message} />
        {import.meta.env.DEV && developmentCode && <p className="dev-code">Development code: <strong>{developmentCode}</strong></p>}
        {stage === "details" && (
          <p className="auth-mode-switch">
            {mode === "signup" ? "Already registered?" : locale === "ta" ? "TrimTime-க்கு புதியவரா?" : "New to TrimTime?"}{" "}
            <button type="button" onClick={() => chooseMode(mode === "signup" ? "signin" : "signup")}>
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
