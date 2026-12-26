import bcrypt from "bcrypt";
import { prisma } from "../../config/db.js";
import { decodeTokenUnsafe, hashRefreshToken } from "../../config/jwt.js";
import type { RegisterInput, LoginInput } from "./auth.schema.js";
import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
} from "../../error.js";
import { redis } from "../../config/redis.js";
import { Prisma } from "../../../generated/prisma/client.js";
import { logger } from "../../config/logger.js";
import {
  ABSOLUTE_SESSION_TTL_MS,
  issueTokenPair,
  revokeFamily,
  type TokenRequestMeta,
} from "../../utils/auth.utils.js";
import { decryptJson, encryptJson } from "../../utils/crypto.js";

interface GraceCacheEntry {
  accessToken: string;
  refreshToken: string;
  userId: string;
  familyId: string;
}

const CONCURRENT_REVOCATION_WINDOW_MS = 2_000;

// Constant dummy hash used to equalize login timing when the user does not exist
const DUMMY_PASSWORD_HASH = bcrypt.hashSync("timing-equalization-dummy", 10);

async function safeRedisGet(key: string): Promise<string | null> {
  try {
    if (redis.status !== "ready") {
      return null;
    }

    return await redis.get(key);
  } catch (err) {
    logger.warn({ err, key }, "Redis GET failed; proceeding without cache");
    return null;
  }
}

async function safeRedisSetEx(
  key: string,
  value: string,
  ttlSeconds: number,
): Promise<void> {
  try {
    if (redis.status !== "ready") {
      return;
    }

    await redis.set(key, value, "EX", ttlSeconds);
  } catch (err) {
    logger.warn({ err, key }, "Redis SET failed; proceeding without cache");
  }
}

async function readValidGraceEntry(graceKey: string) {
  const cachedRaw = await safeRedisGet(graceKey);

  if (!cachedRaw) {
    return null;
  }

  const cached = decryptJson<GraceCacheEntry>(cachedRaw);

  if (!cached) {
    return null;
  }

  const isFamilyRevoked = await safeRedisGet(
    `refresh_revoked_family:${cached.familyId}`,
  );

  if (isFamilyRevoked) {
    throw new UnauthorizedError("Session revoked, please log in again");
  }

  return {
    accessToken: cached.accessToken,
    refreshToken: cached.refreshToken,
    userId: cached.userId,
  };
}

async function waitForGraceEntry(graceKey: string, familyId: string) {
  const isFamilyRevoked = await safeRedisGet(
    `refresh_revoked_family:${familyId}`,
  );

  if (isFamilyRevoked) {
    throw new UnauthorizedError("Session revoked, please log in again");
  }

  // Another request may have just won the DB revoke and be a few ms away
  // from writing the encrypted grace entry to Redis.
  for (let attempt = 0; attempt < 5; attempt++) {
    const raced = await readValidGraceEntry(graceKey);

    if (raced) {
      return raced;
    }

    await new Promise((resolve) => setTimeout(resolve, 30));
  }

  return null;
}

