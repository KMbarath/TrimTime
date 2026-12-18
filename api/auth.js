import crypto from "node:crypto";
import { AuthError } from "./errors.js";
import { createOtpProvider } from "./otp-providers.js";

const ACCESS_SECONDS = 15 * 60;
const REFRESH_DAYS = 30;
const OTP_SECONDS = 5 * 60;
const OTP_ATTEMPT_LIMIT = 5;
const OTP_PHONE_LIMIT = 3;
const OTP_IP_LIMIT = 10;
const OTP_WINDOW_MINUTES = 15;
const roles = new Set(["customer", "owner", "barber", "staff", "super_admin"]);

export { AuthError } from "./errors.js";

const hmac = (secret, value) => crypto.createHmac("sha256", secret).update(value).digest();
const refreshHash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const base64url = (value) => Buffer.from(value).toString("base64url");
const nowSeconds = () => Math.floor(Date.now() / 1000);
const uuid = () => crypto.randomUUID();

function normalizePhone(phone) {
  if (typeof phone !== "string") throw new AuthError("Valid phone is required", 400);
  const normalized = phone.trim().replace(/[()\s.-]/g, "");
  if (!/^\+?[1-9]\d{7,14}$/.test(normalized)) throw new AuthError("Valid phone is required", 400);
  return normalized.startsWith("+") ? normalized : `+${normalized}`;
}

function safeEqual(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function signAccessToken(secret, userId, sessionId) {
  const issued = nowSeconds();
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({
    iss: "trimtime",
    sub: userId,
    sid: sessionId,
    iat: issued,
    exp: issued + ACCESS_SECONDS,
  }));
  const input = `${header}.${payload}`;
  return `${input}.${hmac(secret, input).toString("base64url")}`;
}

function verifyAccessToken(secret, token) {
  if (typeof token !== "string") throw new AuthError("Authentication required");
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("Invalid access token");
  const input = `${parts[0]}.${parts[1]}`;
  const expected = hmac(secret, input);
  let actual;
  try { actual = Buffer.from(parts[2], "base64url"); } catch { throw new AuthError("Invalid access token"); }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new AuthError("Invalid access token");
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new AuthError("Invalid access token");
  }
  if (header.alg !== "HS256" || header.typ !== "JWT" || payload.iss !== "trimtime" ||
      typeof payload.sub !== "string" || typeof payload.sid !== "string" ||
      !Number.isInteger(payload.exp) || payload.exp <= nowSeconds()) {
    throw new AuthError("Access token expired or invalid");
  }
  return payload;
}

function userView(user) {
  return { id: user.id, phone: user.phone, email: user.email, role: user.role, status: user.status };
}

