// Only authentication POSTs pass through Pages. Keep business API traffic on Render.
const actions = new Set(["admin-login","admin-verify","admin-recover","login", "setup-password", "reset-password", "change-password", "request-otp", "verify-otp", "request-mobile", "verify-mobile", "request-email", "verify-email", "refresh", "logout"]);

export async function onRequest({ request, params, env }) {
  const { action } = params;
  const id = crypto.randomUUID();
  const responseHeaders = { "cache-control": "no-store", "x-trimtime-trace": id };
  let started, upstreamStatus, durationMs;
  function record(reason, status) {
    // Only fixed labels and locally generated metadata. Never serialize request or exception objects.
    console.log("auth_proxy", { id, action: actions.has(action) ? action : "unknown", reason,
      status, upstreamStatus, durationMs });
  }
  function reply(status, error, reason) {
    if (reason) record(reason, status);
    return Response.json({ error }, { status, headers: responseHeaders });
  }
  const unavailable = reason => reply(503, "Authentication is temporarily unavailable.", reason);
  if (!actions.has(action) || request.method !== "POST") return reply(404, "Not found", "invalid_route");
  const origin = new URL(request.url).origin;
  if (origin !== env.AUTH_WEB_ORIGIN || request.headers.get("origin") !== origin ||
      !/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")) {
    return reply(403, "Origin or request type not allowed.", !env.AUTH_WEB_ORIGIN ? "missing_web_origin" :
      origin !== env.AUTH_WEB_ORIGIN || request.headers.get("origin") !== origin ? "invalid_origin" : "invalid_content_type");
  }
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return unavailable("missing_client_ip");
  if (!env.AUTH_PROXY_SECRET) return unavailable("missing_proxy_secret");
  if (!env.AUTH_API_ORIGIN) return unavailable("missing_api_origin");
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(env.AUTH_API_ORIGIN) || !URL.canParse(env.AUTH_API_ORIGIN)) {
    return unavailable("invalid_api_origin");
  }
  try {
    const headers = new Headers({
      "content-type": "application/json",
      "cache-control": "no-store, no-cache",
      pragma: "no-cache",
      "x-trimtime-trace": id,
      "x-trimtime-client-ip": ip,
      "x-trimtime-proxy": env.AUTH_PROXY_SECRET,
      origin,
    });
    if (action === "refresh" || action === "logout") {
      const cookie = request.headers.get("cookie")?.split(";").map(x => x.trim())
        .find(x => /^trimtime_refresh=[A-Za-z0-9_-]+$/.test(x));
      // A new browser has no session to rotate. Never treat an upstream failure as a logout.
      if (!cookie && action === "refresh") return reply(401, "Refresh session is invalid");
      if (cookie) headers.set("cookie", cookie);
    }
    if (["change-password", "logout", "request-mobile", "verify-mobile", "request-email", "verify-email"].includes(action) && request.headers.has("authorization")) {
      headers.set("authorization", request.headers.get("authorization"));
    }
    // Older Workers reject redirect: error and RequestInit.cache before sending.
    // Never follow a redirect carrying the proxy proof, OTP or session cookie.
    started = Date.now();
    const result = await fetch(`${env.AUTH_API_ORIGIN}/api/auth/${action}`, {
      method: "POST", headers, body: request.body, redirect: "manual",
    });
    durationMs = Date.now() - started;
    upstreamStatus = result.status;
    if (result.status >= 300 && result.status < 400) {
      return unavailable("upstream_redirect");
    }
    const output = new Headers({ ...responseHeaders, "content-type": "application/json" });
    const cookie = result.headers.get("set-cookie");
    if (cookie?.startsWith("trimtime_refresh=")) output.set("set-cookie", cookie);
    if (result.status !== 204 && !result.headers.get("content-type")?.includes("application/json")) {
      return unavailable("upstream_non_json");
    }
    const response = new Response(result.body, { status: result.status, headers: output });
    record(result.ok ? "upstream_ok" : "upstream_http", result.status);
    return response;
  } catch (error) {
    if (started === undefined) return unavailable("request_setup");
    if (upstreamStatus !== undefined) return unavailable("response_setup");
    durationMs = Date.now() - started;
    if (error?.name === "AbortError") return unavailable("fetch_aborted");
    if (error?.name === "TimeoutError") return unavailable("fetch_timeout");
    return unavailable(error instanceof TypeError ? "fetch_type_error" : "fetch_exception");
  }
}
