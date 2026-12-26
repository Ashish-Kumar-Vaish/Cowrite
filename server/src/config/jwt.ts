import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "./env.js";
import crypto from "node:crypto";

const JWT_SECRET = env.JWT_SECRET;
const ACCESS_TOKEN_EXPIRES_IN =
  env.ACCESS_TOKEN_EXPIRES_IN as SignOptions["expiresIn"];
const ALGORITHM = "HS256" as const;

export interface AccessTokenPayload {
  id: string;
  type: "access";
  iat: number;
  exp: number;
  jti?: string;
}

export function signAccessToken(payload: { id: string }) {
  const options: SignOptions = {
    algorithm: ALGORITHM,
    jwtid: crypto.randomUUID(),
    ...(ACCESS_TOKEN_EXPIRES_IN !== undefined
      ? { expiresIn: ACCESS_TOKEN_EXPIRES_IN }
      : {}),
  };

  return jwt.sign({ id: payload.id, type: "access" }, JWT_SECRET, options);
}

export function verifyToken(token: string): AccessTokenPayload {
  const payload = jwt.verify(token, JWT_SECRET, {
    algorithms: [ALGORITHM],
  }) as jwt.JwtPayload & { id?: string; type?: string };

  if (payload.type !== "access" || typeof payload.id !== "string") {
    throw new Error("Invalid token type");
  }

  return payload as AccessTokenPayload;
}

export function decodeTokenUnsafe(token: string) {
  return jwt.decode(token) as { exp?: number } | null;
}

export function generateRefreshToken(): string {
  return crypto.randomBytes(40).toString("hex");
}

export function hashRefreshToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}
