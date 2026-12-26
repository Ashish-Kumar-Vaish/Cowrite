import cron from "node-cron";
import { authService } from "../modules/auth/auth.service.js";
import { logger } from "../config/logger.js";

async function runCleanup() {
  try {
    const count = await authService.cleanupExpiredRefreshTokens();

    logger.info({ count }, "Cleaned up expired and old revoked refresh tokens");
  } catch (err) {
    logger.error({ err }, "Refresh token cleanup failed");
  }
}

export function startRefreshTokenCleanup() {
  // Run once on startup so free-tier services that sleep past 2am still prune
  void runCleanup();

  // Also run once a day at 2am UTC when staying awake
  cron.schedule("0 2 * * *", () => {
    void runCleanup();
  });
}
