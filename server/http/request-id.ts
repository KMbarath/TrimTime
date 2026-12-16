import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";

export const requestId: RequestHandler = (request, response, next) => {
  const suppliedId = request.header("x-request-id");
  const id = suppliedId && /^[a-zA-Z0-9._-]{1,100}$/.test(suppliedId) ? suppliedId : randomUUID();
  response.locals.requestId = id;
  response.setHeader("x-request-id", id);
  next();
};
