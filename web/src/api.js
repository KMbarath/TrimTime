// Use the serving origin by default. A loopback URL in a LAN build
// would send requests (including bearer tokens) to the visitor's device.
const configuredApi = import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, "") || "";
const loopback = /^(localhost|127\.[0-9.]+|\[::1\])$/i;
const API = configuredApi && loopback.test(new URL(configuredApi, window.location.origin).hostname)
  && !loopback.test(window.location.hostname) ? "" : configuredApi;
const AUTH = import.meta.env.VITE_AUTH_SAME_ORIGIN === "true" ? "" : API;
export const API_BASE_URL = API;
let accessToken = null;
let currentUserId = null;
let refreshInFlight = null;
let generation = 0;
let workspaceMode = "customer";
const sessions = typeof BroadcastChannel === "function" ? new BroadcastChannel("trimtime-session") : null;

export function setWorkspaceMode(mode) {
  if (!["customer", "owner"].includes(mode)) throw new TypeError("Invalid workspace mode.");
  workspaceMode = mode;
}

function clearSession() {
  generation += 1;
  accessToken = null;
  currentUserId = null;
  window.dispatchEvent(new Event("trimtime:signed-out"));
}

export function endSession() {
  sessions?.postMessage({ type: "logout" });
  clearSession();
}

export function startSession(session) {
  generation += 1;
  accessToken = session.token;
  currentUserId = session.user.id;
  sessions?.postMessage({ type: "login" });
}

if (sessions) sessions.onmessage = ({ data }) => {
  if (data?.type === "logout") clearSession();
  if (data?.type === "login" && currentUserId) window.location.reload();
  // Only the short-lived bearer is shared in memory between already signed-in tabs.
  if (data?.type === "rotated" && currentUserId && data.userId === currentUserId) {
    accessToken = data.token;
  }
};

async function parseResponse(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  let result = null;
  if (text) {
    try { result = JSON.parse(text); }
    catch {
      if (response.ok) throw new Error("The API returned an unreadable response.");
    }
  }
  if (!response.ok) {
    const error = new Error(result?.error || "The service is temporarily unavailable. Please try again.");
    error.status = response.status;
    if ([400,409].includes(response.status)) error.nextStep = result?.nextStep;
    throw error;
  }
  return result;
}

async function send(url, options) {
  try {
    return await fetch(url, { credentials: "include", ...options });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("Unable to connect. Check your connection and try again.");
  }
}

async function rotate(expectedGeneration) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (expectedGeneration !== generation) throw new Error("Session changed.");
    const response = await send(`${AUTH}/api/auth/refresh`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ coordinated: true }),
      signal: AbortSignal.timeout?.(30000),
    });
    if (response.status === 409 && attempt < 2) {
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      continue;
    }
    const session = await parseResponse(response);
    if (expectedGeneration !== generation) throw new Error("Session changed.");
    if (!session?.token || !session.user?.id) throw new Error("Invalid session response.");
    if (currentUserId && currentUserId !== session.user.id) {
      throw Object.assign(new Error("Account changed."), { status: 401 });
    }
    accessToken = session.token;
    currentUserId = session.user.id;
    sessions?.postMessage({ type: "rotated", userId: currentUserId, token: accessToken });
    return session;
  }
}

export function refreshSession() {
  if (!refreshInFlight) {
    const expected = generation;
    const run = () => rotate(expected);
    const operation = navigator.locks ? navigator.locks.request("trimtime-refresh", run) : run();
    refreshInFlight = operation.catch(error => {
      if (expected === generation && error.status === 401) clearSession();
      throw error;
    }).finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}

export async function request(path, options = {}, retry = true) {
  const { headers: requestHeaders, ...fetchOptions } = options;
  const authPost = path.startsWith("/api/auth/") && options.method === "POST";
  const token = accessToken;
  const expected = generation;
  const response = await send(`${authPost ? AUTH : API}${path}`, {
    ...fetchOptions,
    headers: {
      "Content-Type": "application/json",
      "X-TrimTime-Workspace": workspaceMode,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(requestHeaders || {})
    }
  });
  if (response.status === 401 && retry && token && (!authPost || path === "/api/auth/logout" || path.endsWith("-mobile"))) {
    if (token === accessToken) await refreshSession();
    if (expected !== generation || !accessToken) throw new Error("Session changed.");
    return request(path, options, false);
  }
  if(response.ok && response.headers.get("content-type")?.startsWith("image/")) return response.blob();
  return parseResponse(response);
}
