import {adminAuth} from "./admin-mfa.js";
import { passwords, validatePassword } from "./passwords.js";
import { normalizeEmail, emailLogin, attachMobile } from "./email-login.js";
import { checkWidgetClient, dispatchWidget, redeemWidget, verifyWidgetIdentity, widgetProofDeadline, WIDGET_ID } from "./widget.js";
import crypto from "node:crypto";
import { AuthError } from "./errors.js";
import { createOtpProvider } from "./otp-providers.js";

const ACCESS_SECONDS = 15 * 60;
const RESEND_SECONDS = 30;
const sessionLifetime = (role) => {
  if (role === "super_admin") return 8 * 3600_000;
  if (role === "staff" || role === "barber") return 24 * 3600_000;
  return 30 * 86400_000;
};

// A rotation cannot renew the family's absolute deadline or extend a privileged session.
function deadline(user, previousExpiry, startedAt = Date.now()) {
  const cap = new Date(startedAt).getTime() + sessionLifetime(user.role);
  return new Date(previousExpiry ? Math.min(cap, new Date(previousExpiry).getTime()) : cap);
}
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

export function normalizePhone(phone, allowTestNumbers = false) {
  if (typeof phone !== "string") throw new AuthError("Valid phone is required", 400);
  const normalized = phone.trim().replace(/[()\s.-]/g, "");
  const india = /^(?:\+?91|0091|0)?([6-9]\d{9})$/.exec(normalized);
  if (india) return "+91" + india[1];
  if (allowTestNumbers && /^\+[1-9]\d{7,14}$/.test(normalized) && !normalized.startsWith("+91")) return normalized;
  throw new AuthError("Enter a valid 10-digit Indian mobile number.", 400);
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
  return { id: user.id, phone: user.phone, email: user.email, role: user.role, status: user.status, displayName: user.display_name || user.displayName || null };
}

