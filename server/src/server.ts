import "./loadEnv.js";
import app from "./app.js";
import type { AddressInfo } from "net";
import { collaborationServer } from "./websocket/collaboration.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { startRefreshTokenCleanup } from "./jobs/cleanupRefreshTokens.js";
import { closeBrowser } from "./lib/browser.js";
import { prisma } from "./config/db.js";
import { redis } from "./config/redis.js";

const server = app.listen(env.PORT, () => {
  const addressInfo = server.address() as AddressInfo;

  const host =
    addressInfo.address === "::" || addressInfo.address === "0.0.0.0"
      ? "localhost"
      : addressInfo.address;

  logger.info(`Node Server is running on http://${host}:${addressInfo.port}`);

  // Start the collaboration server for WebSocket connections
  collaborationServer.listen();

  // Daily prune of dead refresh token rows
  startRefreshTokenCleanup();
});

let isShuttingDown = false;

async function shutdown(signal: string) {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  logger.info({ signal }, "Shutting down gracefully...");

  const forceExitTimer = setTimeout(() => {
    logger.error("Forced exit after shutdown timeout");
    process.exit(1);
  }, 10_000);

  forceExitTimer.unref();

  try {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    logger.error({ err }, "Failed to close HTTP server");
  }

  await Promise.allSettled([
    collaborationServer.destroy().catch((err) => {
      logger.error({ err }, "Failed to destroy collaboration server");
    }),
    closeBrowser().catch((err) => {
      logger.error({ err }, "Failed to close Playwright browser");
    }),
  ]);

  await Promise.allSettled([
    redis.quit().catch((err) => {
      logger.error({ err }, "Failed to close Redis connection");
      redis.disconnect();
    }),
    prisma.$disconnect().catch((err) => {
      logger.error({ err }, "Failed to disconnect Prisma");
    }),
  ]);

  clearTimeout(forceExitTimer);
  logger.info("Graceful shutdown complete");
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
