import test from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../../functions/api/auth/[action].js";

const env = {
  AUTH_API_ORIGIN: "https://example-api.invalid",
  AUTH_WEB_ORIGIN: "https://app.invalid",
  AUTH_PROXY_SECRET: "test-only",
};

function proxy(action, headers = {}, method = "POST") {
  return onRequest({ env, params: { action }, request: new Request(env.AUTH_WEB_ORIGIN + "/api/auth/" + action, {
    method,
    headers: { origin: env.AUTH_WEB_ORIGIN, "content-type": "application/json", "cf-connecting-ip": "192.0.2.3", ...headers },
  }) });
}

test("Pages limits routes, origin, request type and credential forwarding", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, ...options });
    return Response.json({}, { headers: { "set-cookie": "trimtime_refresh=fixture; Secure; HttpOnly; SameSite=Strict; Path=/api/auth" } });
  });
  assert.equal((await proxy("dev-login")).status, 404);
  assert.equal((await proxy("refresh", {}, "GET")).status, 404);
  assert.equal((await proxy("request-otp", { origin: "https://wrong.invalid" })).status, 403);
  assert.equal((await proxy("refresh", { "content-type": "text/plain" })).status, 403);
  assert.equal(calls.length, 0);
  const response = await proxy("refresh", {
    cookie: "other=private; trimtime_refresh=fixture",
    "x-trimtime-client-ip": "192.0.2.4", authorization: "discard",
  });
  assert.equal(calls[0].url, env.AUTH_API_ORIGIN + "/api/auth/refresh");
  assert.equal(calls[0].headers.get("x-trimtime-client-ip"), "192.0.2.3");
  assert.equal(calls[0].headers.get("cookie"), "trimtime_refresh=fixture");
  assert.equal(calls[0].headers.has("authorization"), false);
  assert.equal(calls[0].redirect, "manual");
  assert.equal("cache" in calls[0], false);
  assert.match(calls[0].headers.get("cache-control"), /no-store/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("set-cookie"), /Secure; HttpOnly; SameSite=Strict/);
});

test("Pages forwards bearer credentials only to authenticated mobile linking actions and logout", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    calls.push(options.headers);
    return Response.json({});
  });
  for (const action of ["request-mobile", "verify-mobile", "request-otp", "verify-otp"]) {
    await proxy(action, { authorization: "Bearer fixture", cookie: "unrelated=fixture" });
  }
  assert.deepEqual(calls.map(h => h.has("authorization")), [true, true, false, false]);
  assert.ok(calls.every(h => !h.has("cookie")));
});

test("new visitors get a local 401 without contacting Render, after origin checks", async t => {
  const fetchMock = t.mock.method(globalThis, "fetch", () => assert.fail());
  for (const cookie of ["", "unrelated=fixture", "trimtime_refresh="]) {
    const response = await proxy("refresh", { cookie });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.has("set-cookie"), false);
  }
  assert.equal((await proxy("refresh", { origin: "https://wrong.invalid" })).status, 403);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("Pages rejects redirects without forwarding credentials or exposing responses", async t => {
  for (const status of [301, 302, 303, 307, 308]) {
    const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "private" }, {
      status, headers: { location: "https://elsewhere.invalid", "set-cookie": "trimtime_refresh=discard" },
    }));
    const result = await proxy("request-otp");
    assert.equal(mock.mock.callCount(), 1);
    assert.equal(mock.mock.calls[0].arguments[1].redirect, "manual");
    assert.equal(result.status, 503);
    assert.equal(result.headers.has("location"), false);
    assert.equal(result.headers.has("set-cookie"), false);
    assert.equal((await result.text()).includes("private"), false);
    mock.mock.restore();
  }
});

test("refresh preserves expired, forbidden, rotation and outage distinctions", async t => {
  const headers = { cookie: "trimtime_refresh=fixture" };
  for (const status of [401, 403, 409, 503]) {
    const mock = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "fixture" }, { status }));
    assert.equal((await proxy("refresh", headers)).status, status);
    mock.mock.restore();
  }
  for (const failure of [async () => new Response("<html>unavailable</html>"), async () => { throw new Error("offline"); }]) {
    const mock = t.mock.method(globalThis, "fetch", failure);
    assert.equal((await proxy("refresh", headers)).status, 503);
    mock.mock.restore();
  }
});

test("proxy records only safe status, timing and generated trace metadata", async t => {
  const logs = [];
  t.mock.method(console, "log", (...args) => logs.push(args));
  let respond, trace;
  t.mock.method(globalThis, "fetch", async (_, { headers }) => {
    trace = headers.get("x-trimtime-trace");
    return respond();
  });
  for (const [reason, code, upstream, fn] of [
    ["upstream_non_json", 503, 502, () => new Response("private", { status: 502 })],
    ["upstream_redirect", 503, 302, () => new Response(null, { status: 302 })],
    ["upstream_http", 503, 503, () => Response.json({ error: "private" }, { status: 503 })],
    ["upstream_ok", 200, 200, () => Response.json({ token: "private" })],
    ["fetch_type_error", 503, undefined, () => { throw new TypeError("private"); }],
    ["fetch_timeout", 503, undefined, () => { throw new DOMException("private", "TimeoutError"); }],
    ["fetch_aborted", 503, undefined, () => { throw new DOMException("private", "AbortError"); }],
    ["fetch_exception", 503, undefined, () => { throw { name: "private" }; }],
  ]) {
    respond = fn;
    const result = await proxy("request-otp", { "x-trimtime-trace": "private", cookie: "private" });
    assert.equal(result.status, code);
    assert.match(trace, /^[a-f0-9-]{36}$/);
    assert.equal(result.headers.get("x-trimtime-trace"), trace);
    const { durationMs } = logs.at(-1)[1];
    assert.ok(Number.isFinite(durationMs) && durationMs >= 0);
    assert.deepEqual(logs.at(-1), ["auth_proxy", { id: trace, action: "request-otp",
      reason, status: code, upstreamStatus: upstream, durationMs }]);
  }
  assert.equal(new Set(logs.map(([, entry]) => entry.id)).size, 8);
});

test("proxy distinguishes missing settings and IP without logging input", async t => {
  const logs = [];
  t.mock.method(console, "log", (...args) => logs.push(args));
  const mock = t.mock.method(globalThis, "fetch", () => assert.fail());
  for (const [reason, config] of [
    ["missing_web_origin", { AUTH_WEB_ORIGIN: "" }],
    ["missing_proxy_secret", { AUTH_PROXY_SECRET: "" }],
    ["missing_api_origin", { AUTH_API_ORIGIN: "" }],
    ["invalid_api_origin", { AUTH_API_ORIGIN: "https://private.invalid/path" }],
    ["missing_client_ip", {}],
  ]) {
    const request = new Request(env.AUTH_WEB_ORIGIN, { method: "POST", body: "private",
      headers: { origin: env.AUTH_WEB_ORIGIN, "content-type": "application/json",
        "cf-connecting-ip": reason === "missing_client_ip" ? "" : "192.0.2.3" } });
    const result = await onRequest({ request, params: { action: "request-otp" }, env: { ...env, ...config } });
    assert.equal(result.status, reason === "missing_web_origin" ? 403 : 503);
    assert.equal(logs.at(-1)[1].reason, reason);
  }
  assert.equal(mock.mock.callCount(), 0);
  assert.doesNotMatch(JSON.stringify(logs), /private|test-only|192\.0\.2\.3/);
});
