import crypto from "node:crypto";
import { env } from "../config/env.js";

const ALGORITHM = "aes-256-gcm";
const PREFIX = "enc:v1:";
const IV_LENGTH = 12;

const KEY = crypto
  .createHash("sha256")
  .update(env.ENCRYPTION_KEY ?? env.JWT_SECRET)
  .digest();

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, KEY, iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecret(
  value: string,
  options: { allowLegacyPlaintext?: boolean } = {},
): string {
  if (!value.startsWith(PREFIX)) {
    if (options.allowLegacyPlaintext) {
      return value;
    }

    throw new Error("Invalid encrypted payload format");
  }

  const parts = value.slice(PREFIX.length).split(":");

  if (parts.length !== 3) {
    throw new Error("Malformed encrypted payload");
  }

  const [ivHex, tagHex, dataHex] = parts;

  if (!ivHex || !tagHex || !dataHex) {
    throw new Error("Incomplete encrypted payload");
  }

  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    KEY,
    Buffer.from(ivHex, "hex"),
  );
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

export function encryptJson(data: unknown): string {
  return encryptSecret(JSON.stringify(data));
}

export function decryptJson<T>(value: string): T | null {
  try {
    return JSON.parse(decryptSecret(value)) as T;
  } catch {
    return null;
  }
}
