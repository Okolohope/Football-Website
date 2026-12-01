const isDevTunnel = import.meta.env.DEV
  && typeof window !== "undefined"
  && window.location.hostname.toLowerCase().endsWith(".devtunnels.ms");

function normalizeBase(value) {
  return value?.trim().replace(/\/+$/, "") || "";
}

export const GO_API_BASE = isDevTunnel
  ? "/__go_api"
  : normalizeBase(import.meta.env.VITE_API_URL)
    || (import.meta.env.DEV ? "http://localhost:8080" : "");

export const COACH_API_BASE = isDevTunnel
  ? "/__coach_api"
  : normalizeBase(import.meta.env.VITE_COACH_API_URL)
    || (import.meta.env.DEV ? "http://localhost:8000" : "");
