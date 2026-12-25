import { STAGING_RELAY_ORIGIN } from "./otp-providers.js";
import crypto from "node:crypto";

const DEVELOPMENT_ENVIRONMENTS = new Set(["development", "test"]);

function assertHttpsUrl(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid HTTPS URL`);
  }
  if (url.protocol !== "https:") throw new Error(`${name} must use HTTPS`);
  return url;
}

export function validateRuntimeConfig(env = process.env) {
  if (!env.NODE_ENV) throw new Error("NODE_ENV must be explicitly configured");
  const developmentEnvironment = DEVELOPMENT_ENVIRONMENTS.has(env.NODE_ENV);
  const postgresMode = env.TRIMTIME_STORAGE === "postgres";
  const devAuth = env.TRIMTIME_DEV_AUTH === "true";
  const demoFlag = env.TRIMTIME_INCLUDE_DEMO_SALONS ?? "false";
  if (!["true", "false"].includes(demoFlag)) {
    throw new Error("TRIMTIME_INCLUDE_DEMO_SALONS must be true or false");
  }
  const includeDemoSalons = demoFlag === "true";
  if (includeDemoSalons) {
    let url;
    try { url = new URL(env.DATABASE_URL); }
    catch { throw new Error("Demo salons require an isolated local test database"); }
    const databaseName = url.pathname.split("/").filter(Boolean).at(-1) || "";
    if (!developmentEnvironment || !postgresMode || env.RENDER || env.RENDER_SERVICE_ID
      || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)
      || !/(?:^|[_-])test(?:$|[_-])/i.test(databaseName)) {
      throw new Error("Demo salons are restricted to isolated local test databases");
    }
  }

  if (env.TRIMTIME_STORAGE && !["json", "postgres"].includes(env.TRIMTIME_STORAGE)) {
    throw new Error("TRIMTIME_STORAGE must be json or postgres");
  }
  if (!developmentEnvironment && !postgresMode) {
    throw new Error("JSON storage is development-only; PostgreSQL is required outside development and tests");
  }
  if (devAuth && !developmentEnvironment) {
    throw new Error("Development authentication is only available in development and tests");
  }
  if (postgresMode && !env.DATABASE_URL) throw new Error("DATABASE_URL is required in PostgreSQL storage mode");

  const authSecret = env.AUTH_TOKEN_SECRET || (developmentEnvironment ? crypto.randomBytes(32).toString("hex") : "");
  const allowedOrigins = (env.CORS_ORIGINS || (developmentEnvironment ? "http://localhost:5173,http://127.0.0.1:5173" : ""))
    .split(",").map((origin) => origin.trim()).filter(Boolean);

  if (!developmentEnvironment) {
    if (Buffer.byteLength(authSecret) < 32) {
      throw new Error("AUTH_TOKEN_SECRET must contain at least 32 bytes outside development and tests");
    }
    if (!allowedOrigins.length) throw new Error("CORS_ORIGINS must be configured outside development and tests");
    for (const origin of allowedOrigins) {
      const parsed = assertHttpsUrl(origin, "Every CORS_ORIGINS entry");
      if (parsed.origin !== origin || parsed.pathname !== "/" || parsed.search || parsed.hash) {
        throw new Error("CORS_ORIGINS entries must be exact HTTPS origins without paths or query strings");
      }
    }
    if (env.NODE_ENV === "staging" && env.OTP_PROVIDER === "staging-email") {
      const relay = assertHttpsUrl(env.OTP_DELIVERY_URL, "OTP_DELIVERY_URL");
      if (relay.origin !== STAGING_RELAY_ORIGIN ||
          relay.username || relay.password || relay.search || relay.hash || !env.OTP_DELIVERY_TOKEN?.trim()) {
        throw new Error("Configure the authorized staging OTP relay and OTP_DELIVERY_TOKEN");
      }
      if (!/^\+91[6-9]\d{9}$/.test(env.STAGING_OTP_TEST_PHONE || "")) {
        throw new Error("STAGING_OTP_TEST_PHONE must identify an isolated Indian test account");
      }
    } else if (env.OTP_PROVIDER === "msg91-widget") {
      if (!env.MSG91_AUTH_KEY?.trim()) throw new Error("MSG91_AUTH_KEY is required for Widget verification");
    } else {
      if (env.OTP_PROVIDER !== "msg91") throw new Error("OTP_PROVIDER=msg91 is required for SMS delivery");
      if (!env.MSG91_AUTH_KEY?.trim() || !env.MSG91_TEMPLATE_ID?.trim()) {
        throw new Error("MSG91_AUTH_KEY and MSG91_TEMPLATE_ID are required");
      }
    }
    if (!/^[A-Za-z0-9_-]{32,}$/.test(env.AUTH_PROXY_SECRET || "") || env.AUTH_PROXY_SECRET === authSecret) {
      throw new Error("AUTH_PROXY_SECRET must be an independent random base64url secret");
    }
  }
  const flag = env.TRIMTIME_REAL_OTP ?? "true";
  if (!["true", "false"].includes(flag)) throw new Error("Invalid TRIMTIME_REAL_OTP");
  const isolated = flag === "false";
  if (isolated) {
    const url = new URL(env.DATABASE_URL);
    const databaseName = url.pathname.split("/").filter(Boolean).at(-1) || "";
    if (!developmentEnvironment || !postgresMode || devAuth || env.RENDER || env.RENDER_SERVICE_ID ||
        env.MSG91_AUTH_KEY || env.OTP_PROVIDER || env.AUTH_PROXY_SECRET || env.AUTH_TOKEN_SECRET ||
        url.hostname !== "127.0.0.1" || !/(?:^|[_-])test(?:$|[_-])/i.test(databaseName) || url.search || url.hash ||
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        !allowedOrigins.length || allowedOrigins.some(origin => !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) ||
        !/^\d{6}$/.test(env.TRIMTIME_TEST_OTP || "") || !env.TRIMTIME_TEST_SECRET || env.TRIMTIME_TEST_SECRET.length < 32) {
      throw new Error("Test OTP requires isolated loopback PostgreSQL, local origins and dedicated test credentials");
    }
  } else if (env.TRIMTIME_TEST_OTP || env.TRIMTIME_TEST_SECRET || env.OTP_PROVIDER === "isolated-test" ||
      (env.TRIMTIME_REAL_OTP === "true" && devAuth)) {
    throw new Error("Conflicting OTP settings");
  }
  const dailyLimit = Number(env.OTP_DAILY_LIMIT ?? 500);
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1) throw new Error("OTP_DAILY_LIMIT must be a positive integer");

  return {
    developmentEnvironment,
    postgresMode,
    devAuth,
    isolated,
    includeDemoSalons,
    authSecret: isolated ? crypto.createHmac("sha256", env.TRIMTIME_TEST_SECRET).update("trimtime-test-only").digest("hex") : authSecret,
    allowedOrigins,
    dailyLimit,
    databaseUrl: env.DATABASE_URL,
  };
}

export function databasePoolOptions(databaseUrl, env = process.env) {
  if (!env.NODE_ENV) throw new Error("NODE_ENV must be explicitly configured");
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("DATABASE_URL must use the postgres or postgresql scheme");
  }
  if (DEVELOPMENT_ENVIRONMENTS.has(env.NODE_ENV)) return { connectionString: databaseUrl };
  const modes = url.searchParams.getAll("sslmode");
  if (modes.length !== 1 || !["require", "verify-full"].includes(modes[0]) ||
      ["ssl", "host", "hostaddr", "connectionString"].some(key => url.searchParams.has(key))) {
    throw new Error("Production PostgreSQL connections require sslmode=verify-full");
  }
  // Do not depend on pg's changing interpretation of "require".
  if (modes[0] === "require") url.searchParams.set("sslmode", "verify-full");
  return { connectionString: modes[0] === "require" ? url.href : databaseUrl };
}

export function assertDisposableTestDatabase(databaseUrl) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error("TRIMTIME_PG_TEST_URL must be a PostgreSQL connection URL");
  }
  const databaseName = url.pathname.split("/").filter(Boolean).at(-1) || "";
  if (!/test/i.test(databaseName)) {
    throw new Error("TRIMTIME_PG_TEST_URL must identify a disposable test database");
  }
  if (!["", "localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) {
    throw new Error("Destructive PostgreSQL tests are restricted to local databases");
  }
}

export function requireProductionMigrationAuthorization(env = process.env) {
  if (!DEVELOPMENT_ENVIRONMENTS.has(env.NODE_ENV) && env.TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS !== "true") {
    throw new Error("Production migrations require TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS=true");
  }
}

export function requireDataImportAuthorization(env = process.env) {
  if (env.TRIMTIME_ALLOW_DATA_IMPORT !== "true") {
    throw new Error("JSON import requires explicit TRIMTIME_ALLOW_DATA_IMPORT=true authorization");
  }
}
