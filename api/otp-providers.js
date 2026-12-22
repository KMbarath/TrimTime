import { AuthError } from "./errors.js";

export const STAGING_RELAY_ORIGIN = "https://trimtime-otp-relay.uzhavan-udhavi.workers.dev";
const RETRY_DELAY_MS = 250;
const REQUEST_TIMEOUT_MS = 5000;

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class DevelopmentOtpProvider {
  async deliver({ code }) {
    return { developmentCode: code };
  }
}

export class HttpOtpDeliveryProvider {
  constructor({ url, token, fetchImplementation = fetch, stagingTestPhone, environment }) {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "https:") throw new Error("OTP_DELIVERY_URL must use HTTPS");
    if (stagingTestPhone !== undefined || parsedUrl.origin === STAGING_RELAY_ORIGIN) {
      if (environment !== "staging" || parsedUrl.origin !== STAGING_RELAY_ORIGIN ||
          parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash ||
          !/^\+91[6-9]\d{9}$/.test(stagingTestPhone || "")) {
        throw new Error("A restricted staging relay and STAGING_OTP_TEST_PHONE are required");
      }
    }
    if (!token?.trim()) throw new Error("OTP_DELIVERY_TOKEN is required");
    this.url = url;
    this.stagingTestPhone = stagingTestPhone;
    this.token = token;
    this.fetchImplementation = fetchImplementation;
  }

  async deliver({ phone, code, expiresInSeconds, idempotencyKey }) {
    if (this.stagingTestPhone && phone !== this.stagingTestPhone) {
      throw new AuthError("SMS is not enabled for this staging environment.", 503);
    }
    const retry = !this.stagingTestPhone;
    for (let attempt = 0; attempt < 2; attempt++) {
      let response;
      try {
        response = await this.fetchImplementation(this.url, {
          method: "POST",
          redirect: "error",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.token}`,
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify({ phone, code, expiresInSeconds }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        if (retry && attempt === 0) {
          await wait(RETRY_DELAY_MS);
          continue;
        }
        throw new AuthError("OTP delivery is temporarily unavailable", 503);
      }

      if (response.ok) {
        if (!this.stagingTestPhone) return {};
        const result = await response.json().catch(() => null);
        if (result?.message === "Email accepted") return {};
        throw new AuthError("Staging delivery was not confirmed.", 503);
      }
      if (retry && attempt === 0 && (response.status === 429 || response.status >= 500)) {
        const retryAfterHeader = response.headers.get("retry-after");
        const retryAfter = retryAfterHeader === null ? Number.NaN : Number(retryAfterHeader);
        if (response.status !== 429 || (Number.isFinite(retryAfter) && retryAfter >= 0 && retryAfter <= 1)) {
          await wait(response.status === 429 && retryAfter > 0 ? retryAfter * 1000 : RETRY_DELAY_MS);
          continue;
        }
      }
      throw new AuthError("OTP delivery is temporarily unavailable", 503);
    }
    throw new AuthError("OTP delivery is temporarily unavailable", 503);
  }
}

// MSG91 Flow accepts our server-generated code in the approved SMS template.
// A timeout is ambiguous. Never replay the outbound POST automatically.
export class Msg91SmsProvider {
  constructor({ authKey, templateId, fetchImplementation = fetch }) {
    if (!authKey?.trim() || !templateId?.trim()) throw new Error("MSG91_AUTH_KEY and MSG91_TEMPLATE_ID are required");
    this.authKey = authKey;
    this.templateId = templateId;
    this.fetchImplementation = fetchImplementation;
  }

  async deliver({ phone, code }) {
    if (!/^\+91[6-9]\d{9}$/.test(phone)) throw new AuthError("Enter a valid Indian mobile number.", 400);
    try {
      const response = await this.fetchImplementation("https://control.msg91.com/api/v5/flow", {
        method: "POST",
        redirect: "error",
        headers: { accept: "application/json", "content-type": "application/json", authkey: this.authKey },
        body: JSON.stringify({
          template_id: this.templateId,
          recipients: [{ mobiles: phone.slice(1), VAR1: code }],
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const result = response.ok && await response.json();
      if (result?.type === "success" && typeof result.message === "string" && result.message.trim()) return {};
    } catch {
      // Neither provider bodies nor transport errors are safe for logs or clients.
    }
    throw new AuthError("SMS could not be confirmed. Please wait 30 seconds before trying again.", 503);
  }
}

export function createOtpProvider(options) {
  const { developmentEnvironment, devAuth, provider } = options;
  if (developmentEnvironment && devAuth) return new DevelopmentOtpProvider();
  if (provider === "msg91") return new Msg91SmsProvider(options);
  if (options.environment === "staging" && provider === "staging-email" && options.stagingTestPhone) {
    return new HttpOtpDeliveryProvider(options);
  }
  if (!developmentEnvironment) throw new Error("OTP_PROVIDER=msg91 is required for SMS delivery");
  // Relay credentials alone never authorize delivery to a fixed test mailbox.
  return { deliver: async () => { throw new AuthError("OTP delivery is not configured", 503); } };
}
