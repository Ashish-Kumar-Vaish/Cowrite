import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import supertest from "supertest";
import app from "../app.js";
import { prisma } from "../config/db.js";
import { redis } from "../config/redis.js";
import { env } from "../config/env.js";
import { hashRefreshToken } from "../config/jwt.js";
import { authService } from "../modules/auth/auth.service.js";

const request = supertest(app);
const refreshOrigin = new URL(env.FRONTEND_URL).origin;

const testUser = {
  name: "Test User",
  username: "testuser",
  email: "test@example.com",
  password: "testpassword123",
};

let authToken: string;

function getSetCookieHeaders(response: supertest.Response): string[] {
  const headers = response.headers["set-cookie"];
  if (!headers) return [];
  return Array.isArray(headers) ? headers : [headers];
}

function getCookieValue(
  cookies: string[],
  cookieName: string,
): string | undefined {
  const cookie = cookies.find((value) => value.startsWith(`${cookieName}=`));

  if (!cookie) {
    return undefined;
  }

  return (cookie.split(";")[0] ?? "").trim().slice(cookieName.length + 1);
}

beforeAll(async () => {
  await prisma.user.deleteMany({ where: { email: testUser.email } });
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: testUser.email } });
});

describe("Auth", () => {
  describe("POST /api/auth/register", () => {
    it("should register a new user", async () => {
      const res = await request.post("/api/auth/register").send(testUser);

      expect(res.status).toBe(201);
      expect(res.body.token).toBeDefined();
      expect(res.body.user.email).toBe(testUser.email);
    });

    it("should reject duplicate email", async () => {
      const res = await request.post("/api/auth/register").send(testUser);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("RESOURCE_CONFLICT");
    });

    it("should reject duplicate username with different email", async () => {
      const res = await request.post("/api/auth/register").send({
        ...testUser,
        email: "different@example.com",
      });

      expect(res.status).toBe(409);
    });

    it("should normalize email to lowercase on register", async () => {
      const mixedCaseUser = {
        name: "Mixed Case User",
        username: "mixedcaseuser",
        email: "MixedCase@Example.com",
        password: "password123",
      };

      await prisma.user.deleteMany({
        where: { email: mixedCaseUser.email.toLowerCase() },
      });

      const registerRes = await request
        .post("/api/auth/register")
        .send(mixedCaseUser);

      expect(registerRes.status).toBe(201);
      expect(registerRes.body.user.email).toBe("mixedcase@example.com");

      const loginRes = await request.post("/api/auth/login").send({
        identifier: "MIXEDCASE@EXAMPLE.COM",
        password: mixedCaseUser.password,
      });

      expect(loginRes.status).toBe(200);

      await prisma.user.deleteMany({
        where: { email: "mixedcase@example.com" },
      });
    });

    describe("validation", () => {
      it("should reject invalid email format", async () => {
        const res = await request.post("/api/auth/register").send({
          ...testUser,
          username: "validationuser1",
          email: "not-an-email",
        });

        expect(res.status).toBe(400);
      });

      it("should reject short password", async () => {
        const res = await request.post("/api/auth/register").send({
          ...testUser,
          username: "validationuser2",
          email: "validationuser2@example.com",
          password: "short",
        });

        expect(res.status).toBe(400);
      });

      it("should reject username with invalid characters", async () => {
        const res = await request.post("/api/auth/register").send({
          ...testUser,
          username: "bad username!",
          email: "validationuser3@example.com",
        });

        expect(res.status).toBe(400);
      });

      it("should reject missing required fields", async () => {
        const res = await request.post("/api/auth/register").send({});

        expect(res.status).toBe(400);
      });
    });
  });

  describe("POST /api/auth/login", () => {
    it("should login with email", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: testUser.email,
        password: testUser.password,
      });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();

      authToken = res.body.token;
    });

    it("should login with username", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: testUser.username,
        password: testUser.password,
      });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
    });

    it("should login with uppercase email", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: testUser.email.toUpperCase(),
        password: testUser.password,
      });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
    });

    it("should login with uppercase username", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: testUser.username.toUpperCase(),
        password: testUser.password,
      });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
    });

    it("should reject invalid password", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: testUser.email,
        password: "wrongpassword",
      });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("UNAUTHORIZED");
    });

    it("should reject non-existent identifier", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: "nonexistent@example.com",
        password: "password123",
      });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("UNAUTHORIZED");
    });

    it("should reject missing identifier", async () => {
      const res = await request.post("/api/auth/login").send({
        password: testUser.password,
      });

      expect(res.status).toBe(400);
    });

    it("should reject missing password", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: testUser.email,
      });

      expect(res.status).toBe(400);
    });

    it("should login with identifier containing surrounding whitespace", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: `  ${testUser.email}  `,
        password: testUser.password,
      });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
    });

    it("should reject identifier shorter than 3 characters", async () => {
      const res = await request.post("/api/auth/login").send({
        identifier: "ab",
        password: testUser.password,
      });

      expect(res.status).toBe(400);
    });
  });

  describe("GET /api/auth/me", () => {
    it("should return current user with valid token", async () => {
      const res = await request
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${authToken}`);

      expect(res.status).toBe(200);
      expect(res.body.email).toBe(testUser.email);
    });

    it("should reject request without token", async () => {
      const res = await request.get("/api/auth/me");

      expect(res.status).toBe(401);
    });

    it("should reject request with invalid token", async () => {
      const res = await request
        .get("/api/auth/me")
        .set("Authorization", "Bearer invalidtoken");

      expect(res.status).toBe(401);
    });
  });

  describe("POST /api/auth/logout", () => {
    it("should reject logout without token", async () => {
      const res = await request.post("/api/auth/logout");

      expect(res.status).toBe(401);
    });

    it("should logout and blacklist token", async () => {
      const res = await request
        .post("/api/auth/logout")
        .set("Authorization", `Bearer ${authToken}`);

      expect(res.status).toBe(200);
    });

    it("should reject blacklisted token after logout", async () => {
      const res = await request
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${authToken}`);

      expect(res.status).toBe(401);
    });

    it("should issue a unique non-blacklisted token on immediate re-login", async () => {
      const firstLogin = await request.post("/api/auth/login").send({
        identifier: testUser.email,
        password: testUser.password,
      });

      expect(firstLogin.status).toBe(200);

      const firstToken: string = firstLogin.body.token;

      const logoutRes = await request
        .post("/api/auth/logout")
        .set("Authorization", `Bearer ${firstToken}`);

      expect(logoutRes.status).toBe(200);

      const secondLogin = await request.post("/api/auth/login").send({
        identifier: testUser.email,
        password: testUser.password,
      });

      expect(secondLogin.status).toBe(200);

      const secondToken: string = secondLogin.body.token;

      expect(secondToken).not.toBe(firstToken);

      const meRes = await request
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${secondToken}`);

      expect(meRes.status).toBe(200);
    });
  });

  describe("POST /api/auth/refresh", () => {
    it("should reject refresh with no cookie", async () => {
      const res = await request
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("UNAUTHORIZED");
    });

    it("should reject refresh with a garbage cookie and clear it", async () => {
      const res = await request
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin)
        .set("Cookie", "refreshToken=not-a-real-token");

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("UNAUTHORIZED");

      const cookies = getSetCookieHeaders(res);
      const clearedCookie = cookies.find((cookie) =>
        cookie.startsWith("refreshToken=;"),
      );

      expect(clearedCookie).toBeDefined();
      expect(clearedCookie).toMatch(/Expires=Thu, 01 Jan 1970/i);
    });

    it("should reject refresh without an Origin header", async () => {
      const res = await request
        .post("/api/auth/refresh")
        .set("Cookie", "refreshToken=not-a-real-token");

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("FORBIDDEN");
    });

    it("should reject refresh from an untrusted Origin", async () => {
      const res = await request
        .post("/api/auth/refresh")
        .set("Origin", "https://attacker.example")
        .set("Cookie", "refreshToken=not-a-real-token");

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("FORBIDDEN");
    });

    it("should issue a new access token and rotate the refresh cookie", async () => {
      const agent = supertest.agent(app);

      const loginRes = await agent.post("/api/auth/login").send({
        identifier: testUser.email,
        password: testUser.password,
      });

      expect(loginRes.status).toBe(200);

      const originalRefreshToken = getCookieValue(
        getSetCookieHeaders(loginRes),
        "refreshToken",
      );

      expect(originalRefreshToken).toBeDefined();

      const refreshRes = await agent
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin);

      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.token).toBeDefined();

      const rotatedRefreshToken = getCookieValue(
        getSetCookieHeaders(refreshRes),
        "refreshToken",
      );

      expect(rotatedRefreshToken).toBeDefined();
      expect(rotatedRefreshToken).not.toBe(originalRefreshToken);

      const meRes = await request
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${refreshRes.body.token}`);

      expect(meRes.status).toBe(200);
      expect(meRes.body.email).toBe(testUser.email);
    });

    it("should store the refresh grace cache encrypted in Redis", async () => {
      const agent = supertest.agent(app);

      const loginRes = await agent.post("/api/auth/login").send({
        identifier: testUser.email,
        password: testUser.password,
      });

      expect(loginRes.status).toBe(200);

      const originalRefreshToken = getCookieValue(
        getSetCookieHeaders(loginRes),
        "refreshToken",
      );

      expect(originalRefreshToken).toBeDefined();

      const refreshRes = await agent
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin);

      expect(refreshRes.status).toBe(200);

      const rotatedRefreshToken = getCookieValue(
        getSetCookieHeaders(refreshRes),
        "refreshToken",
      );

      const cached = await redis.get(
        `refresh_grace:${hashRefreshToken(originalRefreshToken!)}`,
      );

      expect(cached).not.toBeNull();
      expect(cached?.startsWith("enc:v1:")).toBe(true);
      expect(cached).not.toContain(refreshRes.body.token);
      expect(cached).not.toContain(rotatedRefreshToken!);
    });

    it("should handle concurrent refresh calls without double-minting tokens", async () => {
      const loginRes = await request.post("/api/auth/login").send({
        identifier: testUser.email,
        password: testUser.password,
      });

      expect(loginRes.status).toBe(200);

      const originalRefreshToken = getCookieValue(
        getSetCookieHeaders(loginRes),
        "refreshToken",
      );

      expect(originalRefreshToken).toBeDefined();

      const stored = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashRefreshToken(originalRefreshToken!) },
        select: { familyId: true },
      });

      expect(stored).not.toBeNull();

      const [res1, res2] = await Promise.all([
        request
          .post("/api/auth/refresh")
          .set("Origin", refreshOrigin)
          .set("Cookie", `refreshToken=${originalRefreshToken}`),
        request
          .post("/api/auth/refresh")
          .set("Origin", refreshOrigin)
          .set("Cookie", `refreshToken=${originalRefreshToken}`),
      ]);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      expect(res1.body.token).toBe(res2.body.token);

      const familyCount = await prisma.refreshToken.count({
        where: { familyId: stored!.familyId },
      });

      // Only the original token + one replacement row should exist in the family.
      expect(familyCount).toBe(2);
    });

    it("should invalidate the grace window immediately after logout", async () => {
      const agent = supertest.agent(app);

      const loginRes = await agent.post("/api/auth/login").send({
        identifier: testUser.email,
        password: testUser.password,
      });

      expect(loginRes.status).toBe(200);

      const originalRefreshToken = getCookieValue(
        getSetCookieHeaders(loginRes),
        "refreshToken",
      );

      expect(originalRefreshToken).toBeDefined();

      const refreshRes = await agent
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin);

      expect(refreshRes.status).toBe(200);

      const logoutRes = await agent
        .post("/api/auth/logout")
        .set("Authorization", `Bearer ${refreshRes.body.token}`);

      expect(logoutRes.status).toBe(200);

      const replayRes = await request
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin)
        .set("Cookie", `refreshToken=${originalRefreshToken}`);

      expect(replayRes.status).toBe(401);
    });

    it("should preserve the refresh cookie when refresh fails transiently", async () => {
      const refreshSpy = vi
        .spyOn(authService, "refresh")
        .mockRejectedValueOnce(new Error("Temporary database failure"));

      try {
        const res = await request
          .post("/api/auth/refresh")
          .set("Origin", refreshOrigin)
          .set("Cookie", "refreshToken=valid-looking-refresh-token");

        expect(res.status).toBe(500);

        const cookies = getSetCookieHeaders(res);

        expect(
          cookies.some((cookie) => cookie.startsWith("refreshToken=;")),
        ).toBe(false);

        expect(refreshSpy).toHaveBeenCalledOnce();
      } finally {
        refreshSpy.mockRestore();
      }
    });

    it("should detect reuse of a rotated refresh token and revoke the family", async () => {
      const agent = supertest.agent(app);

      const loginRes = await agent.post("/api/auth/login").send({
        identifier: testUser.email,
        password: testUser.password,
      });

      expect(loginRes.status).toBe(200);

      const originalRefreshToken = getCookieValue(
        getSetCookieHeaders(loginRes),
        "refreshToken",
      );

      expect(originalRefreshToken).toBeDefined();

      const rotatedRes = await agent
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin);

      expect(rotatedRes.status).toBe(200);

      await redis.del(
        `refresh_grace:${hashRefreshToken(originalRefreshToken!)}`,
      );

      const reuseRes = await request
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin)
        .set("Cookie", `refreshToken=${originalRefreshToken}`);

      expect(reuseRes.status).toBe(401);
      expect(reuseRes.body.code).toBe("UNAUTHORIZED");

      const postReuseRes = await agent
        .post("/api/auth/refresh")
        .set("Origin", refreshOrigin);

      expect(postReuseRes.status).toBe(401);
    });
  });

  describe("cleanupExpiredRefreshTokens", () => {
    it("keeps old revoked tokens until they expire", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Cleanup User",
          username: "cleanupuser",
          email: "cleanup@example.com",
          password: "hashed-password",
        },
      });
      const day = 24 * 60 * 60 * 1000;
      const base = {
        userId: user.id,
        familyId: "cleanup-family",
        familyCreatedAt: new Date(),
      };

      try {
        await prisma.refreshToken.createMany({
          data: [
            {
              ...base,
              tokenHash: "cleanup-revoked",
              revokedAt: new Date(Date.now() - 8 * day),
              expiresAt: new Date(Date.now() + 20 * day),
            },
            {
              ...base,
              tokenHash: "cleanup-expired",
              expiresAt: new Date(Date.now() - day),
            },
          ],
        });

        await authService.cleanupExpiredRefreshTokens();

        const left = await prisma.refreshToken.findMany({
          where: { userId: user.id },
        });
        expect(left.map((t) => t.tokenHash)).toEqual(["cleanup-revoked"]);
      } finally {
        await prisma.user.delete({ where: { id: user.id } });
      }
    });
  });
});
