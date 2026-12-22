// Only authentication POSTs pass through Pages. Keep business API traffic on Render.
const actions = new Set(["request-otp", "verify-otp", "request-mobile", "verify-mobile", "refresh", "logout"]);

export async function onRequest({ request, params, env }) {
  const reply = (status, error) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
  const { action } = params;
  if (!actions.has(action) || request.method !== "POST") return reply(404, "Not found");
  const origin = new URL(request.url).origin;
  if (origin !== env.AUTH_WEB_ORIGIN || request.headers.get("origin") !== origin ||
      !/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")) {
    return reply(403, "Origin or request type not allowed.");
  }
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || !env.AUTH_PROXY_SECRET || !/^https:\/\/[a-z0-9.-]+$/i.test(env.AUTH_API_ORIGIN || "")) {
    return reply(503, "Authentication is temporarily unavailable.");
  }
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store, no-cache",
    pragma: "no-cache",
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
  if (["logout", "request-mobile", "verify-mobile"].includes(action) && request.headers.has("authorization")) {
    headers.set("authorization", request.headers.get("authorization"));
  }
  try {
    // Older Workers reject redirect: error and RequestInit.cache before sending.
    // Never follow a redirect carrying the proxy proof, OTP or session cookie.
    const result = await fetch(`${env.AUTH_API_ORIGIN}/api/auth/${action}`, {
      method: "POST", headers, body: request.body, redirect: "manual",
    });
    if (result.status >= 300 && result.status < 400) {
      return reply(503, "Authentication is temporarily unavailable.");
    }
    const output = new Headers({ "cache-control": "no-store", "content-type": "application/json" });
    const cookie = result.headers.get("set-cookie");
    if (cookie?.startsWith("trimtime_refresh=")) output.set("set-cookie", cookie);
    if (result.status !== 204 && !result.headers.get("content-type")?.includes("application/json")) {
      return reply(503, "Authentication is temporarily unavailable.");
    }
    return new Response(result.body, { status: result.status, headers: output });
  } catch {
    return reply(503, "Authentication is temporarily unavailable.");
  }
}
