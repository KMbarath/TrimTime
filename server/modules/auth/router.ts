import { Router } from "express";
import { z } from "zod";
import type { AppConfig } from "../../config.js";
import { authenticate } from "../../http/authenticate.js";
import { HttpError } from "../../http/errors.js";
import { sendSuccess } from "../../http/response.js";
import type { AuthService } from "./service.js";

const phoneSchema = z.string().regex(/^\+[1-9]\d{7,14}$/, "Phone number must use E.164 format");
const roleSchema = z.enum(["customer", "owner", "barber", "admin"]);

const requestOtpSchema = z.object({
  phone: phoneSchema,
  role: roleSchema,
  intent: z.enum(["register", "login"]),
}).strict();

const verifyOtpSchema = z.object({
  challengeId: z.string().uuid(),
  phone: phoneSchema,
  role: roleSchema,
  intent: z.enum(["register", "login"]),
  code: z.string().regex(/^\d{5,6}$/, "Verification code must contain five or six digits"),
  fullName: z.string().trim().min(1).max(120).optional(),
}).strict().superRefine((value, context) => {
  if (value.intent === "register" && !value.fullName) {
    context.addIssue({ code: "custom", path: ["fullName"], message: "Full name is required for registration" });
  }
});

const refreshSchema = z.object({ refreshToken: z.string().min(32).max(256) }).strict();
const logoutSchema = z.object({
  refreshToken: z.string().min(32).max(256).optional(),
  allDevices: z.boolean().default(false),
}).strict();

function parseBody<T>(schema: z.ZodType<T>, body: unknown) {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new HttpError(400, "VALIDATION_FAILED", result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  }
  return result.data;
}

export function createAuthRouter(service: AuthService, config: AppConfig) {
  const router = Router();

  router.post("/otp/request", async (request, response) => {
    const input = parseBody(requestOtpSchema, request.body);
    const challenge = await service.requestOtp(input);
    sendSuccess(response, 202, "If the phone is eligible, a verification code has been sent", challenge);
  });

  router.post("/otp/verify", async (request, response) => {
    const input = parseBody(verifyOtpSchema, request.body);
    const result = await service.verifyOtp(input);
    sendSuccess(response, 200, "Verification successful", result);
  });

  router.post("/refresh", async (request, response) => {
    const { refreshToken } = parseBody(refreshSchema, request.body);
    const result = await service.refresh(refreshToken);
    sendSuccess(response, 200, "Session refreshed", result);
  });

  router.post("/logout", authenticate(config), async (request, response) => {
    const { refreshToken, allDevices } = parseBody(logoutSchema, request.body);
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    await service.logout(request.auth.id, refreshToken, allDevices);
    sendSuccess(response, 200, "Signed out successfully", { revoked: true });
  });

  return router;
}
