import test from "node:test";
import assert from "node:assert/strict";
import {
  assertDisposableTestDatabase,
  databasePoolOptions,
  requireDataImportAuthorization,
  requireProductionMigrationAuthorization,
  validateRuntimeConfig,
} from "../config.js";

const productionEnv = {
  NODE_ENV: "production",
  TRIMTIME_STORAGE: "postgres",
  DATABASE_URL: "postgresql://trimtime:secret@db.example/trimtime?sslmode=verify-full",
  AUTH_TOKEN_SECRET: "a-production-key-with-more-than-thirty-two-bytes",
  CORS_ORIGINS: "https://app.trimtime.example",
  OTP_DELIVERY_URL: "https://otp-gateway.example/send",
  OTP_DELIVERY_TOKEN: "provider-token",
};

test("runtime configuration requires explicit environment and production security settings", () => {
  assert.throws(() => validateRuntimeConfig({}), /NODE_ENV must be explicitly configured/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, OTP_DELIVERY_TOKEN: "" }), /OTP_DELIVERY_URL and OTP_DELIVERY_TOKEN/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, OTP_DELIVERY_URL: "http://otp.example/send" }), /must use HTTPS/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, CORS_ORIGINS: "http://app.trimtime.example" }), /must use HTTPS/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, AUTH_TOKEN_SECRET: "short" }), /at least 32 bytes/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, TRIMTIME_STORAGE: "json" }), /PostgreSQL is required/);

  const config = validateRuntimeConfig(productionEnv);
  assert.equal(config.postgresMode, true);
  assert.equal(config.devAuth, false);
  assert.deepEqual(config.allowedOrigins, ["https://app.trimtime.example"]);
});

test("production database pools require certificate-verified TLS", () => {
  assert.throws(
    () => databasePoolOptions("postgresql://user:pass@db.example/trimtime", productionEnv),
    /sslmode=verify-full/,
  );
  assert.deepEqual(databasePoolOptions(productionEnv.DATABASE_URL, productionEnv), {
    connectionString: productionEnv.DATABASE_URL,
  });
  assert.throws(() => databasePoolOptions("mysql://db.example/trimtime", productionEnv), /postgres or postgresql scheme/);
});

test("destructive integration tests reject remote or non-test databases", () => {
  assert.doesNotThrow(() => assertDisposableTestDatabase("postgres:///trimtime_pg_test"));
  assert.throws(() => assertDisposableTestDatabase("postgres:///trimtime"), /disposable test database/);
  assert.throws(() => assertDisposableTestDatabase("postgres://db.example/trimtime_test"), /restricted to local/);
});

test("live migrations and JSON imports require explicit authorization", () => {
  assert.throws(() => requireProductionMigrationAuthorization(productionEnv), /TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS=true/);
  assert.doesNotThrow(() => requireProductionMigrationAuthorization({
    ...productionEnv,
    TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS: "true",
  }));
  assert.throws(() => requireDataImportAuthorization(productionEnv), /TRIMTIME_ALLOW_DATA_IMPORT=true/);
  assert.doesNotThrow(() => requireDataImportAuthorization({
    ...productionEnv,
    TRIMTIME_ALLOW_DATA_IMPORT: "true",
  }));
});
