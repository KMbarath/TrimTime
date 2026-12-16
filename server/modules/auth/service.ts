import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { AppConfig } from "../../config.js";
import { HttpError } from "../../http/errors.js";
import type { AccountRole } from "../../http/auth-context.js";
import { withSystemTransaction } from "../../db/transactions.js";
import { generateOtp, generateRefreshToken, hashOtp, hashRefreshToken, verifyOtpHash } from "./crypto.js";
import type { OtpDelivery } from "./delivery.js";
import { createAccessToken } from "./tokens.js";

type OtpIntent = "register" | "login";

interface RequestOtpInput {
  phone: string;
  role: AccountRole;
  intent: OtpIntent;
}

interface VerifyOtpInput extends RequestOtpInput {
  challengeId: string;
  code: string;
  fullName?: string | undefined;
}

interface SessionResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: string; phone: string; displayName: string; role: AccountRole };
}

interface ChallengeRow {
  id: string;
  phone_e164: string;
  requested_role: AccountRole;
  intent: OtpIntent;
  code_hash: string;
  attempts: number;
  expires_at: Date;
  consumed_at: Date | null;
  delivery_status: "pending" | "sent" | "failed";
}

interface UserRow {
  id: string;
  phone_e164: string;
  display_name: string;
  primary_role: AccountRole;
  status: string;
}

export class AuthService {
  constructor(
    private readonly pool: Pool,
    private readonly config: AppConfig,
    private readonly delivery: OtpDelivery,
  ) {}

  async requestOtp(input: RequestOtpInput) {
    if (input.intent === "register" && input.role !== "customer" && input.role !== "owner") {
      throw new HttpError(400, "REGISTRATION_ROLE_NOT_ALLOWED", "This account type requires an invitation");
    }

    const challengeId = randomUUID();
    const code = this.config.NODE_ENV === "development"
      ? this.config.DEV_OTP_CODE
      : generateOtp();
    const expiresAt = new Date(Date.now() + this.config.OTP_TTL_SECONDS * 1000);

    await withSystemTransaction(this.pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [input.phone]);
      const recentResult = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count
         FROM otp_challenges
         WHERE phone_e164 = $1 AND created_at > now() - interval '1 hour'`,
        [input.phone],
      );
      if ((recentResult.rows[0]?.count ?? 0) >= 10) {
        throw new HttpError(429, "OTP_RATE_LIMITED", "Too many verification requests. Try again later.");
      }

      const cooldownResult = await client.query<{ created_at: Date }>(
        `SELECT created_at
         FROM otp_challenges
         WHERE phone_e164 = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [input.phone],
      );
      const latestCreatedAt = cooldownResult.rows[0]?.created_at;
      if (latestCreatedAt && Date.now() - latestCreatedAt.getTime() < this.config.OTP_RESEND_COOLDOWN_SECONDS * 1000) {
        throw new HttpError(429, "OTP_COOLDOWN_ACTIVE", "Please wait before requesting another code.");
      }