export function createAuthService({
  adminKey, pool, readJson, mutateJson, writeJson, secret, devAuth, production,
  otpDeliveryUrl, otpDeliveryToken, environment, stagingTestPhone,
  provider, authKey, templateId, fetchImplementation, dailyLimit = 500, browserWidget = true, testCode,
}) {
  if (!secret) throw new Error("AUTH_TOKEN_SECRET is required");

  const isolated = provider === "isolated-test";
  if (isolated && (production || !pool || devAuth || !/^\d{6}$/.test(testCode || ""))) throw new Error("Invalid isolated OTP configuration");
  const widget = provider === "msg91-widget";
  if (widget && (!pool || !authKey?.trim() || devAuth)) {
    throw new Error("Widget requires PostgreSQL, MSG91_AUTH_KEY and disabled development auth");
  }
  const strict = (widget && browserWidget) || isolated;
  const credentials=passwords(pool,secret,createPgSession);
  const passwordIntent=mode=>["register","setup","reset"].includes(mode)?mode:null;
  const admin=adminAuth(pool,adminKey,credentials.budget,(db,user)=>createPgSession(db,user,uuid(),undefined,new Date()));
  function purpose(mode, actor) {
    if(!actor && passwordIntent(mode)){
      if(!pool)throw new AuthError("Password authentication needs PostgreSQL.",503);
      return mode;
    }
    if (!strict) return "";
    if (actor) return actor.linkEmail ? "link-email" : "link";
    if (!["signin", "signup"].includes(mode)) throw new AuthError("Choose Sign In or Create Account.", 400);
    return mode;
  }
  const otpProvider = widget || isolated ? null : createOtpProvider({
    developmentEnvironment: !production,
    devAuth,
    url: otpDeliveryUrl,
    token: otpDeliveryToken,
    environment, stagingTestPhone, provider, authKey, templateId, fetchImplementation,
  });

  function challengePhone(rawPhone) {
    const phone = normalizePhone(rawPhone, !production && devAuth);
    if (provider === "staging-email" && phone !== stagingTestPhone) {
      throw new AuthError("Use the authorized staging test number.", 403);
    }
    return phone;
  }

  function challengeIdentity(raw, actor) {
    if(actor?.linkEmail){
      if(!strict || !actor.sessionId || !actor.phone || !["customer","owner","barber","staff"].includes(actor.role))
        throw new AuthError("Sign in with your verified mobile account first.",403);
      const email=normalizeEmail(raw);
      return {email,phone:"e:"+hmac(secret,email).toString("base64url").slice(0,30)};
    }
    if (actor && ((!widget && !isolated) || actor.role !== "customer" || actor.phone || !actor.sessionId)) {
      throw new AuthError("Mobile verification is unavailable for this account.", 403);
    }
    if ((widget || isolated) && !actor && typeof raw === "string" && raw.includes("@")) {
      const email = normalizeEmail(raw);
      // The existing 32-character challenge key holds no clear-text email.
      return { email, phone: "e:" + hmac(secret, email).toString("base64url").slice(0, 30) };
    }
    return { phone: challengePhone(raw) };
  }

  function otpDigest(phone, code) {
    return hmac(secret, `otp\u0000${provider || "local"}\u0000${phone}\u0000${code}`).toString("hex");
  }

  function issueTokens(userId, sessionId, familyId, refreshToken) {
    return {
      token: signAccessToken(secret, userId, sessionId),
      refreshToken,
      sessionId,
      familyId,
    };
  }

  async function createPgSession(client, user, familyId = uuid(), previousExpiry, mfaAt) {
    if(user.role==="super_admin" && !mfaAt)throw new AuthError("Administrator verification required.");
    const createdAt = new Date();
    const expiresAt = previousExpiry || deadline(user, null, createdAt);
    const sessionId = uuid();
    const refreshToken = crypto.randomBytes(48).toString("base64url");
    await client.query(
      "INSERT INTO auth_sessions(id,family_id,user_id,refresh_token_hash,expires_at,created_at,admin_mfa_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [sessionId, familyId, user.id, refreshHash(refreshToken), expiresAt, createdAt, user.role==="super_admin"?mfaAt:null],
    );
    const profile = await client.query("SELECT display_name FROM user_profiles WHERE user_id=$1", [user.id]);
    return { ...issueTokens(user.id, sessionId, familyId, refreshToken), expiresAt,
      user: userView({ ...user, display_name: profile.rows[0]?.display_name }) };
  }

  async function createJsonSession(data, user, familyId = uuid(), expiresAt = deadline(user)) {
    const sessionId = uuid();
    const refreshToken = crypto.randomBytes(48).toString("base64url");
    if(user.role==="super_admin")throw new AuthError("Administrator verification required.");
    data.authSessions ||= [];
    data.authSessions.push({
      id: sessionId,
      familyId,
      userId: user.id,
      refreshTokenHash: refreshHash(refreshToken),
      createdAt: new Date().toISOString(),
      expiresAt: expiresAt.toISOString(),
      revokedAt: null,
    });
    const profile = data.userProfiles?.find(item => item.userId === user.id);
    return { ...issueTokens(user.id, sessionId, familyId, refreshToken), expiresAt,
      user: userView({ ...user, display_name: profile?.displayName }) };
  }

  async function requestOtp(rawPhone, ip, requestId, actor, widgetClient) {
    const browser = widget && browserWidget;
    if (widget && browser !== (widgetClient?.browserSdk === true)) {
      throw new AuthError("Widget verification is unavailable.", 503);
    }
    if (widget && !browser) checkWidgetClient(widgetClient);
    const intent = purpose(widgetClient?.mode, actor);
    const { phone, email } = challengeIdentity(rawPhone, actor);
    if(passwordIntent(intent)){
      if(email)throw new AuthError("Mobile verification required.",400);
      await credentials.budget(ip,"mobile",phone);
    }
    const code = widget ? null : isolated ? testCode : String(crypto.randomInt(100000, 1000000));
    if (requestId != null && (typeof requestId !== "string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(requestId))) {
      throw new AuthError("Invalid request ID", 400);
    }
    const otpId = requestId?.toLowerCase() ?? uuid();
    const cooldown = () => new AuthError("Please wait 30 seconds before requesting another code.", 429);
    const ipHash = hmac(secret, `ip\u0000${ip || "unknown"}`).toString("hex");
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Serialize the short reservation transaction across API instances, never the SMS call.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('trimtime:otp-budget'))");
        if (!isolated) {
          const { rows: [limits] } = await client.query(
            `SELECT count(*)::integer AS total,
              count(*) FILTER (WHERE phone=$1 AND created_at > statement_timestamp() - $3 * interval '1 minute')::integer AS per_phone,
              count(*) FILTER (WHERE ip_hash=$2 AND created_at > statement_timestamp() - $3 * interval '1 minute')::integer AS per_ip,
              bool_or(phone=$1 AND created_at > statement_timestamp() - $4 * interval '1 second') AS cooling
             FROM otp_verifications WHERE created_at > statement_timestamp() - interval '24 hours'`,
            [phone, ipHash, OTP_WINDOW_MINUTES, RESEND_SECONDS],
          );
          if (limits.cooling) throw cooldown();
          if (limits.total >= dailyLimit || limits.per_phone >= OTP_PHONE_LIMIT || limits.per_ip >= OTP_IP_LIMIT) {
            throw new AuthError("Too many OTP requests. Please try again later.", 429);
          }
        }
        await client.query("UPDATE otp_verifications SET consumed_at=now() WHERE phone=$1 AND consumed_at IS NULL", [phone]);
        const inserted = await client.query(
          "INSERT INTO otp_verifications(id,phone,otp_hash,expires_at,ip_hash,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()) ON CONFLICT(id) DO NOTHING",
          [otpId, phone, otpDigest(phone, widget ? (actor ? actor.id + ":" + otpId : otpId) : isolated ? JSON.stringify([intent, actor?.id, actor?.sessionId, otpId, code]) : code), new Date(Date.now() + OTP_SECONDS * 1000), ipHash],
        );
        if (!inserted.rowCount) throw cooldown();
        if(passwordIntent(intent)) await client.query("UPDATE otp_verifications SET password_intent=$1 WHERE id=$2",[intent,otpId]);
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
        if (data.otpVerifications.some(item => item.id === otpId) ||
            recent.some(item => item.phone === phone && Date.parse(item.createdAt) > Date.now() - RESEND_SECONDS * 1000)) throw cooldown();
        if (data.otpVerifications.filter(item => Date.parse(item.createdAt) > Date.now() - 86400_000).length >= dailyLimit ||
            recent.filter((item) => item.phone === phone).length >= OTP_PHONE_LIMIT ||
            recent.filter((item) => item.ipHash === ipHash).length >= OTP_IP_LIMIT) {
          throw new AuthError("Too many OTP requests; try again later", 429);
        }
        for (const item of recent) {
          if (item.phone === phone && !item.consumedAt) item.consumedAt = new Date().toISOString();
        }
        data.otpVerifications.push({
          id: otpId, phone, otpHash: otpDigest(phone, code),
          expiresAt: new Date(Date.now() + OTP_SECONDS * 1000).toISOString(),
          attempts: 0, consumedAt: null, ipHash, createdAt: new Date().toISOString(),
        });
        await writeJson(data);
      });
    }

    if (isolated) return { challengeId: otpId, resendAfterSeconds: 0 };
    let deliveryResult;
    try {
      if (widget) {
        if (browser) {
          const exchangeKey = crypto.randomBytes(32).toString("hex");
          const saved = await pool.query(
            "UPDATE otp_verifications SET otp_hash=$2 WHERE id=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp()",
            [otpId, "sdk:" + otpDigest(phone, JSON.stringify([intent, actor?.id, actor?.sessionId, otpId, exchangeKey]))]);
          if (!saved.rowCount) throw new AuthError("Request expired. Please try again.", 409);
          return { widgetId: WIDGET_ID, challengeId: otpId, exchangeKey, resendAfterSeconds: RESEND_SECONDS };
        }
        // A new reservation always means a new provider request. Never extend an
        // old reqId with retryOtp. Bind the response to this reservation only.
        const reqId = await dispatchWidget(email || phone, widgetClient, fetchImplementation);
        const binding = otpDigest(phone, JSON.stringify([actor?.id, otpId, widgetClient.tokenAuth]));
        const bound = await pool.query(
          `UPDATE otp_verifications SET otp_hash=$2
           WHERE id=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp()
           AND NOT EXISTS (SELECT 1 FROM otp_verifications WHERE split_part(otp_hash, ':', 2)=$3)`,
          [otpId, binding + ":" + reqId, reqId]);
        if (!bound.rowCount) throw new AuthError("Request expired. Please try again.", 409);
        return { accepted: true, widgetId: WIDGET_ID, challengeId: otpId, resendAfterSeconds: RESEND_SECONDS };
      }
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
    return { accepted: true, ...(passwordIntent(intent)?{challengeId:otpId}:{}), resendAfterSeconds: RESEND_SECONDS, ...deliveryResult };
  }

  async function verifyOtp(rawPhone, rawCode, registration = {}, actor) {
    const { phone, email } = challengeIdentity(rawPhone, actor);
    const registering=["signup","register"].includes(registration.mode);
    if(registration.mode==="register"){
      normalizeEmail(registration.email);
      validatePassword(registration.password,registration.confirmPassword);
    }
    const name = registering && typeof registration.displayName === "string" ? registration.displayName.trim() : null;
    if (registering && (!name || name.length > 80)) throw new AuthError("Enter your full name.", 400);
    if (registering && registration.termsAccepted !== true) {
      throw new AuthError("Accept the Customer Terms & Conditions to create an account.", 400);
    }
    const code = typeof rawCode === "string" || typeof rawCode === "number" ? String(rawCode) : "";
    const intent = purpose(registration.mode, actor);
    if(passwordIntent(intent)&&email)throw new AuthError("Mobile verification required.",400);
    let proof, proofExpires;
    if (widget && browserWidget) {
      const { challengeId, widgetToken, exchangeKey } = registration;
      const denied = () => new AuthError("Invalid or expired verification.", 401);
      if (registration.reqId !== undefined || registration.code !== undefined ||
          typeof exchangeKey !== "string" || !/^[a-f0-9]{64}$/.test(exchangeKey) ||
          typeof challengeId !== "string" || !/^[a-f0-9-]{36}$/.test(challengeId)) throw denied();
      // Bind the local exchange to this contact, caller and reservation.
      // MSG91 attests the contact only. It does not sign this local key.
      const digest = otpDigest(phone, JSON.stringify([intent, actor?.id, actor?.sessionId, challengeId, exchangeKey]));
      const attempt = await pool.query(
        `UPDATE otp_verifications SET attempts=attempts+1
         WHERE id::text=$1 AND phone=$2 AND consumed_at IS NULL AND otp_hash=$3
           AND expires_at>clock_timestamp() AND attempts<$4 RETURNING id`,
        [challengeId, phone, "sdk:" + digest, OTP_ATTEMPT_LIMIT]);
      if (!attempt.rowCount) throw denied();
      await verifyWidgetIdentity(widgetToken, email || phone, authKey, fetchImplementation);
      // The provider must have accepted the proof and matched the contact.
      // Optional timing claims further restrict the exchange when present.
      // The existing database reservation deadline is always enforced.
      proofExpires = widgetProofDeadline(widgetToken, OTP_SECONDS, nowSeconds());
      proof = refreshHash(widgetToken);
    } else if (widget) {
      const { challengeId, tokenAuth } = registration;
      if (registration.widgetToken !== undefined || registration.reqId !== undefined ||
          typeof tokenAuth !== "string" || !/^[!-~]{1,4096}$/.test(tokenAuth) || !/^\d{6}$/.test(code)) {
        throw new AuthError("Invalid verification request", 401);
      }
      if (typeof challengeId !== "string" || !/^[a-f0-9-]{36}$/.test(challengeId)) {
        throw new AuthError("Invalid verification request", 401);
      }
      // Reserve an attempt before any outbound call. No database lock spans provider I/O.
      const attempt = await pool.query(
        `UPDATE otp_verifications SET attempts=attempts+1
         WHERE id::text=$1 AND phone=$2 AND split_part(otp_hash, ':', 1)=$3 AND consumed_at IS NULL
           AND expires_at>clock_timestamp() AND attempts<$4 RETURNING split_part(otp_hash, ':', 2) AS request_id`,
        [challengeId, phone, otpDigest(phone, JSON.stringify([actor?.id, challengeId, tokenAuth])), OTP_ATTEMPT_LIMIT]);
      if (!attempt.rowCount) throw new AuthError("Verification expired. Request a new code.", 401);
      const widgetToken = await redeemWidget(attempt.rows[0].request_id, code, tokenAuth,
        email || phone, authKey, fetchImplementation);
      proof = refreshHash(widgetToken);
    } else if (!/^\d{6}$/.test(code)) throw new AuthError("Invalid or expired OTP", 401);

    if (pool) {
      const client = await pool.connect();
      let outcome;
      try {
        await client.query("BEGIN");
        const otp = await client.query(
          `SELECT id,otp_hash,expires_at,attempts,password_intent FROM otp_verifications
           WHERE phone=$1 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [phone],
        );
        const record = otp.rows[0];
        if ((record?.password_intent??null)!==passwordIntent(intent) || (widget || isolated || passwordIntent(intent)) && (!record || record.id !== registration.challengeId)) {
          throw new AuthError("Verification expired. Request a new code.", 401);
        }
        if (!record || new Date(record.expires_at).getTime() <= Date.now()) {
          if (record) await client.query("UPDATE otp_verifications SET consumed_at=now() WHERE id=$1", [record.id]);
          outcome = { error: new AuthError("Invalid or expired OTP") };
        } else if (!widget && record.attempts >= OTP_ATTEMPT_LIMIT) {
          await client.query("UPDATE otp_verifications SET consumed_at=now() WHERE id=$1", [record.id]);
          outcome = { error: new AuthError("OTP attempt limit reached", 429) };
        } else if (!widget && !safeEqual(otpDigest(phone, isolated ? JSON.stringify([intent, actor?.id, actor?.sessionId, registration.challengeId, code]) : code), record.otp_hash)) {
          const attempts = record.attempts + 1;
          await client.query(
            "UPDATE otp_verifications SET attempts=$2::integer,consumed_at=CASE WHEN $2::integer >= 5 THEN now() ELSE consumed_at END WHERE id=$1",
            [record.id, attempts],
          );
          outcome = { error: new AuthError(attempts >= OTP_ATTEMPT_LIMIT ? "OTP attempt limit reached" : "Invalid or expired OTP", attempts >= OTP_ATTEMPT_LIMIT ? 429 : 401) };
        } else {
          await client.query("UPDATE otp_verifications SET consumed_at=now() WHERE id=$1", [record.id]);
          if (widget) {
            // Keep a one-way redemption receipt across challenges, sessions and API instances.
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [proof]);
            const used = await client.query("SELECT 1 FROM otp_verifications WHERE split_part(otp_hash, ':', 1)=$1 LIMIT 1", [proof]);
            if (proofExpires && (proofExpires <= nowSeconds() || new Date(record.expires_at).getTime() <= Date.now())) throw new AuthError("Verification expired.", 401);
            if (used.rowCount) throw new AuthError("Verification already used.", 401);
            await client.query("UPDATE otp_verifications SET otp_hash=$2 || ':' || split_part(otp_hash, ':', 2) WHERE id=$1", [record.id, proof]);
          }
          // Match legacy national formatting without changing an existing account or guessing between duplicates.
          const aliases = phone.startsWith("+91")
            ? [phone, phone.slice(1), phone.slice(3), "0" + phone.slice(3), "00" + phone.slice(1)]
            : [phone];
          if(actor?.linkEmail){
            outcome=await credentials.enroll(client,actor,email,registration);
          } else if (email) {
            outcome = await emailLogin(client, email, name, createPgSession, intent);
          } else if (actor) {
            outcome = await attachMobile(client, actor, phone, aliases);
          } else {
            let result = await client.query(
              "SELECT * FROM users WHERE regexp_replace(phone, '[()[:space:].-]', '', 'g') = ANY($1::text[]) LIMIT 2 FOR UPDATE", [aliases]);
            // The old generic normalizer could prefix a bare national number with just "+".
            // That resembles a foreign number. Never transfer its account based on an Indian OTP.
            if (!result.rowCount && phone.startsWith("+91")) {
              const ambiguous = await client.query(
                "SELECT 1 FROM users WHERE regexp_replace(phone, '[()[:space:].-]', '', 'g')=$1 LIMIT 1",
                ["+" + phone.slice(3)],
              );
              if (ambiguous.rowCount) outcome = { error: new AuthError("Please contact support to verify your account.", 409) };
            }
            if(result.rows.some(u=>u.role==="super_admin")){
              outcome={error:new AuthError("Use administrator sign-in.",403)};
            }else if(passwordIntent(intent)){
              if(!outcome&&result.rowCount<=1)outcome=await credentials.verified(client,intent,result.rows[0],{...registration,mobile:phone});
              else outcome={error:new AuthError("Invalid or expired verification.",400)};
            }else{
            let created = false;
            if (intent === "signin" && !result.rowCount) outcome ||= { error: new AuthError("No account found. Please create an account to continue.", 409) };
            if (!outcome && !result.rowCount && (intent === "signup" || (!strict && (widget || registration.mode !== "signin")))) {
              result = await client.query(
                "INSERT INTO users(id,phone,role,status) VALUES($1,$2,'customer','active') ON CONFLICT(phone) DO NOTHING RETURNING *",
                [uuid(), phone],
              );
              created = !!result.rowCount;
              if (!created) result = await client.query("SELECT * FROM users WHERE phone=$1", [phone]);
              else {
                await client.query("INSERT INTO customer_profiles(user_id,phone) VALUES($1,$2)", [result.rows[0].id, phone]);
                if (name) {
                  await client.query(
                    "INSERT INTO user_profiles(user_id,display_name,metadata) VALUES($1,$2,$3)",
                    [result.rows[0].id, name, JSON.stringify({
                      termsAcceptedAt: new Date().toISOString(),
                      privacyAccepted: registration.termsAccepted===true,
                      termsVersion: "customer-2026-12-25",
                    })],
                  );
                } else if (registration.mode === "signup") {
                  await client.query(
                    "INSERT INTO user_profiles(user_id,metadata) VALUES($1,$2)",
                    [result.rows[0].id, JSON.stringify({
                      termsAcceptedAt: registration.termsAcceptedAt || null,
                      termsVersion: "customer-2026-12-25",
                    })],
                  );
                }
              }
            }
            const user = result.rows[0];
            if (!user) outcome ||= { error: new AuthError("Number verified. Please sign up first.", 409) };
            else if (intent === "signup" && !created) outcome = { error: Object.assign(new AuthError("This number is registered. Sign in with mobile OTP.",409),{nextStep:"mobile"}) };
            else if (result.rowCount > 1) outcome = { error: new AuthError("Please contact support to verify your account.", 409) };
            else if (user.status !== "active") outcome = { error: new AuthError("Account is disabled", 403) };
            else outcome = { result: { ...await createPgSession(client, user), created } };
            }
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
        const matches = data.users.filter((item) => {
          try { return normalizePhone(item.phone, devAuth) === phone; } catch { return false; }
        });
        let user = matches[0];
        const created = !user;
        if (!user && registration.mode !== "signin") {
          user = { id: uuid(), phone, role: "customer", status: "active", createdAt: new Date().toISOString() };
          data.users.push(user);
          if (name) {
            (data.userProfiles ||= []).push({
              userId: user.id,
              displayName: name,
              locale: "en",
              metadata: {
                termsAcceptedAt: registration.termsAcceptedAt || null,
                termsVersion: "customer-2026-12-25",
              },
            });
          } else if (registration.mode === "signup") {
            (data.userProfiles ||= []).push({
              userId: user.id,
              displayName: null,
              locale: "en",
              metadata: {
                termsAcceptedAt: registration.termsAcceptedAt || null,
                termsVersion: "customer-2026-12-25",
              },
            });
          }
        }
        if (!user) outcome = { error: new AuthError("Number verified. Please sign up first.", 409) };
        else if(user.role==="super_admin") outcome={error:new AuthError("Use administrator sign-in.",403)};
        else if (matches.length > 1) outcome = { error: new AuthError("Please contact support to verify your account.", 409) };
        else if (user.status && user.status !== "active") outcome = { error: new AuthError("Account is disabled", 403) };
        else outcome = { result: { ...await createJsonSession(data, user), created } };
      }
      await writeJson(data);
    });
    if (outcome.error) throw outcome.error;
    return outcome.result;
  }

  async function devLogin({ phone: rawPhone, role = "customer", salonId, branchId } = {}) {
    if (production || !devAuth) throw new AuthError("Development authentication is disabled", 404);
    if(role==="super_admin")throw new AuthError("Administrator verification required.",403);
    if (!roles.has(role)) throw new AuthError("Invalid development role", 400);
    const phone = normalizePhone(rawPhone, !production && devAuth);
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
         WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
           AND (u.role<>'super_admin' OR (s.admin_mfa_at>now()-interval '8 hours'
             AND EXISTS(SELECT FROM admin_mfa m WHERE m.user_id=u.id AND m.enrolled_at IS NOT NULL)))`,
        [claims.sid, claims.sub],
      );
      if (!result.rowCount || result.rows[0].status !== "active") throw new AuthError("Session is revoked or expired");
      return { ...userView(result.rows[0]), sessionId: claims.sid };
    }
    const data = await readJson();
    const session = (data.authSessions || []).find((item) =>
      item.id === claims.sid && item.userId === claims.sub && !item.revokedAt && Date.parse(item.expiresAt) > Date.now());
    const user = (data.users || []).find((item) => item.id === claims.sub);
    if (!session || !user || (user.role==="super_admin"&&!(Date.parse(session.adminMfaAt)>Date.now()-sessionLifetime(user.role))) || (user.status && user.status !== "active")) throw new AuthError("Session is revoked or expired");
    return { ...userView(user), sessionId: claims.sid };
  }

  async function refresh(rawToken, { coordinated = false } = {}) {
    // A losing browser tab can retry with the new cookie, never with a returned secret.
    function rotating(replacedBy, revokedAt) {
      return coordinated && replacedBy && Date.now() - new Date(revokedAt).getTime() < 10000;
    }
    if (typeof rawToken !== "string" || rawToken.length < 40) throw new AuthError("Refresh session is invalid");
    if (pool) {
      const client = await pool.connect();
      let outcome;
      try {
        await client.query("BEGIN");
        const hash = refreshHash(rawToken);
        // Serialize refresh with password revocation before locking any session rows.
        await client.query("SELECT id FROM users WHERE id=(SELECT user_id FROM auth_sessions WHERE refresh_token_hash=$1) FOR SHARE",[hash]);
        // Serialize logout and rotation for this device even if the presented token is stale.
        await client.query("SELECT pg_advisory_xact_lock(hashtext(family_id::text)) FROM auth_sessions WHERE refresh_token_hash=$1", [hash]);
        const result = await client.query(
          `SELECT s.*, (SELECT min(created_at) FROM auth_sessions WHERE family_id=s.family_id) AS started_at
           FROM auth_sessions s WHERE s.refresh_token_hash=$1 FOR UPDATE`, [hash]);
        const session = result.rows[0];
        if (!session) outcome = { error: new AuthError("Refresh session is invalid") };
        else if (rotating(session.replaced_by, session.revoked_at)) {
          outcome = { error: new AuthError("Session rotation in progress.", 409) };
        } else if (session.revoked_at) {
          await client.query("UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE family_id=$1", [session.family_id]);
          outcome = { error: new AuthError("Refresh session reuse detected; sign in again") };
        } else if (new Date(session.expires_at).getTime() <= Date.now()) {
          await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE family_id=$1 AND revoked_at IS NULL", [session.family_id]);
          outcome = { error: new AuthError("Refresh session expired") };
        } else {
          const userResult = await client.query("SELECT * FROM users WHERE id=$1 AND status='active'", [session.user_id]);
          const user = userResult.rows[0];
          const expiresAt = user && deadline(user, session.expires_at, session.started_at);
          const verified=user?.role!=="super_admin" || (session.admin_mfa_at &&
            +new Date(session.admin_mfa_at)>Date.now()-sessionLifetime("super_admin") &&
            (await client.query("SELECT FROM admin_mfa WHERE user_id=$1 AND enrolled_at IS NOT NULL",[user.id])).rowCount);
          if (!verified || !user || expiresAt.getTime() <= Date.now()) {
            await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE family_id=$1 AND revoked_at IS NULL", [session.family_id]);
            outcome = { error: new AuthError("Session is disabled or expired") };
          } else {
            const next = await createPgSession(client, user, session.family_id, expiresAt, session.admin_mfa_at);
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
      else if (rotating(session.replacedBy, session.revokedAt)) {
        outcome = { error: new AuthError("Session rotation in progress.", 409) };
      } else if (session.revokedAt) {
        for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= new Date().toISOString();
        outcome = { error: new AuthError("Refresh session reuse detected; sign in again") };
      } else if (Date.parse(session.expiresAt) <= Date.now()) {
        for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= new Date().toISOString();
        outcome = { error: new AuthError("Refresh session expired") };
      } else {
        const user = (data.users || []).find((item) => item.id === session.userId && (!item.status || item.status === "active"));
        const first = data.authSessions.find(item => item.familyId === session.familyId);
        const expiresAt = user && deadline(user, session.expiresAt, first.createdAt);
        if (!user || expiresAt.getTime() <= Date.now()) {
          for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= new Date().toISOString();
          outcome = { error: new AuthError("Account is disabled", 403) };
        } else {
          session.revokedAt = new Date().toISOString();
          outcome = { result: await createJsonSession(data, user, session.familyId, expiresAt) };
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
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext(family_id::text)) FROM auth_sessions WHERE id=$1", [sessionId]);
        await client.query(
          "UPDATE auth_sessions SET revoked_at=now() WHERE family_id=(SELECT family_id FROM auth_sessions WHERE id=$1) AND revoked_at IS NULL",
          [sessionId],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return;
    }
    await mutateJson(async (data) => {
      const session = (data.authSessions || []).find((item) => item.id === sessionId);
      if (session) for (const item of data.authSessions) if (item.familyId === session.familyId) item.revokedAt ||= new Date().toISOString();
      await writeJson(data);
    });
  }

  return { admin,password:credentials.handle, requestOtp, verifyOtp, devLogin, authenticate, refresh, logout };
}
