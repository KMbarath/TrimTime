import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db/pool.js";
import { createOtpDelivery } from "./modules/auth/delivery.js";
import { AuthService } from "./modules/auth/service.js";
import { createAccessToken } from "./modules/auth/tokens.js";

const config = loadConfig({
  NODE_ENV: "test",
  API_PORT: "3001",
  DATABASE_URL: "postgresql://trimtime:test-only@127.0.0.1:5433/trimtime_test",
  DATABASE_SSL: "false",
  ACCESS_TOKEN_SECRET: "test-access-token-secret-at-least-thirty-two",
  ACCESS_TOKEN_TTL_SECONDS: "900",
  REFRESH_TOKEN_TTL_DAYS: "30",
  OTP_HASH_SECRET: "test-otp-secret-at-least-thirty-two-characters",
  OTP_TTL_SECONDS: "300",
  OTP_RESEND_COOLDOWN_SECONDS: "60",
  OTP_MAX_ATTEMPTS: "5",
  OTP_PROVIDER: "console",
  CORS_ORIGINS: "http://localhost:5173",
  LOG_LEVEL: "silent",
});
const pool = createPool(config);
const authService = new AuthService(pool, config, createOtpDelivery(config));
const app = createApp({ config, pool, authService });

afterAll(async () => {
  await pool.end();
});

describe("API foundation", () => {
  it("returns a liveness response without requiring the database", async () => {
    const response = await request(app).get("/health/live");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      data: { status: "live" },
    });
    expect(response.headers["x-request-id"]).toBeTruthy();
  });

  it("rejects protected profile requests without a valid access token", async () => {
    const response = await request(app).get("/api/v1/me");
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("AUTHENTICATION_REQUIRED");
  });

  it("uses a consistent not-found response for unknown public endpoints", async () => {
    const response = await request(app).get("/not-a-route");
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
  });

  it("rejects incomplete geographic searches before accessing the database", async () => {
    const response = await request(app).get("/api/v1/salons?latitude=12.9");
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_QUERY");
  });

  it("rejects profile fields outside the public profile contract", async () => {
    const token = await createAccessToken({ id: "00000000-0000-4000-8000-000000000001", role: "customer" }, config);
    const response = await request(app)
      .patch("/api/v1/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ primaryRole: "admin" });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_PROFILE");
  });
});
