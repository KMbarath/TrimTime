import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import { createAuthService, normalizePhone } from "../auth.js";
import { assertDisposableTestDatabase } from "../config.js";
import { Msg91SmsProvider } from "../otp-providers.js";

const number = i => "+916" + String(i).padStart(9, "0");
const secret = crypto.randomBytes(32);
const status = expected => error => error.status === expected;
const ok = () => Response.json({ type: "success", message: "mock-request-id" });

// All transport calls are intercepted. No SMS or real account is involved.
function fixture(options = {}) {
  const data = { users: [], authSessions: [], otpVerifications: [] };
  const messages = [];
  const auth = createAuthService({
    secret, production: true, provider: "msg91", authKey: "fixture", templateId: "approved",
    readJson: async () => data, writeJson: async () => {}, mutateJson: fn => fn(data),
    fetchImplementation: async (url, init) => {
      assert.equal(url, "https://control.msg91.com/api/v5/flow");
      assert.equal(init.headers.authkey, "fixture");
      const body = JSON.parse(init.body);
      assert.equal(body.template_id, "approved");
      assert.equal(body.recipients.length, 1);
      messages.push(body.recipients[0]);
      return ok();
    },
    ...options,
  });
  return { data, messages, auth };
}

test("Indian formats share one identifier, malformed and overseas numbers fail", () => {
  for (const input of ["60000 00001", "(+91) 60000-00001", "916000000001", "06000000001", "00916000000001"]) {
    assert.equal(normalizePhone(input), number(1));
  }
  for (const input of ["+19990000001", "5123456789", "60000000", "60000000010", "abc6000000001", null]) {
    assert.throws(() => normalizePhone(input), status(400));
  }
});

test("customer signup rejects missing terms acceptance", async () => {
  const { auth } = fixture();
  await assert.rejects(
    auth.verifyOtp(number(88), "123456", { mode: "signup", displayName: "Terms Customer" }),
    status(400),
  );
});

test("customer signup requires Customer Terms acceptance", async () => {
  const { auth } = fixture();
  await assert.rejects(
    auth.verifyOtp(number(88), "123456", {
      mode: "signup",
      displayName: "Terms Customer",
      termsAccepted: false,
    }),
    status(400),
  );
  await assert.rejects(
    auth.verifyOtp(number(88), "123456", {
      mode: "signup",
      displayName: "Terms Customer",
      termsAccepted: true,
    }),
    status(401),
  );
});

test("MSG91 fails closed for ambiguous sends, provider errors, redirects and timeouts", async () => {
  for (const response of [
    () => Response.json({ type: "error", message: "private" }),
    () => new Response("bad body"), () => Response.json({}), () => new Response(null, { status: 302 }),
    () => new Response(null, { status: 429 }), () => new Response(null, { status: 503 }),
    () => { throw new Error("private timeout"); },
  ]) {
    let calls = 0;
    const provider = new Msg91SmsProvider({ authKey: "fixture", templateId: "approved",
      fetchImplementation: () => { calls++; return response(); } });
    await assert.rejects(provider.deliver({ phone: number(1), code: "000000" }),
      error => error.status === 503 && !error.message.includes("private"));
    assert.equal(calls, 1);
  }
  const { auth, data } = fixture({ fetchImplementation: async () => Response.json({ type: "error" }) });
  await assert.rejects(auth.requestOtp(number(1), "a"), status(503));
  assert.ok(data.otpVerifications[0].consumedAt);
  await assert.rejects(auth.requestOtp(number(1), "b"), status(429));
});

test("unverified accounts are not created, five failures exhaust the current code", async () => {
  const { auth, data, messages } = fixture();
  const result = await auth.requestOtp(number(1), "a");
  assert.deepEqual(Object.keys(result).sort(), ["accepted", "resendAfterSeconds"]);
  for (let i = 1; i <= 5; i++) {
    await assert.rejects(auth.verifyOtp(number(1), "000000"), status(i === 5 ? 429 : 401));
  }
  await assert.rejects(auth.verifyOtp(number(1), messages[0].VAR1), status(401));
  assert.equal(data.users.length, 0);
});

