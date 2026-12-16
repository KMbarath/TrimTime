import { createHash, createHmac, randomInt, randomBytes, timingSafeEqual } from "node:crypto";

export function generateOtp() {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function hashOtp(challengeId: string, code: string, secret: string) {
  return createHmac("sha256", secret).update(`${challengeId}:${code}`).digest("hex");
}

export function verifyOtpHash(challengeId: string, code: string, secret: string, storedHash: string) {
  const candidate = Buffer.from(hashOtp(challengeId, code, secret), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export function generateRefreshToken() {
  return randomBytes(48).toString("base64url");
}

export function hashRefreshToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
