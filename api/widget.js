import { AuthError } from "./errors.js";

export const WIDGET_ID = "366c7667786e363734323731";

export async function verifyWidgetIdentity(token, identifier, authKey, transport = fetch) {
  function invalid(reason) {
    // Keep all provider values and identity data out of verification logs.
    console.warn("MSG91 widget", { action: "verifyAccessToken", reason });
    return new AuthError("Verification expired or invalid. Request a new code.", 401);
  }
  if (typeof token !== "string" || token.length > 8192 ||
      !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw invalid("invalid_token_format");
  let result;
  try {
    // Match the OTP Widget dashboard’s server-side integration contract.
    const response = await transport("https://control.msg91.com/api/v5/widget/verifyAccessToken", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authkey: authKey.trim(), "access-token": token }),
    });
    if (!response.ok) throw new Error();
    result = await response.json();
  } catch {
    throw new AuthError("Verification service unavailable. Please try again later.", 503);
  }
  if (result?.type === "error") {
    // Match whole labels only. Unknown messages can contain private data.
    const message = typeof result.message === "string" ? result.message.trim() : "";
    if (/^(?:authentication\s*failure(?:\s*-\s*(?:invalid auth value|authkey header missing))?|invalid authkey)[.!]?$/i.test(message)) {
      throw invalid("provider_auth_rejected");
    }
    if (/^invalid access token[.!]?$/i.test(message)) throw invalid("provider_token_invalid");
    if (/^access token field is required[.!]?$/i.test(message)) throw invalid("provider_token_missing");
    if (/^(?:access )?token (?:is |has been )?already verified[.!]?$/i.test(message)) {
      throw invalid("provider_already_verified");
    }
    throw invalid("provider_rejected");
  }
  if (result?.type !== "success" || typeof result.message !== "string") {
    throw invalid("unexpected_response_shape");
  }
  if (identifier.includes("@")) {
    const verified = result.message.trim().toLowerCase();
    if (verified !== identifier) {
      throw invalid(verified.includes("@") ? "identifier_mismatch" : "identifier_format_invalid");
    }
  } else {
    if (!/^\+?91[6-9]\d{9}$/.test(result.message)) throw invalid("identifier_format_invalid");
    if (result.message.replace(/^\+/, "") !== identifier.slice(1)) throw invalid("identifier_mismatch");
  }
  return result;
}

// Call only after MSG91 has verified the token and matched the requested
// identifier. Its documented response does not require exp/iat, and real
// Widget tokens can omit both. The provider is the token-validity authority;
// the local reservation expiry and atomic redemption still gate login.
export function widgetProofDeadline(token, maxAgeSeconds, now = Math.floor(Date.now() / 1000)) {
  const denied = () => new AuthError("Invalid or expired verification.", 401);
  let claims;
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  } catch { throw denied(); }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) throw denied();
  let deadline = now + maxAgeSeconds;
  if (Object.hasOwn(claims, "exp")) {
    if (!Number.isSafeInteger(claims.exp) || claims.exp <= now) throw denied();
    deadline = Math.min(deadline, claims.exp);
  }
  if (Object.hasOwn(claims, "iat")) {
    if (!Number.isSafeInteger(claims.iat) || claims.iat > now + 30 ||
        claims.iat + maxAgeSeconds <= now) throw denied();
    deadline = Math.min(deadline, claims.iat + maxAgeSeconds);
  }
  return deadline;
}

// The provider may echo contact details and credentials even on errors.
// Never emit raw values. Only exact, pre-approved symbolic codes may leave this module.
const safeCodes = new Map([
  ["INVALID_CAPTCHA_TOKEN", "captcha_rejected"],
  ["INVALID_WIDGET_ID", "invalid_widget"],
  ["INVALID_AUTH_VALUE", "auth_rejected"],
  ["INVALID_IDENTIFIER", "invalid_identifier"],
  ["INSUFFICIENT_BALANCE", "balance"],
  ["RATE_LIMIT_EXCEEDED", "limited"],
  ["DOMAIN_NOT_ALLOWED", "origin_rejected"],
]);