test("per-IP, per-phone, budget and idempotency controls count reservations", async () => {
  const { auth, data, messages } = fixture();
  const key = crypto.randomUUID();
  await auth.requestOtp(number(1), "a", key);
  for (let i = 0; i < 2; i++) {
    data.otpVerifications.at(-1).createdAt = new Date(Date.now() - 31000).toISOString();
    await assert.rejects(auth.requestOtp(number(1), "a", key), status(429));
    await auth.requestOtp(number(1), "a");
  }
  assert.equal(messages.length, 3);
  assert.ok(data.otpVerifications.slice(0, 2).every(item => item.consumedAt));
  data.otpVerifications.at(-1).createdAt = new Date(Date.now() - 31000).toISOString();
  await assert.rejects(auth.requestOtp(number(1), "b"), status(429));
  for (let i = 2; i <= 8; i++) await auth.requestOtp(number(i), "a");
  await assert.rejects(auth.requestOtp(number(9), "a"), status(429));
  const limited = fixture({ dailyLimit: 1 }).auth;
  await limited.requestOtp(number(1), "a");
  await assert.rejects(limited.requestOtp(number(2), "b"), status(429));
});

test("OTP authenticates existing authorized roles without accepting a requested role", async () => {
  for (const [role, hours] of [["super_admin", 8], ["owner", 720], ["barber", 24], ["customer", 720], ["staff", 24]]) {
    const { auth, data, messages } = fixture();
    data.users.push({ id: crypto.randomUUID(), phone: number(1), role, status: "active" });
    await auth.requestOtp(number(1), "a");
    if(role==="super_admin"){await assert.rejects(auth.verifyOtp(number(1),messages[0].VAR1,{mode:"signin"}),status(403));continue;}
    const session = await auth.verifyOtp(number(1), messages[0].VAR1, { mode: "signin", role: "super_admin" });
    assert.equal(session.user.role, role);
    assert.ok(Math.abs(session.expiresAt - Date.now() - hours * 3600000) < 2000);
    const updated = await auth.refresh(session.refreshToken);
    assert.equal(+session.expiresAt, +updated.expiresAt);
    data.authSessions.at(-1).expiresAt = new Date(0).toISOString();
    await assert.rejects(auth.refresh(updated.refreshToken), status(401));
  }
});

test("expired access renews with a valid refresh session, logout revokes only that family", async t => {
  const { auth, messages, data } = fixture();
  await auth.requestOtp(number(1), "a");
  const session = await auth.verifyOtp(number(1), messages[0].VAR1);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(901000);
  await assert.rejects(auth.authenticate(session.token), status(401));
  const rotated = await auth.refresh(session.refreshToken);
  await auth.requestOtp(number(1), "a");
  const other = await auth.verifyOtp(number(1), messages[1].VAR1);
  await auth.logout(rotated.sessionId);
  await assert.rejects(auth.refresh(rotated.refreshToken), status(401));
  assert.equal((await auth.authenticate(other.token)).id, session.user.id);
  assert.equal(data.users.length, 1);
});

