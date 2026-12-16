import type { Response } from "express";

export function sendSuccess<T>(response: Response, status: number, message: string, data: T) {
  response.status(status).json({ success: true, message, data, meta: { requestId: response.locals.requestId } });
}
