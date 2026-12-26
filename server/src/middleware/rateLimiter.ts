import rateLimit, {
  ipKeyGenerator,
  type RateLimitRequestHandler,
} from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { redis } from "../config/redis.js";
import { RateLimitError } from "../error.js";
import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import type { AuthRequest } from "./auth.js";

const makeStore = (prefix: string) => {
  return new RedisStore({
    prefix,
    sendCommand: (command: string, ...args: string[]) => {
      return redis.call(command, ...args) as unknown as Promise<any>;
    },
  });
};

// Wrapper to bypass rate limiting when redis is down
const withRedisGuard =
  (limiter: RateLimitRequestHandler): RequestHandler =>
  (req, res, next) => {
    if (redis.status !== "ready") {
      return next();
    }

    limiter(req, res, next);
  };

// Generate a key for rate limiting based on user ID or IP address
const userOrIpKeyGenerator = (req: AuthRequest): string => {
  if (req.userId) {
    return req.userId;
  }

  const ip = req.ip ?? req.socket.remoteAddress ?? "anonymous";
  return ipKeyGenerator(ip);
};

const authWindowMs =
  env.NODE_ENV === "production" ? 10 * 60 * 1000 : 5 * 60 * 1000;

const authLimit = (production: number, development: number) =>
  env.NODE_ENV === "production" ? production : development;

const createAuthLimiter = (
  prefix: string,
  productionMax: number,
  developmentMax: number,
  message: string,
) =>
  withRedisGuard(
    rateLimit({
      windowMs: authWindowMs,
      max: authLimit(productionMax, developmentMax),
      store: makeStore(prefix),
      passOnStoreError: true,
      handler: (_req, _res, next) => {
        next(new RateLimitError(message));
      },
      standardHeaders: true,
      legacyHeaders: false,
      validate: { forwardedHeader: false },
    }),
  );

export const registerLimiter = createAuthLimiter(
  "rl:auth:register:",
  5,
  50,
  "Too many registration attempts, please try again later",
);

export const loginLimiter = createAuthLimiter(
  "rl:auth:login:",
  10,
  50,
  "Too many login attempts, please try again later",
);

export const loginAccountLimiter = withRedisGuard(
  rateLimit({
    windowMs: authWindowMs,
    max: authLimit(10, 50),
    store: makeStore("rl:auth:login-account:"),
    keyGenerator: (req) =>
      String(req.body?.identifier ?? "")
        .trim()
        .toLowerCase(),
    skipSuccessfulRequests: true,
    passOnStoreError: true,
    handler: (_req, _res, next) => {
      next(
        new RateLimitError("Too many login attempts, please try again later"),
      );
    },
    standardHeaders: true,
    legacyHeaders: false,
    validate: { forwardedHeader: false },
  }),
);

export const refreshLimiter = createAuthLimiter(
  "rl:auth:refresh:",
  30,
  50,
  "Too many refresh attempts, please try again later",
);

export const aiLimiter = withRedisGuard(
  rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 20,
    store: makeStore("rl:ai:"),
    keyGenerator: userOrIpKeyGenerator,
    passOnStoreError: true,
    handler: (_req, _res, next) => {
      next(new RateLimitError("Too many AI requests, slow down"));
    },
    standardHeaders: true,
    legacyHeaders: false,
    validate: { forwardedHeader: false },
  }),
);

export const searchLimiter = withRedisGuard(
  rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 20,
    store: makeStore("rl:search:"),
    keyGenerator: userOrIpKeyGenerator,
    passOnStoreError: true,
    handler: (_req, _res, next) => {
      next(new RateLimitError("Too many search requests, slow down"));
    },
    standardHeaders: true,
    legacyHeaders: false,
    validate: { forwardedHeader: false },
  }),
);

export const exportLimiter = withRedisGuard(
  rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 6,
    store: makeStore("rl:export:"),
    keyGenerator: userOrIpKeyGenerator,
    passOnStoreError: true,
    handler: (_req, _res, next) => {
      next(new RateLimitError("Too many export requests, slow down"));
    },
    standardHeaders: true,
    legacyHeaders: false,
    validate: { forwardedHeader: false },
  }),
);
