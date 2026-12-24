const API_BASE = (import.meta.env.VITE_API_URL || "http://localhost:8000").replace(/\/$/, "");
let accessToken = null;
let refreshInFlight = null;

export async function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = fetch(`${API_BASE}/api/auth/refresh`, {
      method: "POST",
      credentials: "include"
    }).then(async (response) => {
      if (!response.ok) {
        accessToken = null;
        return null;
      }
      const result = await response.json();
      accessToken = result.access_token;
      return result;
    }).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export async function api(path, options = {}) {
  const { skipRefresh = false, ...requestOptions } = options;
  const isAuthFlow = path === "/auth/request-otp" || path === "/auth/verify-otp";
  if (!accessToken && !skipRefresh && !isAuthFlow) await refreshSession();

  const makeRequest = () => {
    const headers = new Headers(requestOptions.headers || {});
    if (requestOptions.body && !(requestOptions.body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
    }
    if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
    return fetch(`${API_BASE}/api${path}`, {
      ...requestOptions,
      headers,
      credentials: "include"
    });
  };

  let response = await makeRequest();
  if (response.status === 401 && accessToken && !isAuthFlow) {
    const refreshed = await refreshSession();
    if (refreshed) response = await makeRequest();
  }

  if (response.status === 204) return null;
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = result.detail;
    const message = Array.isArray(detail)
      ? detail.map((item) => item.msg).join(" ")
      : detail || "Something went wrong. Please try again.";
    throw new Error(message);
  }
  if (result.access_token) accessToken = result.access_token;
  return result;
}

export function formatRupees(value) {
  const numeric = Number(value || 0);
  return `₹${new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: Number.isInteger(numeric) ? 0 : 1,
    maximumFractionDigits: 1
  }).format(numeric)}`;
}

export function localToday() {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

export function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric"
  }).format(new Date(`${value}T00:00:00`));
}
