import cron from "node-cron";
import { authService } from "../modules/auth/auth.service.js";
import { logger } from "../config/logger.js";

export function startRefreshTokenCleanup() {
  // Once a day at 2am.
  cron.schedule("0 2 * * *", async () => {
    try {
      const count = await authService.cleanupExpiredRefreshTokens();

      logger.info({ count }, "Cleaned up expired and revoked refresh tokens");
    } catch (err) {
      logger.error({ err }, "Refresh token cleanup failed");
    }
  });
}
