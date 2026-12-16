import type { RequestHandler } from "express";
import type { AppConfig } from "../config.js";
import { HttpError } from "./errors.js";
import type { AccountRole } from "./auth-context.js";
import { verifyAccessToken } from "../modules/auth/tokens.js";

export function authenticate(config: AppConfig): RequestHandler {
  return async (request, _response, next) => {
    const header = request.header("authorization");
    const match = header?.match(/^Bearer ([^\s]+)$/);
    const token = match?.[1];
    if (!token) {
      next(new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue"));
      return;
    }

    try {
      request.auth = await verifyAccessToken(token, config);
      next();
    } catch {
      next(new HttpError(401, "ACCESS_TOKEN_INVALID", "Your session is invalid or expired; sign in again"));
    }
  };
}

export function requireRoles(...roles: AccountRole[]): RequestHandler {
  return (request, _response, next) => {
    if (!request.auth) {
      next(new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue"));
      return;
    }
    if (!roles.includes(request.auth.role)) {
      next(new HttpError(403, "FORBIDDEN", "You do not have permission to perform this action"));
      return;
    }
    next();
  };
}
