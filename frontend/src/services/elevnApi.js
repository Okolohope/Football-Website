import { COACH_API_BASE, GO_API_BASE } from "./apiBase";

const GO_BASE = GO_API_BASE;
const COACH_BASE = COACH_API_BASE;

async function apiFetch(base, path, getToken, options = {}) {
  const token = await getToken();
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.error || "Request failed");
  return data;
}

export const coachApi = {
  get: (path, getToken) => apiFetch(COACH_BASE, path, getToken),
  post: (path, body, getToken, headers) =>
    apiFetch(COACH_BASE, path, getToken, {
      method: "POST",
      body: JSON.stringify(body),
      headers,
    }),
  put: (path, body, getToken) =>
    apiFetch(COACH_BASE, path, getToken, { method: "PUT", body: JSON.stringify(body) }),
  patch: (path, body, getToken) =>
    apiFetch(COACH_BASE, path, getToken, { method: "PATCH", body: JSON.stringify(body) }),
  delete: (path, getToken) =>
    apiFetch(COACH_BASE, path, getToken, { method: "DELETE" }),
};

export const playerApi = {
  get: (path, getToken) => apiFetch(GO_BASE, path, getToken),
  post: (path, body, getToken) =>
    apiFetch(GO_BASE, path, getToken, { method: "POST", body: JSON.stringify(body) }),
  patch: (path, body, getToken) =>
    apiFetch(GO_BASE, path, getToken, { method: "PATCH", body: JSON.stringify(body) }),
};