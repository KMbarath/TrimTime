import { describe, expect, it } from "vitest";
import { generateOtp, generateRefreshToken, hashOtp, hashRefreshToken, verifyOtpHash } from "./crypto.js";

describe("authentication token helpers", () => {
  it("creates six-digit OTP codes and verifies their challenge-bound hashes", () => {
    const challengeId = "2df6072a-610e-40f2-9dc0-b3ad151965aa";
    const code = generateOtp();
    const hash = hashOtp(challengeId, code, "test-secret-with-more-than-thirty-two-characters");

    expect(code).toMatch(/^\d{6}$/);
    expect(verifyOtpHash(challengeId, code, "test-secret-with-more-than-thirty-two-characters", hash)).toBe(true);
    expect(verifyOtpHash(challengeId, "000000", "test-secret-with-more-than-thirty-two-characters", hash)).toBe(false);
    expect(verifyOtpHash("another-challenge", code, "test-secret-with-more-than-thirty-two-characters", hash)).toBe(false);
  });

  it("stores only a one-way digest of an opaque refresh token", () => {
    const token = generateRefreshToken();
    const digest = hashRefreshToken(token);

    expect(token).toHaveLength(64);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).not.toBe(token);
    expect(hashRefreshToken(token)).toBe(digest);
  });
});
