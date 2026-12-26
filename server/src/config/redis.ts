import { Redis } from "ioredis";
import { env } from "./env.js";
import { logger } from "./logger.js";

export interface RedisConnectionOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  tls?: Record<string, never>;
}

export function getRedisConnectionOptions(): RedisConnectionOptions {
  if (env.REDIS_URL) {
    const parsed = new URL(env.REDIS_URL);
    const useTls = env.REDIS_TLS ?? parsed.protocol === "rediss:";

    return {
      host: parsed.hostname,
      port: Number(parsed.port || (useTls ? 6380 : 6379)),
      ...(parsed.username
        ? { username: decodeURIComponent(parsed.username) }
        : {}),
      ...(parsed.password
        ? { password: decodeURIComponent(parsed.password) }
        : {}),
      ...(useTls ? { tls: {} } : {}),
    };
  }

  return {
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {}),
    ...(env.REDIS_TLS ? { tls: {} } : {}),
  };
}

const sharedOptions = {
  lazyConnect: true,
  retryStrategy: (times: number) => Math.min(times * 500, 3000),
  maxRetriesPerRequest: 1,
};

export const redis = env.REDIS_URL
  ? new Redis(env.REDIS_URL, {
      ...(env.REDIS_TLS ? { tls: {} } : {}),
      ...sharedOptions,
    })
  : new Redis({
      ...getRedisConnectionOptions(),
      ...sharedOptions,
    });

redis.on("connect", () => logger.info("Connected to Redis successfully"));
redis.on("error", (err) => logger.error({ err }, "Redis error"));
