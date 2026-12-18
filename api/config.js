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
    if (!env.OTP_DELIVERY_URL || !env.OTP_DELIVERY_TOKEN) {
      throw new Error("OTP_DELIVERY_URL and OTP_DELIVERY_TOKEN are required outside development and tests");
    }
    assertHttpsUrl(env.OTP_DELIVERY_URL, "OTP_DELIVERY_URL");
  }

  return {
    developmentEnvironment,
    postgresMode,
    devAuth,
    authSecret,
    allowedOrigins,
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
  if (!DEVELOPMENT_ENVIRONMENTS.has(env.NODE_ENV) && url.searchParams.get("sslmode") !== "verify-full") {
    throw new Error("Production PostgreSQL connections require sslmode=verify-full");
  }
  return { connectionString: databaseUrl };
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
