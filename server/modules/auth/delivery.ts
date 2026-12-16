import type { AppConfig } from "../../config.js";
import { logger } from "../../logger.js";

export interface OtpDelivery {
  send(phone: string, code: string, expiresInSeconds: number): Promise<void>;
}

class DevelopmentConsoleDelivery implements OtpDelivery {
  async send(phone: string, code: string, expiresInSeconds: number) {
    logger.info({ phone, code, expiresInSeconds }, "Development OTP (console provider)");
  }
}

class TwilioDelivery implements OtpDelivery {
  constructor(private readonly config: AppConfig) {}

  async send(phone: string, code: string, expiresInSeconds: number) {
    const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER } = this.config;
    const body = new URLSearchParams({
      From: TWILIO_FROM_NUMBER!,
      To: phone,
      Body: `Your TrimTime verification code is ${code}. It expires in ${Math.ceil(expiresInSeconds / 60)} minutes.`,
    });
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
    if (!response.ok) {
      throw new Error(`SMS provider rejected the OTP request (HTTP ${response.status})`);
    }
  }
}

export function createOtpDelivery(config: AppConfig): OtpDelivery {
  return config.OTP_PROVIDER === "twilio" ? new TwilioDelivery(config) : new DevelopmentConsoleDelivery();
}