export const authService = {
  async register(data: RegisterInput, meta: TokenRequestMeta = {}) {
    const existing = await prisma.user.findFirst({
      where: {
        OR: [{ email: data.email }, { username: data.username }],
      },
    });

    if (existing) {
      throw new ConflictError("Email or username already in use");
    }

    const hashedPassword = await bcrypt.hash(data.password, 10);

    let user;

    try {
      user = await prisma.user.create({
        data: {
          ...data,
          password: hashedPassword,
        },
        select: {
          id: true,
          name: true,
          username: true,
          email: true,
          avatar: true,
          bio: true,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        throw new ConflictError("Email or username already in use");
      }

      throw err;
    }

    const { accessToken, refreshToken } = await issueTokenPair(user.id, meta);

    return { user, token: accessToken, refreshToken };
  },

  async login(data: LoginInput, meta: TokenRequestMeta = {}) {
    const user = await prisma.user.findFirst({
      where: {
        OR: [{ email: data.identifier }, { username: data.identifier }],
      },
    });

    if (!user) {
      await bcrypt.compare(data.password, DUMMY_PASSWORD_HASH);
      throw new UnauthorizedError("Invalid credentials");
    }

    const isValid = await bcrypt.compare(data.password, user.password);

    if (!isValid) {
      throw new UnauthorizedError("Invalid credentials");
    }

    const { accessToken, refreshToken } = await issueTokenPair(user.id, meta);

    const { password, ...userWithoutPassword } = user;

    return { user: userWithoutPassword, token: accessToken, refreshToken };
  },

  async getMe(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        username: true,
        email: true,
        avatar: true,
        bio: true,
        geminiKeyHint: true,
        createdAt: true,
      },
    });

    if (!user) {
      throw new NotFoundError("User not found");
    }

    return user;
  },

  async refresh(presentedToken: string, meta: TokenRequestMeta = {}) {
    const tokenHash = hashRefreshToken(presentedToken);
    const graceKey = `refresh_grace:${tokenHash}`;

    const cached = await readValidGraceEntry(graceKey);

    if (cached) {
      return cached;
    }

    const stored = await prisma.refreshToken.findUnique({
      where: { tokenHash },
    });

    if (!stored) {
      throw new UnauthorizedError("Invalid refresh token");
    }

    if (stored.revokedAt) {
      const revokedAgoMs = Date.now() - stored.revokedAt.getTime();

      if (revokedAgoMs < CONCURRENT_REVOCATION_WINDOW_MS) {
        const raced = await waitForGraceEntry(graceKey, stored.familyId);

        if (raced) {
          return raced;
        }
      }

      await revokeFamily(stored.familyId);

      throw new UnauthorizedError(
        "Refresh token reuse detected, please log in again",
      );
    }

    if (stored.expiresAt < new Date()) {
      throw new UnauthorizedError("Refresh token expired");
    }

    const sessionAge = Date.now() - stored.familyCreatedAt.getTime();

    if (sessionAge > ABSOLUTE_SESSION_TTL_MS) {
      await revokeFamily(stored.familyId);

      throw new UnauthorizedError("Session expired, please log in again");
    }

    // Atomically revoke only if still unrevoked to prevent concurrent double-minting.
    const rotated = await prisma.$transaction(async (tx) => {
      const updated = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      if (updated.count === 0) {
        return null;
      }

      return issueTokenPair(
        stored.userId,
        meta,
        {
          familyId: stored.familyId,
          familyCreatedAt: stored.familyCreatedAt,
        },
        tx,
      );
    });

    if (!rotated) {
      const raced = await waitForGraceEntry(graceKey, stored.familyId);

      if (raced) {
        return raced;
      }

      await revokeFamily(stored.familyId);

      throw new UnauthorizedError(
        "Refresh token reuse detected, please log in again",
      );
    }

    const cachePayload: GraceCacheEntry = {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      userId: stored.userId,
      familyId: stored.familyId,
    };

    // Encrypted at rest in Redis for the 7s concurrent-tab grace window.
    await safeRedisSetEx(graceKey, encryptJson(cachePayload), 7);

    return {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      userId: stored.userId,
    };
  },

  async logout(accessToken: string, presentedRefreshToken?: string) {
    const decoded = decodeTokenUnsafe(accessToken);

    if (decoded?.exp) {
      const ttl = decoded.exp - Math.floor(Date.now() / 1000);

      // Blacklist if the token has not expired yet
      if (ttl > 0) {
        await safeRedisSetEx(`blacklist:${accessToken}`, "1", ttl);
      }
    }

    if (presentedRefreshToken) {
      const tokenHash = hashRefreshToken(presentedRefreshToken);
      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash },
      });

      if (stored) {
        await revokeFamily(stored.familyId);
      }

      try {
        if (redis.status === "ready") {
          await redis.del(`refresh_grace:${tokenHash}`);
        }
      } catch (err) {
        logger.warn({ err }, "Failed to delete refresh grace cache on logout");
      }
    }
  },

  async logoutAll(userId: string) {
    const activeFamilies = await prisma.refreshToken.findMany({
      where: { userId, revokedAt: null },
      select: { familyId: true },
      distinct: ["familyId"],
    });

    await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    for (const { familyId } of activeFamilies) {
      await safeRedisSetEx(`refresh_revoked_family:${familyId}`, "1", 15);
    }
  },

  async cleanupExpiredRefreshTokens() {
    const revokedCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000); // 7 days ago

    const { count } = await prisma.refreshToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: new Date() } },
          { revokedAt: { lt: revokedCutoff } },
        ],
      },
    });

    return count;
  },
};
