import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { storage } from "./storage";
import { refreshAccessToken } from "./authSession";

type RetriableRequestConfig = InternalAxiosRequestConfig & {
  _retry?: boolean;
};

const SKIP_REFRESH_RETRY = [
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/refresh",
];

export const api = axios.create({
  baseURL: import.meta.env.VITE_BACKEND_URL,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

// Request interceptor to add auth token to headers
api.interceptors.request.use((config) => {
  const token = storage.getToken();

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
});

// Response interceptor to handle errors globally
api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError<{ message?: string }>) => {
    const originalRequest = error.config as RetriableRequestConfig | undefined;

    const isAuthEndpoint = SKIP_REFRESH_RETRY.some((path) =>
      originalRequest?.url?.includes(path),
    );

    if (
      error.response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !isAuthEndpoint
    ) {
      originalRequest._retry = true;

      const newToken = await refreshAccessToken();

      if (newToken) {
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return api(originalRequest);
      }
    }

    if (error.response) {
      const message =
        error.response.data?.message ?? `API Error: ${error.response.status}`;

      const err = new Error(message) as Error & { status: number };
      err.status = error.response.status;

      return Promise.reject(err);
    }

    return Promise.reject(new Error("Network error"));
  },
);
