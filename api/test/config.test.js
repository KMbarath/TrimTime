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
  OTP_PROVIDER: "msg91",
  MSG91_AUTH_KEY: "mock",
  MSG91_TEMPLATE_ID: "test-template",
  AUTH_PROXY_SECRET: "x".repeat(43),
};

test("runtime configuration requires explicit environment and production security settings", () => {
  assert.throws(() => validateRuntimeConfig({}), /NODE_ENV must be explicitly configured/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, MSG91_AUTH_KEY: "" }), /MSG91_AUTH_KEY/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, AUTH_PROXY_SECRET: "" }), /AUTH_PROXY_SECRET/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, OTP_DAILY_LIMIT: "0" }), /OTP_DAILY_LIMIT/);
  assert.throws(() => validateRuntimeConfig({ ...productionEnv, OTP_PROVIDER: "relay", OTP_DELIVERY_URL: "https://relay.example" }), /OTP_PROVIDER/);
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

test("demo salon visibility requires a local test-only PostgreSQL database", () => {
  const localTest = {
    NODE_ENV: "test",
    TRIMTIME_STORAGE: "postgres",
    DATABASE_URL: "postgres://127.0.0.1/trimtime_demo_test",
    TRIMTIME_INCLUDE_DEMO_SALONS: "true",
  };
  assert.equal(validateRuntimeConfig(localTest).includeDemoSalons, true);
  assert.equal(validateRuntimeConfig({
    NODE_ENV: "test", TRIMTIME_STORAGE: "json"
  }).includeDemoSalons, false);
  for (const override of [
    { NODE_ENV: "production" },
    { DATABASE_URL: "postgres://db.example/trimtime_demo_test" },
    { DATABASE_URL: "postgres://127.0.0.1/trimtime" },
    { TRIMTIME_STORAGE: "json" },
    { TRIMTIME_INCLUDE_DEMO_SALONS: "yes" },
  ]) {
    assert.throws(() => validateRuntimeConfig({ ...localTest, ...override }));
  }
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

test("existing email relay requires an explicit staging environment and one authorized test account", () => {
  const staging = {
    ...productionEnv, NODE_ENV: "staging", OTP_PROVIDER: "staging-email",
    OTP_DELIVERY_URL: "https://trimtime-otp-relay.uzhavan-udhavi.workers.dev/",
    OTP_DELIVERY_TOKEN: "fixture", STAGING_OTP_TEST_PHONE: "+916000000001",
  };
  assert.equal(validateRuntimeConfig(staging).devAuth, false);
  assert.throws(() => validateRuntimeConfig({ ...staging, NODE_ENV: "production" }), /OTP_PROVIDER/);
  assert.throws(() => validateRuntimeConfig({ ...staging, STAGING_OTP_TEST_PHONE: "" }), /STAGING_OTP_TEST_PHONE/);
  assert.throws(() => validateRuntimeConfig({ ...staging, OTP_DELIVERY_URL: "https://other.invalid" }), /authorized staging/);
});

test("Widget verification needs a private key but no Flow template or email credentials", () => {
  const widget = { ...productionEnv, OTP_PROVIDER: "msg91-widget", MSG91_TEMPLATE_ID: undefined };
  assert.doesNotThrow(() => validateRuntimeConfig(widget));
  assert.throws(() => validateRuntimeConfig({ ...widget, MSG91_AUTH_KEY: "" }), /MSG91_AUTH_KEY/);
});

test("real OTP mode preserves the configured MSG91 and restricted staging providers", () => {
  assert.doesNotThrow(() => validateRuntimeConfig({ ...productionEnv, TRIMTIME_REAL_OTP: "true" }));
  assert.doesNotThrow(() => validateRuntimeConfig({
    ...productionEnv, OTP_PROVIDER: "msg91-widget", TRIMTIME_REAL_OTP: "true",
  }));
  const staging = {
    ...productionEnv,
    NODE_ENV: "staging",
    OTP_PROVIDER: "staging-email",
    OTP_DELIVERY_URL: "https://trimtime-otp-relay.uzhavan-udhavi.workers.dev/",
    OTP_DELIVERY_TOKEN: "fixture",
    STAGING_OTP_TEST_PHONE: "+916000000001",
    TRIMTIME_REAL_OTP: "true",
  };
  assert.doesNotThrow(() => validateRuntimeConfig(staging));
  assert.throws(() => validateRuntimeConfig({
    ...staging, OTP_PROVIDER: "isolated-test",
  }));
});

test("Require upgrades to verify-full on direct and pooled Neon URLs and rejects conflicting settings", async () => {
  const { default: pg } = await import("pg");
  for (const suffix of ["", "-pooler"]) {
    const host = "ep-test" + suffix + ".example.invalid";
    const input = "postgresql://" + host + "/trimtime?sslmode=require&channel_binding=require";
    const config = databasePoolOptions(input, productionEnv);
    const parsed = new URL(config.connectionString);
    assert.equal(parsed.searchParams.get("sslmode"), "verify-full");
    assert.equal(parsed.searchParams.get("channel_binding"), "require");
    const params = new pg.Client(config).connectionParameters;
    assert.equal(params.host, host);
    assert.ok(params.ssl && params.ssl.rejectUnauthorized !== false);
    for (const extra of ["&sslmode=disable", "&ssl=false", "&host=other.invalid"]) {
      assert.throws(() => databasePoolOptions(input + extra, productionEnv), /verify-full/);
    }
  }
});