const url = process.env.TRIMTIME_PG_TEST_URL;
test("PostgreSQL handles two SMS recipients, duplicate formats, registration and simultaneous rotations",
  { skip: !url && "Disposable database required" }, async t => {
    assertDisposableTestDatabase(url);
    const pool = new pg.Pool({ connectionString: url });
    t.after(() => pool.end());
    const { auth, messages } = fixture({ pool });
    const phones = [number(1), number(2)];
    const signup = { mode: "signup", termsAccepted: true, displayName: "Test", role: "super_admin" };
    const attempts = await Promise.allSettled([auth.requestOtp(phones[0], "a"), auth.requestOtp("60000 00001", "b")]);
    assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
    assert.equal(attempts.find(x => x.status === "rejected").reason.status, 429);
    await auth.requestOtp(phones[1], "b");
    assert.deepEqual(messages.map(m => m.mobiles), phones.map(p => p.slice(1)));
    assert.equal((await pool.query("SELECT id FROM users WHERE phone=ANY($1)", [phones])).rowCount, 0);
    const first = await auth.verifyOtp(phones[0], messages[0].VAR1, signup);
    const second = await auth.verifyOtp(phones[1], messages[1].VAR1, signup);
    assert.notEqual(first.user.id, second.user.id);
    assert.equal(first.user.role, "customer");
    assert.equal(first.user.displayName, "Test");
    await assert.rejects(auth.verifyOtp(phones[0], messages[0].VAR1), status(401));
    await pool.query("UPDATE otp_verifications SET created_at=now()-interval '1 minute' WHERE phone=$1", [phones[0]]);
    await pool.query("UPDATE users SET phone=$1 WHERE id=$2", ["060000 00001", first.user.id]);
    await auth.requestOtp("91 60000 00001", "b");
    const existing = await auth.verifyOtp(phones[0], messages[2].VAR1, { ...signup, displayName: "Changed" });
    assert.equal(existing.user.id, first.user.id);
    assert.equal(existing.created, false);
    assert.equal(existing.user.displayName, "Test");
    const rotations = await Promise.allSettled([1, 2].map(() => auth.refresh(first.refreshToken, { coordinated: true })));
    const winner = rotations.find(x => x.status === "fulfilled").value;
    assert.equal(rotations.find(x => x.status === "rejected").reason.status, 409);
    assert.equal((await auth.authenticate(winner.token)).id, first.user.id);
    assert.equal(+winner.expiresAt, +first.expiresAt);
    await pool.query("UPDATE users SET phone=$1 WHERE id=$2", ["+6000000003", second.user.id]);
    await auth.requestOtp(number(3), "c");
    await assert.rejects(auth.verifyOtp(number(3), messages[3].VAR1, signup), status(409));
    assert.equal((await pool.query("SELECT id FROM users WHERE phone=$1", [number(3)])).rowCount, 0);
    await auth.logout(first.sessionId);
    await assert.rejects(auth.authenticate(winner.token), status(401));
    await pool.query("UPDATE auth_sessions SET expires_at=now()-interval '1 minute' WHERE id=$1", [second.sessionId]);
    await assert.rejects(auth.refresh(second.refreshToken), status(401));
  });

test("staging rejects non-test phones before reserving or verifying a challenge", async () => {
  const { auth, data } = fixture({
    environment: "staging", provider: "staging-email", stagingTestPhone: number(1),
    otpDeliveryUrl: "https://trimtime-otp-relay.uzhavan-udhavi.workers.dev/", otpDeliveryToken: "fixture",
  });
  await assert.rejects(auth.requestOtp(number(2), "a"), status(403));
  await assert.rejects(auth.verifyOtp(number(2), "000000"), status(403));
  assert.equal(data.otpVerifications.length, 0);
});

test("unregistered sign-in proves possession without creating an account", async () => {
  const { auth, data, messages } = fixture();
  await auth.requestOtp(number(1), "a");
  await assert.rejects(auth.verifyOtp(number(1), messages[0].VAR1, { mode: "signin" }), status(409));
  assert.equal(data.users.length, 0);
  assert.equal(data.authSessions.length, 0);
});

const widgetClient = { tokenAuth: "fixture", captcha: "fixture" };
const testCode = "012345";
function widgetFixture(pool, identityResponse) {
  const issued = new Map();
  const { auth } = fixture({ pool, provider: "msg91-widget", browserWidget: false,
    fetchImplementation: async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith("/sendOtp")) {
      const id = crypto.randomUUID();
      issued.set(id, testCode);
      return Response.json({ type: "success", message: id });
    }
    if (url.endsWith("/verifyOtp")) {
      if (!issued.has(body.reqId) || issued.get(body.reqId) !== body.otp) return Response.json({ type: "error" });
      return Response.json({ type: "success", message: "test." + body.reqId + ".signature" });
    }
    return identityResponse(url, options);
  } });
  const request = auth.requestOtp;
  const verify = auth.verifyOtp;
  auth.requestOtp = (...args) => request(args[0], args[1], args[2], args[3], widgetClient);
  auth.verifyOtp = (phone, code, details, actor) => verify(phone, code ?? testCode,
    { tokenAuth: widgetClient.tokenAuth, ...details }, actor);
  return { auth, issued };
}

