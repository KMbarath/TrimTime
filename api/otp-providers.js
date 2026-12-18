import { AuthError } from "./errors.js";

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
  constructor({ url, token, fetchImplementation = fetch }) {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "https:") throw new Error("OTP_DELIVERY_URL must use HTTPS");
    if (!token) throw new Error("OTP_DELIVERY_TOKEN is required");
    this.url = url;
    this.token = token;
    this.fetchImplementation = fetchImplementation;
  }

  async deliver({ phone, code, expiresInSeconds, idempotencyKey }) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let response;
      try {
        response = await this.fetchImplementation(this.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.token}`,
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify({ phone, code, expiresInSeconds }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        if (attempt === 0) {
          await wait(RETRY_DELAY_MS);
          continue;
        }
        throw new AuthError("OTP delivery is temporarily unavailable", 503);
      }

      if (response.ok) return {};
      if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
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

export function createOtpProvider({ developmentEnvironment, devAuth, url, token, fetchImplementation }) {
  if (developmentEnvironment && devAuth) return new DevelopmentOtpProvider();
  if (!url && !token) {
    return { deliver: async () => { throw new AuthError("OTP delivery is not configured", 503); } };
  }
  return new HttpOtpDeliveryProvider({ url, token, fetchImplementation });
}
