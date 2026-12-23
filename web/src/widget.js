// Load only when Render selects Widget. Give the SDK its own console so its
// diagnostic logging cannot print provider responses in the app console.
const sources = ["https://verify.msg91.com/otp-provider.js", "https://verify.phone91.com/otp-provider.js"];
const unavailable = "Mobile verification is unavailable. Please try again later.";

function load(frame, src) {
  return new Promise((resolve, reject) => {
    const script = frame.contentDocument.createElement("script");
    const timer = setTimeout(() => reject(new Error(unavailable)), 10000);
    script.src = src;
    script.referrerPolicy = "no-referrer";
    script.onload = () => { clearTimeout(timer); resolve(); };
    script.onerror = () => { clearTimeout(timer); reject(new Error(unavailable)); };
    frame.contentDocument.head.append(script);
  });
}

// Some SDK versions omit policy fields. Never accept an explicit mismatch.
export function validateWidgetSettings(settings) {
  if ((settings.otpLength != null && Number(settings.otpLength) !== 6) ||
      (settings.retryTime != null && Number(settings.retryTime) !== 30)) {
    throw new Error(unavailable);
  }
}

export async function openWidget(tokenAuth, reservation) {
  const widgetId = "366c7667786e363734323731";
  if (!tokenAuth?.trim()) throw new Error(unavailable);
  for (const source of sources) {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "Mobile verification";
    // about:blank inherits the origin but has no hostname for hCaptcha.
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(reject, 10000);
        frame.onload = () => {
          clearTimeout(timer);
          frame.onload = null;
          resolve();
        };
        frame.src = "/captcha-frame.html";
        document.body.append(frame);
      });
      if (frame.contentWindow.location.origin !== location.origin ||
          !frame.contentDocument.getElementById("trimtime-captcha")) throw new Error();
    } catch {
      frame.remove();
      throw new Error(unavailable);
    }
    const sdk = frame.contentWindow;
    try {
      sdk.console = new Proxy({}, { get: () => () => {} });
      await load(frame, source);
    } catch {
      frame.remove();
      continue; // Alternate CDN only for script loading. Never retry a send automatically.
    }
    try {
      let failed = false;
      // Supplying identifier here can auto-send. Only sendOtp receives the identifier.
      if (reservation && reservation.widgetId !== widgetId) throw new Error();
      sdk.initSendOTP({ widgetId, tokenAuth,
        exposeMethods: true, identifier: null, captchaRenderId: "trimtime-captcha",
        success() {}, failure() { failed = true; } });
      for (let i = 0; i < 200 && !failed && !sdk.getWidgetData?.(); i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (failed || !sdk.getWidgetData?.()) throw new Error();
      const settings = sdk.getWidgetData();
      validateWidgetSettings(settings);
      if (!settings.captchaValidations || settings.widgetMeta?.captcha_type !== 1) throw new Error();
      await showCaptcha(frame, sdk, () => failed);
      return browserSession(sdk, frame);
    } catch {
      frame.remove();
      throw new Error(unavailable);
    }
  }
  throw new Error(unavailable);
}

// Keep the iframe in place. Moving it into a dialog reloads the SDK.
async function showCaptcha(frame, sdk, failed) {
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel verification";
  cancel.className = "widget-cancel";
  let cancelled = false;
  cancel.onclick = () => { cancelled = true; };
  document.body.append(cancel);
  frame.className = "widget-captcha";
  frame.title = "Complete the security check";
  frame.hidden = false;
  frame.focus();
  try {
    for (let i = 0; i < 1200 && !cancelled && !failed() && frame.isConnected; i++) {
      if (sdk.isCaptchaVerified?.()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(unavailable);
  } finally {
    cancel.remove();
    frame.hidden = true;
    frame.className = "";
  }
}

// One SDK instance per reservation. A resend starts a fresh reservation and
// CAPTCHA, never retryOtp on an older proof with a longer provider lifetime.
export function browserSession(sdk, frame) {
  let sent = false, busy = false;
  const close = () => frame.remove();
  async function invoke(method, value) {
    if (busy || !frame.isConnected) throw new Error(unavailable);
    busy = true;
    try {
      return await new Promise((resolve, reject) => {
        const fail = () => reject(new Error(method === "verifyOtp"
          ? "Verification failed. Check the code or request a new one." : unavailable));
        const timer = setTimeout(() => { close(); fail(); }, 20000);
        const done = callback => result => { clearTimeout(timer); callback(result); };
        const failure = done(fail);
        try {
          Promise.resolve(sdk[method](value, done(resolve), failure)).catch(failure);
        } catch { failure(); }
      });
    } finally { busy = false; }
  }
  return {
    close,
    async send(identifier) {
      if (sent || !sdk.isCaptchaVerified?.()) throw new Error(unavailable);
      sent = true;
      const recipient = identifier.includes("@") ? identifier : identifier.replace(/^\+91/, "91");
      const result = await invoke("sendOtp", recipient);
      if (result?.type !== "success" || result.invisibleVerified) throw new Error(unavailable);
    },
    async verify(code) {
      if (!sent || !/^\d{6}$/.test(code)) throw new Error(unavailable);
      const result = await invoke("verifyOtp", code);
      const token = result?.["access-token"] || result?.message;
      if (result?.type !== "success" || typeof token !== "string") throw new Error(unavailable);
      close();
      return token;
    }
  };
}