test("Widget requires PostgreSQL and cannot enable dev login", () => {
  assert.throws(() => fixture({ provider: "msg91-widget" }), /PostgreSQL/);
  assert.throws(() => fixture({ provider: "msg91-widget", pool: {}, devAuth: true }), /disabled/);
});

test("Widget verifies identity server-side, consumes once and preserves accounts across challenges",
  { skip: !url && "Disposable database required" }, async t => {
    assertDisposableTestDatabase(url);
    const pool = new pg.Pool({ connectionString: url });
    t.after(() => pool.end());
    const phone = number(81);
    const signup = { mode: "signup", termsAccepted: true, displayName: "Widget test", role: "super_admin" };
    let identity = number(82).slice(1);
    let calls = 0;
    const { auth } = widgetFixture(pool, async (endpoint, options) => {
      calls++;
      assert.equal(endpoint, "https://control.msg91.com/api/v5/widget/verifyAccessToken");
      assert.equal(JSON.parse(options.body).authkey, "fixture");
      assert.equal(options.redirect, "error");
      assert.ok(JSON.parse(options.body)["access-token"]);
      if (!identity) throw new Error("private provider failure");
      return Response.json({ type: "success", message: identity });
    });
    const challenge = await auth.requestOtp(phone, "test");
    assert.equal(calls, 0);
    assert.equal(challenge.widgetId, "366c7667786e363734323731");
    await assert.rejects(auth.requestOtp(phone, "test"), status(429));
    const proof = { ...signup, challengeId: challenge.challengeId };
    await assert.rejects(auth.verifyOtp(phone, "000000", signup), status(401));
    await assert.rejects(auth.verifyOtp(phone, null, proof), status(401));
    identity = null;
    await assert.rejects(auth.verifyOtp(phone, null, proof), status(503));
    assert.equal((await pool.query("SELECT 1 FROM users WHERE phone=$1", [phone])).rowCount, 0);
    identity = phone.slice(1);
    const attempts = await Promise.allSettled([1,2].map(() => auth.verifyOtp(phone, null, proof)));
    assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
    const first = attempts.find(a => a.status === "fulfilled").value;
    assert.equal(first.user.role, "customer");
    assert.equal(first.created, true);
    await pool.query("UPDATE otp_verifications SET created_at=now()-interval '1 minute' WHERE phone=$1", [phone]);
    const next = await auth.requestOtp(phone.slice(3), "test");
    proof.challengeId = next.challengeId;
    await assert.rejects(auth.verifyOtp(phone, null, { ...proof, widgetToken: "test.old.signature" }), status(401));
    const existing = await auth.verifyOtp(phone, null, proof);
    assert.equal(existing.user.id, first.user.id);
    assert.equal(existing.created, false);
    assert.equal((await auth.refresh(existing.refreshToken)).user.id, first.user.id);
  });

