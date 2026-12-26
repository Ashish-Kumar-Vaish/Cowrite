import crypto from "node:crypto";
import type { Request, Response } from "express";
import { env, isDev } from "../config/env.js";
import {
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from "../config/jwt.js";
import { prisma } from "../config/db.js";
import { redis } from "../config/redis.js";
import { logger } from "../config/logger.js";
import type { Prisma } from "../../generated/prisma/client.js";

export const REFRESH_COOKIE_NAME = "refreshToken";
export const REFRESH_COOKIE_PATH = "/api/auth";
export const REFRESH_TOKEN_TTL_MS =
  env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
export const ABSOLUTE_SESSION_TTL_MS =
  env.ABSOLUTE_SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;

export function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: !isDev,
    sameSite: (isDev ? "lax" : "none") as "lax" | "none",
    path: REFRESH_COOKIE_PATH,
  };
}

export function setRefreshCookie(res: Response, token: string) {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    ...refreshCookieOptions(),
    maxAge: REFRESH_TOKEN_TTL_MS,
  });
}

export function clearRefreshCookie(res: Response) {
  res.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions());
}

export function extractTokenMeta(req: Request) {
  return {
    ...(req.headers["user-agent"] !== undefined
      ? { userAgent: req.headers["user-agent"] }
      : {}),
    ...(req.ip !== undefined ? { ipAddress: req.ip } : {}),
  };
}

export interface TokenRequestMeta {
  userAgent?: string;
  ipAddress?: string;
}

export async function issueTokenPair(
  userId: string,
  meta: TokenRequestMeta,
  family?: { familyId: string; familyCreatedAt: Date },
  db: typeof prisma | Prisma.TransactionClient = prisma,
) {
  const accessToken = signAccessToken({ id: userId });
  const refreshToken = generateRefreshToken();

  await db.refreshToken.create({
    data: {
      userId,
      familyId: family?.familyId ?? crypto.randomUUID(),
      familyCreatedAt: family?.familyCreatedAt ?? new Date(),
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
    },
  });

  return { accessToken, refreshToken };
}

export async function revokeFamily(familyId: string) {
  await prisma.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  // Block any refresh_grace cache hit for this family during the 7s window
  try {
    if (redis.status === "ready") {
      await redis.set(`refresh_revoked_family:${familyId}`, "1", "EX", 15);
    }
  } catch (err) {
    logger.warn({ err, familyId }, "Failed to mark family revoked in Redis");
  }
}
