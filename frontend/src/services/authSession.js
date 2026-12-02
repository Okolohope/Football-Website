import { GO_API_BASE } from "./apiBase";

function getAccountApiUrl() {
  if (!GO_API_BASE && import.meta.env.PROD) {
    throw new Error("Account service URL is missing. Set VITE_API_URL to your deployed Go API URL and rebuild the frontend.");
  }

  if (import.meta.env.PROD) {
    let hostname;
    try {
      hostname = new URL(GO_API_BASE).hostname;
    } catch {
      throw new Error("VITE_API_URL must be an absolute URL for the deployed Go API.");
    }
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "0.0.0.0") {
      throw new Error("This production build points to localhost. Set VITE_API_URL to the public Go API URL and rebuild.");
    }
  }

  return GO_API_BASE;
}

async function requestSession(path, token, method = "GET", body) {
  if (!token) {
    throw new Error("Your session has expired. Please sign in again.");
  }

  const apiUrl = getAccountApiUrl();
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    const detail = error instanceof Error ? ` (${error.message})` : "";
    throw new Error(
      `Could not reach the account service${apiUrl ? ` at ${apiUrl}` : ""}. Check the Go API availability and Vite proxy settings.${detail}`,
      { cause: error }
    );
  }

  if (!response.ok) {
    const message = (await response.text()).trim();
    const error = new Error(message || "Your account status could not be loaded.");
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export function syncAuthSession(token, fallback = {}) {
  return requestSession("/api/auth/sync", token, "POST", fallback);
}

export function getAuthSessionState(token) {
  return requestSession("/api/auth/session-state", token);
}

export async function lookupPreRegisteredPlayer(playerUuid) {
  const apiUrl = getAccountApiUrl();
  let response;
  try {
    response = await fetch(
      `${apiUrl}/api/player/pre-registration/${encodeURIComponent(playerUuid)}`,
    );
  } catch (error) {
    const detail = error instanceof Error ? ` (${error.message})` : "";
    throw new Error(
      `Could not reach the account service${apiUrl ? ` at ${apiUrl}` : ""}. Check the Go API availability and Vite proxy settings.${detail}`,
      { cause: error },
    );
  }
  if (!response.ok) {
    const message = (await response.text()).trim();
    throw new Error(message || "That ELE UUID is not available for signup.");
  }
  return response.json();
}
