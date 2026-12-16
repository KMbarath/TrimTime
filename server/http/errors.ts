import type { ErrorRequestHandler } from "express";
import { logger } from "../logger.js";

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const errorHandler: ErrorRequestHandler = (error: unknown, request, response, _next) => {
  if (error instanceof HttpError) {
    response.status(error.statusCode).json({
      success: false,
      message: error.message,
      error: { code: error.code },
      meta: { requestId: response.locals.requestId },
    });
    return;
  }

  logger.error({ err: error, requestId: response.locals.requestId, path: request.path }, "Unhandled API error");
  response.status(500).json({
    success: false,
    message: "An unexpected error occurred",
    error: { code: "INTERNAL_SERVER_ERROR" },
    meta: { requestId: response.locals.requestId },
  });
};