test("Email signup, verified-only sign-in, customer-only linking and replay prevention",
  { skip: !url && "Disposable database required" }, async t => {
    assertDisposableTestDatabase(url);
    const pool = new pg.Pool({ connectionString: url });
    t.after(() => pool.end());
    let identity;
    const { auth } = widgetFixture(pool, async () =>
      Response.json({ type: "success", message: identity }));
    const email = "recipient@example.invalid";
    const signup = { mode: "signup", termsAccepted: true, displayName: "Email user", role: "owner" };
    const proof = async (contact, actor) => ({
      challengeId: (await auth.requestOtp(contact, "email-test", undefined, actor)).challengeId,
    });
    await assert.rejects(auth.requestOtp("test@@example.invalid", "a"), status(400));
    const challenge = await proof("  Recipient@Example.invalid ");
    await assert.rejects(auth.requestOtp(email, "a"), status(429));
    identity = "other@example.invalid";
    await assert.rejects(auth.verifyOtp(email, null, { ...signup, ...challenge }), status(401));
    identity = number(89).slice(1);
    await assert.rejects(auth.verifyOtp(email, null, { ...signup, ...challenge }), status(401));
    identity = email.toUpperCase();
    const session = await auth.verifyOtp(email, null, { ...signup, ...challenge });
    const actor = await auth.authenticate(session.token);
    assert.equal(actor.role, "customer");
    assert.equal(actor.phone, null);
    assert.equal(actor.email, email);
    await assert.rejects(auth.verifyOtp(email, null, { ...signup, ...challenge }), status(401));
    await pool.query("UPDATE otp_verifications SET created_at=now()-interval '1 minute' WHERE id=$1", [challenge.challengeId]);
    const next = await proof(email);
    const again = await auth.verifyOtp(email, null, { ...next, mode: "signin" });
    assert.equal(again.user.id, actor.id);
    assert.equal(again.created, false);
    const phone = number(85);
    const mobile = await proof(phone, actor);
    identity = phone.slice(1);
    await assert.rejects(auth.verifyOtp(phone, null, { ...signup, ...mobile }), status(401));
    await assert.rejects(auth.verifyOtp(phone, null, mobile, { ...actor, id: crypto.randomUUID() }), status(401));
    const linked = await auth.verifyOtp(phone, null, mobile, actor);
    assert.equal(linked.phone, phone);
    assert.equal((await auth.authenticate(session.token)).phone, phone);
    assert.equal((await auth.refresh(again.refreshToken)).user.phone, phone);
    await assert.rejects(auth.requestOtp(number(86), "a", undefined, await auth.authenticate(session.token)), status(403));
    await pool.query("UPDATE otp_verifications SET created_at=now()-interval '1 minute' WHERE phone=$1", [phone]);
    const viaPhone = await auth.verifyOtp(phone, null, { ...await proof(phone), mode: "signin" });
    assert.equal(viaPhone.user.id, actor.id);
  });

test("Profile emails cannot grant access and occupied phones never merge accounts",
  { skip: !url && "Disposable database required" }, async t => {
    assertDisposableTestDatabase(url);
    const pool = new pg.Pool({ connectionString: url });
    t.after(() => pool.end());
    let identity = "admin@example.invalid";
    const { auth } = widgetFixture(pool, async () =>
      Response.json({ type: "success", message: identity }));
    const signup = { mode: "signup", termsAccepted: true, displayName: "Test" };
    const occupied = number(87);
    await pool.query("INSERT INTO users(id,phone,email,role) VALUES($1,$2,$3,'super_admin')",
      [crypto.randomUUID(), occupied.slice(3), identity.toUpperCase()]);
    async function verify(contact, actor) {
      const { challengeId } = await auth.requestOtp(contact, "test", undefined, actor);
      return auth.verifyOtp(contact, null, { ...signup, challengeId }, actor);
    }
    await assert.rejects(verify(identity), status(409));
    identity = "other@example.invalid";
    const session = await verify(identity);
    identity = occupied.slice(1);
    await assert.rejects(verify(occupied, await auth.authenticate(session.token)), status(409));
    assert.equal((await auth.authenticate(session.token)).phone, null);
  });

