import axios from "axios";
import { storage } from "./storage";

// This call must never pass through the 401 retry interceptor
// below (or it would recurse into itself), and it needs withCredentials
// to send the httpOnly refresh cookie.
const refreshClient = axios.create({
  baseURL: import.meta.env.VITE_BACKEND_URL,
  withCredentials: true,
});

let refreshPromise: Promise<string | null> | null = null;

async function performRefresh(): Promise<string | null> {
  try {
    const { data } = await refreshClient.post<{ token: string }>(
      "/api/auth/refresh",
    );
    storage.setToken(data.token);
    return data.token;
  } catch (error) {
    // Expired, revoked, or reuse-detected all come back as 401/403 from this endpoint.
    const status = axios.isAxiosError(error)
      ? error.response?.status
      : undefined;
    const isPermanentRejection = status === 401 || status === 403;

    if (isPermanentRejection) {
      storage.setToken(null);
    }

    return null;
  }
}

/**
 * Fetches a new access token using the httpOnly refresh cookie, and caches
 * the in-flight request so concurrent callers (the axios 401 interceptor,
 * the Hocuspocus token getter, app bootstrap on load) all share one
 * network call instead of racing. That race matters beyond efficiency:
 * the refresh token rotates and is single-use, so two parallel refresh
 * calls would make the second one look like token reuse and lock the
 * session out.
 */
export function refreshAccessToken(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = performRefresh().finally(() => {
      refreshPromise = null;
    });
  }

  return refreshPromise;
}
