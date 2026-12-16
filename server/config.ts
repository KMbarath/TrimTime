import "dotenv/config";
import { z } from "zod";

const configSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().url(),
  DATABASE_SSL: z.enum(["true", "false"]).default("false"),
  ACCESS_TOKEN_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  OTP_HASH_SECRET: z.string().min(32),
  OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(30).max(600).default(60),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(10).default(5),
  OTP_PROVIDER: z.enum(["console", "twilio"]).default("console"),
  DEV_OTP_CODE: z.string().regex(/^\d{5}$/).default("11111"),
  SALON_AUTO_VERIFY: z.enum(["true", "false"]).default("false"),
  UPLOADS_DIR: z.string().default("uploads"),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type AppConfig = z.infer<typeof configSchema> & { corsOrigins: string[] };

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; ");
    throw new Error(`Invalid backend configuration: ${details}`);
  }

  const config = parsed.data;
  if (config.NODE_ENV === "production" && config.OTP_PROVIDER === "console") {
    throw new Error("OTP_PROVIDER=console is permitted only outside production");
  }
  if (config.NODE_ENV !== "development" && config.SALON_AUTO_VERIFY === "true") {
    throw new Error("SALON_AUTO_VERIFY is permitted only in development");
  }
  if (config.OTP_PROVIDER === "twilio" && (!config.TWILIO_ACCOUNT_SID || !config.TWILIO_AUTH_TOKEN || !config.TWILIO_FROM_NUMBER)) {
    throw new Error("Twilio OTP delivery requires TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER");
  }

  return {
    ...config,
    corsOrigins: config.CORS_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean),
  };
}

export function loadMigrationDatabaseUrl(source: NodeJS.ProcessEnv = process.env): string {
  const parsed = z.string().url().safeParse(source.MIGRATIONS_DATABASE_URL);
  if (!parsed.success) {
    throw new Error("Invalid migration configuration: MIGRATIONS_DATABASE_URL must be a valid URL");
  }
  return parsed.data;
}