test("Widget challenge expires after five minutes independently of provider acceptance",
  { skip: !url && "Disposable database required" }, async t => {
    assertDisposableTestDatabase(url);
    const pool = new pg.Pool({ connectionString: url });
    t.after(() => pool.end());
    const phone = number(94);
    let calls = 0;
    const expire = id => pool.query("UPDATE otp_verifications SET expires_at=now()-interval '1 second' WHERE id=$1", [id]);
    let current;
    const { auth } = widgetFixture(pool, async () => {
      calls++;
      await expire(current); // Simulate expiry while the provider request is in flight.
      return Response.json({ type: "success", message: phone.slice(1) });
    });
    const proof = { mode: "signup", termsAccepted: true, displayName: "Expiry test" };
    current = (await auth.requestOtp(phone, "expiry")).challengeId;
    const { rows: [record] } = await pool.query(
      "SELECT extract(epoch from expires_at-created_at) AS seconds FROM otp_verifications WHERE id=$1", [current]);
    assert.ok(Math.abs(Number(record.seconds) - 300) < 2);
    await expire(current);
    await assert.rejects(auth.verifyOtp(phone, null, { ...proof, challengeId: current }), status(401));
    assert.equal(calls, 0);
    await pool.query("UPDATE otp_verifications SET created_at=now()-interval '6 minutes' WHERE id=$1", [current]);
    current = (await auth.requestOtp(phone, "expiry")).challengeId;
    await assert.rejects(auth.verifyOtp(phone, null, { ...proof, challengeId: current }), status(401));
    assert.equal(calls, 1);
    assert.equal((await pool.query("SELECT 1 FROM users WHERE phone=$1", [phone])).rowCount, 0);
  });

test("Fresh reservation rejects unused old code, injected reqId and previously unused bearer proof",
  { skip: !url && "Disposable database required" }, async t => {
    assertDisposableTestDatabase(url);
    const pool = new pg.Pool({ connectionString: url });
    t.after(() => pool.end());
    const phone = number(96);
    let checks = 0;
    const { auth, issued } = widgetFixture(pool, async () => {
      checks++;
      return Response.json({ type: "success", message: phone.slice(1) });
    });
    const first = await auth.requestOtp(phone, "freshness");
    const [oldId] = issued.keys();
    issued.set(oldId, "123456");
    await pool.query("UPDATE otp_verifications SET created_at=now()-interval '6 minutes',expires_at=now()-interval '1 minute' WHERE id=$1", [first.challengeId]);
    const next = await auth.requestOtp(phone, "freshness");
    const signup = { ...next, mode: "signup", termsAccepted: true, displayName: "Verification" };
    for (const extra of [{ widgetToken: "mock.unused.signature" }, { reqId: oldId }, {}, { tokenAuth: "other" }]) {
      await assert.rejects(auth.verifyOtp(phone, "123456", { ...signup, ...extra }), status(401));
    }
    assert.equal(checks, 0);
    assert.equal((await auth.verifyOtp(phone, testCode, signup)).created, true);
    assert.equal(checks, 1);
    await assert.rejects(auth.verifyOtp(phone, testCode, signup), status(401));
  });

test("Widget rejects missing CAPTCHA, repeated provider IDs and repeated server-issued proofs",
  { skip: !url && "Disposable database required" }, async t => {
    assertDisposableTestDatabase(url);
    const pool = new pg.Pool({ connectionString: url });
    t.after(() => pool.end());
    const phone = number(97);
    let sends = 0;
    const { auth } = fixture({ pool, provider: "msg91-widget", browserWidget: false, fetchImplementation: async endpoint => {
      if (endpoint.endsWith("/sendOtp")) {
        sends++;
        return Response.json({ type: "success", message: sends === 3 ? "request-new" : "request-first" });
      }
      return Response.json({ type: "success", message: endpoint.endsWith("/verifyOtp")
        ? "mock.repeated.signature" : phone.slice(1) });
    } });
    const request = client => auth.requestOtp(phone, "guard", undefined, undefined, client);
    await assert.rejects(request({ tokenAuth: widgetClient.tokenAuth }), status(400));
    assert.equal(sends, 0);
    const verify = challenge => auth.verifyOtp(phone, testCode, {
      mode: "signup", termsAccepted: true, displayName: "Test", tokenAuth: widgetClient.tokenAuth, challengeId: challenge.challengeId,
    });
    const age = () => pool.query("UPDATE otp_verifications SET created_at=now()-interval '1 minute' WHERE phone=$1", [phone]);
    const first = await verify(await request(widgetClient));
    await age();
    await assert.rejects(request(widgetClient), status(409));
    await age();
    await assert.rejects(verify(await request(widgetClient)), status(401));
    assert.equal((await pool.query("SELECT 1 FROM auth_sessions WHERE user_id=$1", [first.user.id])).rowCount, 1);
  });

