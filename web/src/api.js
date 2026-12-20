const API = import.meta.env.VITE_API_URL || "http://localhost:3001";
export const API_BASE_URL = API;
let accessToken = null;
let refreshInFlight = null;

export function setAccessToken(token) {
  accessToken = token || null;
}

async function parseResponse(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  let result = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      if (response.ok) throw new Error("The API returned an unreadable response.");
    }
  }
  if (!response.ok) {
    throw new Error(result?.error || `Request failed (${response.status}).`);
  }
  return result;
}

export async function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = fetch(`${API}/api/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" }
    })
      .then(async (response) => {
        const session = await parseResponse(response);
        setAccessToken(session.token);
        return session;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

export async function request(path, options = {}, retry = true) {
  const { headers: requestHeaders, ...fetchOptions } = options;
  const response = await fetch(`${API}${path}`, {
    ...fetchOptions,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(requestHeaders || {})
    }
  });
  if (response.status === 401 && retry && accessToken && !path.startsWith("/api/auth/")) {
    try {
      await refreshSession();
    } catch {
      setAccessToken(null);
      throw new Error("Your session has expired. Sign in again.");
    }
    return request(path, options, false);
  }
  return parseResponse(response);
}