export function createAuthService({ pool, readJson, mutateJson, writeJson, secret, devAuth, production, otpDeliveryUrl, otpDeliveryToken }) {
  if (!secret) throw new Error("AUTH_TOKEN_SECRET is required");

  const otpProvider = createOtpProvider({
    developmentEnvironment: !production,
    devAuth,
    url: otpDeliveryUrl,
    token: otpDeliveryToken,
  });

  function otpDigest(phone, code) {
    return hmac(secret, `otp\u0000${phone}\u0000${code}`).toString("hex");
  }

  function issueTokens(userId, sessionId, familyId, refreshToken) {
    return {
      token: signAccessToken(secret, userId, sessionId),
      refreshToken,
      sessionId,
      familyId,
    };
  }

  async function createPgSession(client, user, familyId = uuid(), sessionId = uuid()) {
    const refreshToken = crypto.randomBytes(48).toString("base64url");
    const expiresAt = new Date(Date.now() + REFRESH_DAYS * 86400_000);
    await client.query(
      "INSERT INTO auth_sessions(id,family_id,user_id,refresh_token_hash,expires_at) VALUES($1,$2,$3,$4,$5)",
      [sessionId, familyId, user.id, refreshHash(refreshToken), expiresAt],
    );
    return { ...issueTokens(user.id, sessionId, familyId, refreshToken), user: userView(user) };
  }

  async function createJsonSession(data, user, familyId = uuid()) {
    const sessionId = uuid();
    const refreshToken = crypto.randomBytes(48).toString("base64url");
    data.authSessions ||= [];
    data.authSessions.push({
      id: sessionId,
      familyId,
      userId: user.id,
      refreshTokenHash: refreshHash(refreshToken),
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + REFRESH_DAYS * 86400_000).toISOString(),
      revokedAt: null,
    });
    return { ...issueTokens(user.id, sessionId, familyId, refreshToken), user: userView(user) };
  }

  async function requestOtp(rawPhone, ip) {
    const phone = normalizePhone(rawPhone);
    const code = String(crypto.randomInt(100000, 1000000));
    const otpId = uuid();
    const ipHash = hmac(secret, `ip\u0000${ip || "unknown"}`).toString("hex");
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`otp:phone:${phone}`]);
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`otp:ip:${ipHash}`]);
        const limits = await client.query(
          `SELECT count(*) FILTER (WHERE phone=$1)::integer AS phone_count,
                  count(*) FILTER (WHERE ip_hash=$2)::integer AS ip_count
           FROM otp_verifications WHERE created_at > now() - ($3::integer * interval '1 minute')`,
          [phone, ipHash, OTP_WINDOW_MINUTES],
        );
        if (limits.rows[0].phone_count >= OTP_PHONE_LIMIT || limits.rows[0].ip_count >= OTP_IP_LIMIT) {
          await client.query("COMMIT");
          throw new AuthError("Too many OTP requests; try again later", 429);
        }
        await client.query(
          "INSERT INTO otp_verifications(id,phone,otp_hash,expires_at,ip_hash) VALUES($1,$2,$3,$4,$5)",
          [otpId, phone, otpDigest(phone, code), new Date(Date.now() + OTP_SECONDS * 1000), ipHash],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } else {
      await mutateJson(async (data) => {
        data.otpVerifications ||= [];
        const windowStart = Date.now() - OTP_WINDOW_MINUTES * 60_000;
        const recent = data.otpVerifications.filter((item) => Date.parse(item.createdAt) > windowStart);
        if (recent.filter((item) => item.phone === phone).length >= OTP_PHONE_LIMIT ||
            recent.filter((item) => item.ipHash === ipHash).length >= OTP_IP_LIMIT) {
          throw new AuthError("Too many OTP requests; try again later", 429);
        }
        data.otpVerifications.push({
          id: otpId, phone, otpHash: otpDigest(phone, code),
          expiresAt: new Date(Date.now() + OTP_SECONDS * 1000).toISOString(),
          attempts: 0, consumedAt: null, ipHash, createdAt: new Date().toISOString(),
        });
        await writeJson(data);
      });
    }
    let deliveryResult;
    try {
      deliveryResult = await otpProvider.deliver({
        phone,
        code,
        expiresInSeconds: OTP_SECONDS,
        idempotencyKey: otpId,
      });
    } catch (error) {
      if (pool) await pool.query("UPDATE otp_verifications SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL", [otpId]);
      else await mutateJson(async (data) => {
        const record = (data.otpVerifications || []).find((item) => item.id === otpId);
        if (record) record.consumedAt = new Date().toISOString();
        await writeJson(data);
      });
      throw error;
    }
    return { delivered: true, phone, ...deliveryResult };
  }

  async function verifyOtp(rawPhone, rawCode) {
    const phone = normalizePhone(rawPhone);
    const code = typeof rawCode === "string" ? rawCode : String(rawCode || "");
    if (!/^\d{6}$/.test(code)) throw new AuthError("Invalid or expired OTP", 401);

    if (pool) {
      const client = await pool.connect();
      let outcome;
      try {
        await client.query("BEGIN");
        const otp = await client.query(
          `SELECT id,otp_hash,expires_at,attempts FROM otp_verifications
           WHERE phone=$1 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [phone],
        );
        const record = otp.rows[0];
        if (!record || new Date(record.expires_at).getTime() <= Date.now()) {
          if (record) await client.query("UPDATE otp_verifications SET consumed_at=now() WHERE id=$1", [record.id]);
          outcome = { error: new AuthError("Invalid or expired OTP") };
        } else if (record.attempts >= OTP_ATTEMPT_LIMIT) {
          await client.query("UPDATE otp_verifications SET consumed_at=now() WHERE id=$1", [record.id]);
          outcome = { error: new AuthError("OTP attempt limit reached", 429) };
        } else if (!safeEqual(otpDigest(phone, code), record.otp_hash)) {
          const attempts = record.attempts + 1;
          await client.query(
            "UPDATE otp_verifications SET attempts=$2::integer,consumed_at=CASE WHEN $2::integer >= 5 THEN now() ELSE consumed_at END WHERE id=$1",
            [record.id, attempts],
          );
          outcome = { error: new AuthError(attempts >= OTP_ATTEMPT_LIMIT ? "OTP attempt limit reached" : "Invalid or expired OTP", attempts >= OTP_ATTEMPT_LIMIT ? 429 : 401) };
        } else {
          await client.query("UPDATE otp_verifications SET consumed_at=now() WHERE id=$1", [record.id]);
          let result = await client.query("SELECT * FROM users WHERE phone=$1", [phone]);
          if (!result.rowCount) {
            result = await client.query(
              "INSERT INTO users(id,phone,role,status) VALUES($1,$2,'customer','active') ON CONFLICT(phone) DO NOTHING RETURNING *",
              [uuid(), phone],
            );
            if (!result.rowCount) result = await client.query("SELECT * FROM users WHERE phone=$1", [phone]);
            await client.query("INSERT INTO customer_profiles(user_id,phone) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING", [result.rows[0].id, phone]);
          }
          const user = result.rows[0];
          if (user.status !== "active") outcome = { error: new AuthError("Account is disabled", 403) };
          else outcome = { result: await createPgSession(client, user) };
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      if (outcome.error) throw outcome.error;
      return outcome.result;
    }

    let outcome;
    await mutateJson(async (data) => {
      data.otpVerifications ||= [];
      const record = data.otpVerifications
        .filter((item) => item.phone === phone && !item.consumedAt)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      if (!record || Date.parse(record.expiresAt) <= Date.now()) {
        if (record) record.consumedAt = new Date().toISOString();
        outcome = { error: new AuthError("Invalid or expired OTP") };
      } else if (record.attempts >= OTP_ATTEMPT_LIMIT) {
        record.consumedAt = new Date().toISOString();
        outcome = { error: new AuthError("OTP attempt limit reached", 429) };
      } else if (!safeEqual(otpDigest(phone, code), record.otpHash)) {
        record.attempts += 1;
        if (record.attempts >= OTP_ATTEMPT_LIMIT) record.consumedAt = new Date().toISOString();
        outcome = { error: new AuthError(record.attempts >= OTP_ATTEMPT_LIMIT ? "OTP attempt limit reached" : "Invalid or expired OTP", record.attempts >= OTP_ATTEMPT_LIMIT ? 429 : 401) };
      } else {
        record.consumedAt = new Date().toISOString();
        data.users ||= [];
        let user = data.users.find((item) => item.phone === phone);
        if (!user) {
          user = { id: uuid(), phone, role: "customer", status: "active", createdAt: new Date().toISOString() };
          data.users.push(user);
        }
        if (user.status && user.status !== "active") outcome = { error: new AuthError("Account is disabled", 403) };
        else outcome = { result: await createJsonSession(data, user) };
      }
      await writeJson(data);
    });
    if (outcome.error) throw outcome.error;
    return outcome.result;
  }

  async function devLogin({ phone: rawPhone, role = "customer", salonId, branchId } = {}) {
    if (production || !devAuth) throw new AuthError("Development authentication is disabled", 404);
    if (!roles.has(role)) throw new AuthError("Invalid development role", 400);
    const phone = normalizePhone(rawPhone);
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        let result = await client.query("SELECT * FROM users WHERE phone=$1", [phone]);
        if (!result.rowCount) {
          result = await client.query(
            "INSERT INTO users(id,phone,role,status) VALUES($1,$2,$3,'active') RETURNING *",
            [uuid(), phone, role],
          );
        }
        const user = result.rows[0];
        if (user.role !== role) {
          await client.query("ROLLBACK");
          throw new AuthError("Development user already has a different role", 409);
        }
        if (["owner", "barber", "staff"].includes(role)) {
          if (!salonId) {
            await client.query("ROLLBACK");
            throw new AuthError("salonId is required for this development role", 400);
          }
          if (!(await client.query("SELECT 1 FROM salons WHERE id=$1", [salonId])).rowCount) {
            await client.query("ROLLBACK");
            throw new AuthError("Salon not found", 404);
          }
          if (branchId && !(await client.query("SELECT 1 FROM salon_branches WHERE id=$1 AND salon_id=$2", [branchId, salonId])).rowCount) {
            await client.query("ROLLBACK");
            throw new AuthError("Branch not found in salon", 404);
          }
          await client.query("INSERT INTO salon_members(salon_id,user_id,role,branch_id) VALUES($1,$2,$3,$4) ON CONFLICT(salon_id,user_id) DO NOTHING", [salonId, user.id, role, branchId || null]);
          if (role === "barber") {
            await client.query(
              "UPDATE barbers SET user_id=$1 WHERE id=(SELECT id FROM barbers WHERE salon_id=$2 AND user_id IS NULL ORDER BY created_at LIMIT 1)",
              [user.id, salonId],
            );
          }
        }
        const resultTokens = await createPgSession(client, user);
        await client.query("COMMIT");
        return resultTokens;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    let resultTokens;
    await mutateJson(async (data) => {
      data.users ||= [];
      data.salonMembers ||= [];
      let user = data.users.find((item) => item.phone === phone);
      if (user && user.role !== role) throw new AuthError("Development user already has a different role", 409);
      if (!user) {
        user = { id: uuid(), phone, role, status: "active", createdAt: new Date().toISOString() };
        data.users.push(user);
      }
      if (["owner", "barber", "staff"].includes(role)) {
        if (!salonId) throw new AuthError("salonId is required for this development role", 400);
        if (!(data.salons || []).some((salon) => salon.id === salonId)) throw new AuthError("Salon not found", 404);
        if (branchId && !(data.branches || []).some((branch) => branch.id === branchId && branch.salonId === salonId)) throw new AuthError("Branch not found in salon", 404);
        if (!data.salonMembers.some((member) => member.salonId === salonId && member.userId === user.id)) {
          data.salonMembers.push({ salonId, userId: user.id, role, branchId: branchId || null });
        }
        if (role === "barber") {
          const barber = data.barbers.find((item) => item.salonId === salonId && !item.userId);
          if (barber) barber.userId = user.id;
        }
      }
      resultTokens = await createJsonSession(data, user);
      await writeJson(data);
    });
    return resultTokens;
  }

  async function authenticate(token) {
    const claims = verifyAccessToken(secret, token);
    if (pool) {
      const result = await pool.query(
        `SELECT u.* FROM auth_sessions s JOIN users u ON u.id=s.user_id
         WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()`,
        [claims.sid, claims.sub],
      );
      if (!result.rowCount || result.rows[0].status !== "active") throw new AuthError("Session is revoked or expired");
      return { ...userView(result.rows[0]), sessionId: claims.sid };
    }
    const data = await readJson();
    const session = (data.authSessions || []).find((item) =>
      item.id === claims.sid && item.userId === claims.sub && !item.revokedAt && Date.parse(item.expiresAt) > Date.now());
    const user = (data.users || []).find((item) => item.id === claims.sub);
    if (!session || !user || (user.status && user.status !== "active")) throw new AuthError("Session is revoked or expired");
    return { ...userView(user), sessionId: claims.sid };
  }

  async function refresh(rawToken) {
    if (typeof rawToken !== "string" || rawToken.length < 40) throw new AuthError("Refresh session is invalid");
    if (pool) {
      const client = await pool.connect();
      let outcome;
      try {
        await client.query("BEGIN");
        const result = await client.query("SELECT * FROM auth_sessions WHERE refresh_token_hash=$1 FOR UPDATE", [refreshHash(rawToken)]);
        const session = result.rows[0];
        if (!session) outcome = { error: new AuthError("Refresh session is invalid") };
        else if (session.revoked_at) {
          await client.query("UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE family_id=$1", [session.family_id]);
          outcome = { error: new AuthError("Refresh session reuse detected; sign in again") };
        } else if (new Date(session.expires_at).getTime() <= Date.now()) {
          await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE family_id=$1 AND revoked_at IS NULL", [session.family_id]);
          outcome = { error: new AuthError("Refresh session expired") };
        } else {
          const userResult = await client.query("SELECT * FROM users WHERE id=$1 AND status='active'", [session.user_id]);
          if (!userResult.rowCount) {
            await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE family_id=$1 AND revoked_at IS NULL", [session.family_id]);
            outcome = { error: new AuthError("Account is disabled", 403) };
          } else {
            const next = await createPgSession(client, userResult.rows[0], session.family_id);
            await client.query("UPDATE auth_sessions SET revoked_at=now(),replaced_by=$2 WHERE id=$1", [session.id, next.sessionId]);
            outcome = { result: next };
          }
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      if (outcome.error) throw outcome.error;
      return outcome.result;
    }
    let outcome;
    await mutateJson(async (data) => {
      data.authSessions ||= [];
      const session = data.authSessions.find((item) => item.refreshTokenHash === refreshHash(rawToken));
      if (!session) outcome = { error: new AuthError("Refresh session is invalid") };
      else if (session.revokedAt) {
        for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= new Date().toISOString();
        outcome = { error: new AuthError("Refresh session reuse detected; sign in again") };
      } else if (Date.parse(session.expiresAt) <= Date.now()) {
        for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= new Date().toISOString();
        outcome = { error: new AuthError("Refresh session expired") };
      } else {
        const user = (data.users || []).find((item) => item.id === session.userId && (!item.status || item.status === "active"));
        if (!user) {
          for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= new Date().toISOString();
          outcome = { error: new AuthError("Account is disabled", 403) };
        } else {
          session.revokedAt = new Date().toISOString();
          outcome = { result: await createJsonSession(data, user, session.familyId) };
          session.replacedBy = outcome.result.sessionId;
        }
      }
      await writeJson(data);
    });
    if (outcome.error) throw outcome.error;
    return outcome.result;
  }

  async function logout(sessionId) {
    if (pool) {
      await pool.query(
        "UPDATE auth_sessions SET revoked_at=now() WHERE family_id=(SELECT family_id FROM auth_sessions WHERE id=$1) AND revoked_at IS NULL",
        [sessionId],
      );
      return;
    }
    await mutateJson(async (data) => {
      const session = (data.authSessions || []).find((item) => item.id === sessionId);
      if (session) for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= new Date().toISOString();
      await writeJson(data);
    });
  }

  return { requestOtp, verifyOtp, devLogin, authenticate, refresh, logout };
}