for (const channel of ["mobile", "email"]) {
  test(`Public Widget ${channel} sign-in creates only customers and restores the same account`,
    { skip: !url && "Disposable database required" }, async t => {
      assertDisposableTestDatabase(url);
      const pool = new pg.Pool({ connectionString: url });
      t.after(() => pool.end());
      const mobile = channel === "mobile";
      const contact = mobile ? "+919" + crypto.randomInt(100000000, 1000000000)
        : "new+" + crypto.randomUUID() + "@example.invalid";
      const identity = mobile ? contact.slice(1) : contact;
      const { auth } = widgetFixture(pool, async () => Response.json({ type: "success", message: identity }));
      let id;
      for (const role of ["super_admin", "owner", "barber"]) {
        const input = id ? (mobile ? contact.slice(3) : contact.toUpperCase()) : contact;
        const { challengeId } = await auth.requestOtp(input, channel);
        const session = await auth.verifyOtp(input, null, { challengeId, mode: "signin", role });
        assert.equal(session.created, !id);
        id ??= session.user.id;
        assert.equal(session.user.id, id);
        assert.equal((await auth.authenticate(session.token)).role, "customer");
        await pool.query("UPDATE otp_verifications SET created_at=now()-interval '1 minute' WHERE id=$1", [challengeId]);
      }
      assert.equal((await pool.query("SELECT 1 FROM customer_profiles WHERE user_id=$1", [id])).rowCount, 1);
    });
}

test("Widget defaults to browser dispatch and refuses the old forwarded transport", async () => {
  const { auth } = fixture({ provider: "msg91-widget", pool: {} });
  await assert.rejects(auth.requestOtp(number(92), "sdk", undefined, undefined, widgetClient), status(503));
});

test("Browser exchange requires verified identity, expiry and atomic proof redemption",
  { skip: !url && "Disposable database required" }, async t => {
    assertDisposableTestDatabase(url);
    const pool = new pg.Pool({ connectionString: url });
    t.after(() => pool.end());
    for (const contact of [number(92), "sdk@example.invalid"]) {
      let calls = 0, identity = "wrong@example.invalid";
      const { auth } = fixture({ pool, provider: "msg91-widget",
        fetchImplementation: async (endpoint, options) => {
          calls++;
          assert.equal(endpoint, "https://control.msg91.com/api/v5/widget/verifyAccessToken");
          assert.equal(JSON.parse(options.body).authkey, "fixture");
          assert.ok(JSON.parse(options.body)["access-token"]);
          return Response.json({ type: "success", message: identity });
        } });
      let mode = "signup";
      const reserve = () => auth.requestOtp(contact, "sdk", undefined, undefined, { browserSdk: true, mode });
      let challenge = await reserve();
      assert.equal(calls, 0);
      await assert.rejects(reserve(), status(429));
      const now = Math.floor(Date.now()/1000);
      const token = claims => "test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + "." + crypto.randomUUID();
      const widgetToken = token({}); // actual MSG91 tokens can omit exp and iat
      const verify = extra => auth.verifyOtp(contact, null, { ...challenge,
        widgetToken, role: "owner", mode, termsAccepted: mode === "signup", displayName: "Test", ...extra });
      await assert.rejects(verify({ reqId: "supplied" }), status(401));
      await assert.rejects(verify({ exchangeKey: "0".repeat(64) }), status(401));
      assert.equal(calls, 0);
      await assert.rejects(verify(), status(401));
      identity = contact.replace(/^\+/, "");
      await assert.rejects(verify({widgetToken: token({exp:now-1})}), status(401));
      await assert.rejects(verify({widgetToken: token({exp:null})}), status(401));
      const outcomes = await Promise.allSettled([verify(), verify()]);
      assert.equal(outcomes.filter(o => o.status === "fulfilled").length, 1);
      const session = outcomes.find(o => o.status === "fulfilled").value;
      assert.equal(session.user.role, "customer");
      assert.equal((await auth.refresh(session.refreshToken)).user.id, session.user.id);
      await pool.query("UPDATE otp_verifications SET created_at=now()-interval '1 minute' WHERE id=$1", [challenge.challengeId]);
      mode = "signin";
      challenge = await reserve();
      await assert.rejects(verify(), status(401));
      const again = await verify({ widgetToken: token({ exp: now+300, iat: now }) });
      assert.equal(again.user.id, session.user.id);
      assert.equal(again.created, false);
    }
  });

