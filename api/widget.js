import { AuthError } from "./errors.js";

export const WIDGET_ID = "366c7667786e363734323731";

export async function verifyWidgetIdentity(token, identifier, authKey, transport = fetch) {
  const invalid = () => new AuthError("Verification expired or invalid. Request a new code.", 401);
  if (typeof token !== "string" || token.length > 8192 ||
      !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw invalid();
  let result;
  try {
    const response = await transport("https://api.msg91.com/api/v5/widget/verifyAccessToken", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
      headers: { authkey: authKey, "content-type": "application/json" },
      body: JSON.stringify({ "access-token": token }),
    });
    if (!response.ok) throw new Error();
    result = await response.json();
  } catch {
    throw new AuthError("Verification service unavailable. Please try again later.", 503);
  }
  if (identifier.includes("@")) {
    if (result?.type !== "success" || typeof result.message !== "string" ||
        result.message.trim().toLowerCase() !== identifier) throw invalid();
    return;
  }
  if (result?.type !== "success" || typeof result.message !== "string" ||
      !/^\+?91[6-9]\d{9}$/.test(result.message) || result.message.replace(/^\+/, "") !== identifier.slice(1)) {
    throw invalid();
  }
}

// Use only the fixed Widget SDK transport for CAPTCHA-bearing sends. Neither
// endpoint nor Widget ID nor recipient is supplied by the browser transport.
async function widgetCall(action, payload, tokenAuth, transport = fetch) {
  try {
    const response = await transport("https://control.msg91.com/api/v5/widget/" + action, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
      headers: { Accept: "application/json", "Content-Type": "application/json", tokenAuth },
      body: JSON.stringify({ ...payload, widgetId: WIDGET_ID, tokenAuth }),
    });
    if (response.ok) {
      const result = await response.json();
      if (result?.type === "success") return result;
      if (action === "verifyOtp" && result?.type === "error") return null;
    }
  } catch { /* Never propagate SDK responses or request details. */ }
  throw new AuthError("Mobile or email verification unavailable.", 503);
}

export function checkWidgetClient({ tokenAuth, captcha } = {}) {
  if (typeof tokenAuth !== "string" || !/^[!-~]{1,4096}$/.test(tokenAuth) ||
      typeof captcha !== "string" || !/^[!-~]{1,16384}$/.test(captcha)) {
    throw new AuthError("Complete the security check and try again.", 400);
  }
}

export async function dispatchWidget(identifier, client, transport) {
  const result = await widgetCall("sendOtp", {
    identifier: identifier.startsWith("+91") && !identifier.includes("@") ? identifier.slice(1) : identifier,
    token: client.captcha,
  }, client.tokenAuth, transport);
  const id = result.data?.request_id || result.data?.reqId || result.message;
  if (result.invisibleVerified || typeof id !== "string" || !/^[a-zA-Z0-9_-]{8,160}$/.test(id)) {
    throw new AuthError("Delivery could not be confirmed.", 503);
  }
  return id;
}

export async function redeemWidget(reqId, otp, tokenAuth, identifier, authKey, transport) {
  const result = await widgetCall("verifyOtp", { reqId, otp }, tokenAuth, transport);
  const token = result?.["access-token"] || result?.message;
  await verifyWidgetIdentity(token, identifier, authKey, transport);
  return token;
}
