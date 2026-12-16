import cors from "cors";
import express from "express";
import { resolve } from "node:path";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import type { AppConfig } from "./config.js";
import type { DatabasePool } from "./db/pool.js";
import { logger } from "./logger.js";
import { HttpError, errorHandler } from "./http/errors.js";
import { requestId } from "./http/request-id.js";
import { authenticate } from "./http/authenticate.js";
import { createAuthRouter } from "./modules/auth/router.js";
import type { AuthService } from "./modules/auth/service.js";
import { createUsersRouter } from "./modules/users/router.js";
import { createSalonsRouter } from "./modules/salons/router.js";
import { createAvailabilityRouter, createBookingRouter } from "./modules/bookings/router.js";
import { sendSuccess } from "./http/response.js";
import { createOwnerRouter } from "./modules/owner/router.js";

interface AppDependencies {
  config: AppConfig;
  pool: DatabasePool;
  authService: AuthService;
}

export function createApp({ config, pool, authService }: AppDependencies) {
  const app = express();
  app.disable("x-powered-by");
  app.use(requestId);
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins, credentials: true, methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"] }));
  app.use(express.json({ limit: "32kb", strict: true }));
  app.use("/uploads", express.static(resolve(config.UPLOADS_DIR), {
    fallthrough: false,
    immutable: true,
    maxAge: "1y",
    setHeaders: (response) => response.setHeader("Cross-Origin-Resource-Policy", "cross-origin"),
  }));
  app.use(pinoHttp({
    logger,
    customProps: (_request, response) => ({ requestId: response.locals.requestId }),
    customLogLevel: (_request, response, error) => error || response.statusCode >= 500 ? "error" : "info",
    redact: {
      paths: ["req.headers.authorization", "req.headers.cookie"],
      remove: true,
    },
  }));
  app.use(rateLimit({
    windowMs: 60_000,
    limit: 180,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_request, response) => {
      response.status(429).json({
        success: false,
        message: "Too many requests. Try again shortly.",
        error: { code: "RATE_LIMITED" },
        meta: { requestId: response.locals.requestId },
      });
    },
  }));

  app.get("/health/live", (_request, response) => {
    sendSuccess(response, 200, "API process is live", { status: "live" });
  });
  app.get("/health/ready", async (_request, response) => {
    try {
      await pool.query("SELECT 1");
      sendSuccess(response, 200, "API dependencies are ready", { status: "ready", database: "connected" });
    } catch (error) {
      logger.warn({ err: error, requestId: response.locals.requestId }, "Database readiness check failed");
      response.status(503).json({
        success: false,
        message: "A required service is unavailable",
        error: { code: "DEPENDENCY_UNAVAILABLE" },
        meta: { requestId: response.locals.requestId },
      });
    }
  });

  app.use("/api/v1/auth", createAuthRouter(authService, config));
  app.use("/api/v1/salons", createSalonsRouter(pool));
  app.use("/api/v1/owner", authenticate(config), createOwnerRouter(pool, config));
  app.use("/api/v1", createAvailabilityRouter(pool));
  app.use("/api/v1", authenticate(config), createBookingRouter(pool));
  app.use("/api/v1", authenticate(config), createUsersRouter(pool));
  app.use((_request, _response, next) => next(new HttpError(404, "NOT_FOUND", "The requested endpoint does not exist")));
  app.use(errorHandler);
  return app;
}