      await client.query(
        `UPDATE otp_challenges
         SET consumed_at = COALESCE(consumed_at, now())
         WHERE phone_e164 = $1 AND consumed_at IS NULL`,
        [input.phone],
      );
      await client.query(
        `INSERT INTO otp_challenges
          (id, phone_e164, requested_role, intent, code_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [challengeId, input.phone, input.role, input.intent, hashOtp(challengeId, code, this.config.OTP_HASH_SECRET), expiresAt],
      );
    });

    try {
      await this.delivery.send(input.phone, code, this.config.OTP_TTL_SECONDS);
    } catch (error) {
      await withSystemTransaction(this.pool, async (client) => {
        await client.query(
          "UPDATE otp_challenges SET delivery_status = 'failed', consumed_at = now() WHERE id = $1",
          [challengeId],
        );
      });
      throw new HttpError(503, "OTP_DELIVERY_UNAVAILABLE", "Verification delivery is temporarily unavailable");
    }

    await withSystemTransaction(this.pool, async (client) => {
      await client.query("UPDATE otp_challenges SET delivery_status = 'sent' WHERE id = $1", [challengeId]);
    });

    return { challengeId, expiresAt: expiresAt.toISOString(), resendAfterSeconds: this.config.OTP_RESEND_COOLDOWN_SECONDS };
  }

  async verifyOtp(input: VerifyOtpInput): Promise<SessionResult> {
    const outcome = await withSystemTransaction(this.pool, async (client) => {
      const challengeResult = await client.query<ChallengeRow>(
        "SELECT * FROM otp_challenges WHERE id = $1 AND phone_e164 = $2 FOR UPDATE",
        [input.challengeId, input.phone],
      );
      const challenge = challengeResult.rows[0];
      if (!challenge || challenge.consumed_at || challenge.delivery_status !== "sent") {
        return { error: new HttpError(400, "OTP_CHALLENGE_INVALID", "This verification request is no longer valid") } as const;
      }
      if (challenge.expires_at.getTime() <= Date.now()) {
        await client.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1", [challenge.id]);
        return { error: new HttpError(400, "OTP_EXPIRED", "This verification code has expired") } as const;
      }
      if (challenge.attempts >= this.config.OTP_MAX_ATTEMPTS) {
        await client.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1", [challenge.id]);
        return { error: new HttpError(429, "OTP_ATTEMPTS_EXCEEDED", "Too many incorrect codes. Request a new code.") } as const;
      }
      if (challenge.intent !== input.intent || challenge.requested_role !== input.role) {
        return { error: new HttpError(400, "OTP_CHALLENGE_INVALID", "This verification request is no longer valid") } as const;
      }
      if (!verifyOtpHash(challenge.id, input.code, this.config.OTP_HASH_SECRET, challenge.code_hash)) {
        const attempts = challenge.attempts + 1;
        await client.query(
          "UPDATE otp_challenges SET attempts = $2, consumed_at = CASE WHEN $2 >= $3 THEN now() ELSE consumed_at END WHERE id = $1",
          [challenge.id, attempts, this.config.OTP_MAX_ATTEMPTS],
        );
        return {
          error: attempts >= this.config.OTP_MAX_ATTEMPTS
            ? new HttpError(429, "OTP_ATTEMPTS_EXCEEDED", "Too many incorrect codes. Request a new code.")
            : new HttpError(400, "OTP_INVALID", "The verification code is incorrect"),
        } as const;
      }

      await client.query("UPDATE otp_challenges SET consumed_at = now() WHERE id = $1", [challenge.id]);

      const userResult = await client.query<UserRow>(
        "SELECT id, phone_e164, display_name, primary_role, status FROM users WHERE phone_e164 = $1 AND deleted_at IS NULL FOR UPDATE",
        [input.phone],
      );
      let user = userResult.rows[0];
      if (challenge.intent === "register") {
        if (user) return { error: new HttpError(409, "ACCOUNT_ALREADY_EXISTS", "An account already exists for this phone number") } as const;
        const fullName = input.fullName?.trim();
        if (!fullName) return { error: new HttpError(400, "FULL_NAME_REQUIRED", "Full name is required to create an account") } as const;

        const createResult = await client.query<UserRow>(
          `INSERT INTO users (phone_e164, display_name, primary_role, phone_verified_at)
           VALUES ($1, $2, $3, now())
           RETURNING id, phone_e164, display_name, primary_role, status`,
          [input.phone, fullName, input.role],
        );
        user = createResult.rows[0];
        if (input.role === "customer") {
          await client.query("INSERT INTO customer_profiles (user_id) VALUES ($1)", [user!.id]);
        } else if (input.role === "owner") {
          await client.query("INSERT INTO owner_profiles (user_id) VALUES ($1)", [user!.id]);
        }
      } else if (!user || user.primary_role !== input.role) {
        return { error: new HttpError(401, "AUTHENTICATION_FAILED", "The phone number or account type is incorrect") } as const;
      }

      if (user!.status !== "active") {
        return { error: new HttpError(403, "ACCOUNT_UNAVAILABLE", "This account is not available") } as const;
      }

      const refreshToken = generateRefreshToken();
      const refreshSessionId = randomUUID();
      const familyId = randomUUID();
      const expiresAt = new Date(Date.now() + this.config.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
      await client.query(
        `INSERT INTO refresh_sessions (id, user_id, token_hash, family_id, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [refreshSessionId, user!.id, hashRefreshToken(refreshToken), familyId, expiresAt],
      );
      return {
        identity: { id: user!.id, role: user!.primary_role },
        user: { id: user!.id, phone: user!.phone_e164, displayName: user!.display_name, role: user!.primary_role },
        refreshToken,
      } as const;
    });

    if ("error" in outcome) throw outcome.error;
    return {
      accessToken: await createAccessToken(outcome.identity, this.config),
      refreshToken: outcome.refreshToken,
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      user: outcome.user,
    };
  }

  async refresh(refreshToken: string) {
    const tokenHash = hashRefreshToken(refreshToken);
    const outcome = await withSystemTransaction(this.pool, async (client) => {
      const sessionResult = await client.query<{
        id: string;
        user_id: string;
        family_id: string;
        expires_at: Date;
        revoked_at: Date | null;
        rotated_to: string | null;
      }>("SELECT * FROM refresh_sessions WHERE token_hash = $1 FOR UPDATE", [tokenHash]);
      const session = sessionResult.rows[0];
      if (!session) return { error: new HttpError(401, "REFRESH_TOKEN_INVALID", "The refresh session is invalid") } as const;
      if (session.revoked_at) {
        if (session.rotated_to) {
          await client.query(
            "UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE family_id = $1",
            [session.family_id],
          );
        }
        return { error: new HttpError(401, "REFRESH_TOKEN_REUSED", "The refresh session is no longer valid; sign in again") } as const;
      }
      if (session.expires_at.getTime() <= Date.now()) {
        await client.query("UPDATE refresh_sessions SET revoked_at = now() WHERE id = $1", [session.id]);
        return { error: new HttpError(401, "REFRESH_TOKEN_EXPIRED", "The refresh session has expired; sign in again") } as const;
      }

      const userResult = await client.query<UserRow>(
        "SELECT id, phone_e164, display_name, primary_role, status FROM users WHERE id = $1 AND deleted_at IS NULL",
        [session.user_id],
      );
      const user = userResult.rows[0];
      if (!user || user.status !== "active") {
        await client.query("UPDATE refresh_sessions SET revoked_at = now() WHERE family_id = $1", [session.family_id]);
        return { error: new HttpError(401, "ACCOUNT_UNAVAILABLE", "This account is not available") } as const;
      }

      const newRefreshToken = generateRefreshToken();
      const newSessionId = randomUUID();
      const expiresAt = new Date(Date.now() + this.config.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
      await client.query(
        `INSERT INTO refresh_sessions (id, user_id, token_hash, family_id, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [newSessionId, user.id, hashRefreshToken(newRefreshToken), session.family_id, expiresAt],
      );
      await client.query("UPDATE refresh_sessions SET revoked_at = now(), rotated_to = $2 WHERE id = $1", [session.id, newSessionId]);

      return {
        identity: { id: user.id, role: user.primary_role },
        user: { id: user.id, phone: user.phone_e164, displayName: user.display_name, role: user.primary_role },
        refreshToken: newRefreshToken,
      } as const;
    });

    if ("error" in outcome) throw outcome.error;
    return {
      accessToken: await createAccessToken(outcome.identity, this.config),
      refreshToken: outcome.refreshToken,
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      user: outcome.user,
    };
  }

  async logout(userId: string, refreshToken?: string, allDevices = false) {
    await withSystemTransaction(this.pool, async (client) => {
      if (allDevices) {
        await client.query("UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE user_id = $1", [userId]);
      } else if (refreshToken) {
        await client.query(
          "UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE user_id = $1 AND token_hash = $2",
          [userId, hashRefreshToken(refreshToken)],
        );
      }
    });
  }
}