function providerCode(result) {
  return [result?.errorCode, result?.error_code, result?.code, result?.error?.code,
    result?.errors?.[0]?.code, result?.data?.code, result?.data?.errorCode]
    .find(code => safeCodes.has(code));
}

function rejectionReason(result, status) {
  const message = [result?.message, result?.errors?.[0], result?.error, result?.error?.message,
    result?.errors?.[0]?.message, result?.data?.message]
    .filter(value => typeof value === "string").join(" ");
  if (/captcha/i.test(message)) return "captcha_rejected";
  if (/domain|origin|referrer/i.test(message)) return "origin_rejected";
  if (/invalid widget/i.test(message)) return "invalid_widget";
  if (/authentication failure|authkey|tokenauth|invalid auth/i.test(message)) return "auth_rejected";
  if (/balance|wallet|credit/i.test(message)) return "balance";
  if (/limit exceeded|too many requests/i.test(message) || status === 429) return "limited";
  if (/invalid (email|mobile|identifier)/i.test(message)) return "invalid_identifier";
  return status >= 300 ? "upstream_http" : "unexpected_response";
}

function unavailable(action, status, reason, code) {
  const diagnostic = { action, status, reason };
  if (safeCodes.has(code)) diagnostic.providerCode = code;
  console.warn("MSG91 widget", diagnostic);
  throw new AuthError("Mobile or email verification unavailable.", 503);
}

// Existing SDK transport. Do not automatically retry ambiguous dispatches.
async function widgetCall(action, payload, tokenAuth, transport = fetch) {
  let status = 0;
  try {
    const response = await transport("https://control.msg91.com/api/v5/widget/" + action, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
      headers: { Accept: "application/json", "Content-Type": "application/json", tokenAuth },
      body: JSON.stringify({ ...payload, widgetId: WIDGET_ID, tokenAuth }),
    });
    status = response.status;
    const result = await response.json();
    if (response.ok && result?.type === "success") return { result, status };
    if (response.ok && action === "verifyOtp" && result?.type === "error") return null;
    const code = providerCode(result);
    return unavailable(action, status, safeCodes.get(code) ?? rejectionReason(result, status), code);
  } catch (error) {
    if (error instanceof AuthError) throw error;
    const timeout = ["TimeoutError", "AbortError"].includes(error?.name);
    return unavailable(action, status, timeout ? "timeout" : status ? "invalid_response" : "transport");
  }
}

export function checkWidgetClient({ tokenAuth, captcha } = {}) {
  if (typeof tokenAuth !== "string" || !/^[!-~]{1,4096}$/.test(tokenAuth) ||
      typeof captcha !== "string" || !/^[!-~]{1,16384}$/.test(captcha)) {
    throw new AuthError("Complete the security check and try again.", 400);
  }
}

export async function dispatchWidget(identifier, client, transport) {
  const { result, status } = await widgetCall("sendOtp", {
    identifier: identifier.startsWith("+91") && !identifier.includes("@") ? identifier.slice(1) : identifier,
    token: client.captcha,
  }, client.tokenAuth, transport);
  if (result.invisibleVerified) return unavailable("sendOtp", status, "unexpected_invisible");
  const ids = [result, result.data].flatMap(data => [data?.request_id, data?.requestId, data?.reqId])
    .filter(value => value != null);
  if (new Set(ids).size > 1) return unavailable("sendOtp", status, "conflicting_ids");
  const id = ids[0] ?? result.message;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{8,160}$/.test(id)) {
    return unavailable("sendOtp", status, "invalid_request_id");
  }
  return id;
}

export async function redeemWidget(reqId, otp, tokenAuth, identifier, authKey, transport) {
  const result = (await widgetCall("verifyOtp", { reqId, otp }, tokenAuth, transport))?.result;
  const token = result?.["access-token"] || result?.message;
  await verifyWidgetIdentity(token, identifier, authKey, transport);
  return token;
}