test("isolated OTP mode fails closed for unsafe configuration", async () => {
  const { validateRuntimeConfig } = await import("../config.js");
  const env = { NODE_ENV:"development", TRIMTIME_STORAGE:"postgres", TRIMTIME_REAL_OTP:"false",
    DATABASE_URL:"postgres://127.0.0.1/trimtime_auth_photo_test", TRIMTIME_TEST_SECRET:crypto.randomUUID(), TRIMTIME_TEST_OTP:"123456" };
  assert.equal(validateRuntimeConfig(env).isolated,true);
  assert.equal(validateRuntimeConfig({NODE_ENV:"test"}).isolated,false);
  for(const bad of [{NODE_ENV:"staging"},{RENDER:"true"},{TRIMTIME_DEV_AUTH:"true"},
    {DATABASE_URL:"postgres://example.invalid/trimtime_auth_photo_test"},{DATABASE_URL:"postgres://127.0.0.1/live"},
    {DATABASE_URL:"postgres://127.0.0.1/contest"},
    {DATABASE_URL:env.DATABASE_URL+"?host=example.invalid"},{CORS_ORIGINS:"https://example.invalid"},
    {TRIMTIME_TEST_OTP:"abc"},{TRIMTIME_REAL_OTP:"other"},{TRIMTIME_REAL_OTP:"true"}]){
    assert.throws(()=>validateRuntimeConfig({...env,...bad}));
  }
});

test("isolated OTP enforces account intent and requires fresh challenges", {skip:!url}, async t=>{
  assertDisposableTestDatabase(url);
  const pool=new pg.Pool({connectionString:url});
  const contacts=[number(crypto.randomInt(100000000,1000000000)),`isolated-${crypto.randomUUID()}@example.invalid`];
  const challengeIds=new Set();
  t.after(async()=>{
    for(const contact of contacts){
      await pool.query(contact.includes("@")
        ?"DELETE FROM users WHERE email=$1"
        :"DELETE FROM users WHERE phone=$1",[contact]);
    }
    await pool.query("DELETE FROM otp_verifications WHERE id=ANY($1::uuid[])",[[...challengeIds]]);
    await pool.end();
  });
  const {auth}=fixture({pool,production:false,provider:"isolated-test",dailyLimit:1,testCode:"123456",fetchImplementation:()=>assert.fail()});
  for(const contact of contacts){
    let challenge;
    async function start(mode){
      challenge=await auth.requestOtp(contact,"local",undefined,undefined,{mode});
      challengeIds.add(challenge.challengeId);
      assert.equal(challenge.resendAfterSeconds,0);
    }
    const finish=(mode,code="123456")=>auth.verifyOtp(contact,code,{...challenge,displayName:"Fixture",mode,termsAccepted:mode==="signup",role:"super_admin"});
    await start("signin");
    await assert.rejects(finish("signup"),status(401));
    await assert.rejects(finish("signin"),status(409));
    await start("signup");
    await assert.rejects(finish("signup","000000"),status(401));
    const session=await finish("signup");
    assert.equal(session.user.role,"customer");
    await assert.rejects(finish("signup"),status(401));
    await start("signup");
    await assert.rejects(finish("signup"),status(409));
    await start("signin");
    assert.equal((await finish("signin")).user.id,session.user.id);
    await start("signin");
    await pool.query("UPDATE otp_verifications SET expires_at=now() WHERE id=$1",[challenge.challengeId]);
    await assert.rejects(finish("signin"));
  }
});
