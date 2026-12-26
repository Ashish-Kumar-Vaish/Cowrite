import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express, { type Express } from "express";
import supertest from "supertest";
import jwt from "jsonwebtoken";
import { z } from "zod";

import {
  authenticate,
  optionalAuthenticate,
  type AuthRequest,
} from "../middleware/auth.js";
import { validateCsrfOrigin } from "../middleware/csrf.js";
import {
  loginLimiter,
  refreshLimiter,
  registerLimiter,
} from "../middleware/rateLimiter.js";
import { validate, validateQuery } from "../middleware/validate.js";
import {
  parseAvatarUpload,
  verifyAvatarContent,
} from "../middleware/upload.js";
import { errorHandler } from "../middleware/errorHandler.js";

import { signAccessToken } from "../config/jwt.js";
import { env } from "../config/env.js";
import { redis } from "../config/redis.js";
import { ForbiddenError, UnauthorizedError } from "../error.js";

const allowedOrigin = new URL(env.FRONTEND_URL).origin;

function createApp(): Express {
  const app = express();

  app.set("trust proxy", 1);
  app.use(express.json());

  return app;
}

function addErrorHandler(app: Express) {
  app.use(errorHandler);
}

describe("Authentication middleware", () => {
  let app: Express;

  beforeAll(() => {
    app = createApp();

    app.get("/protected", authenticate, (req, res) => {
      const authReq = req as AuthRequest;

      res.status(200).json({
        userId: authReq.userId,
        token: authReq.token,
      });
    });

    app.get("/optional", optionalAuthenticate, (req, res) => {
      const authReq = req as AuthRequest;

      res.status(200).json({
        userId: authReq.userId ?? null,
      });
    });

    addErrorHandler(app);
  });

  it("allows a request with a valid access token", async () => {
    const token = signAccessToken({ id: "middleware-user-1" });

    const response = await supertest(app)
      .get("/protected")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.userId).toBe("middleware-user-1");
    expect(response.body.token).toBe(token);
  });

  it("rejects a request without an Authorization header", async () => {
    const response = await supertest(app).get("/protected");

    expect(response.status).toBe(401);
    expect(response.body.code).toBe("UNAUTHORIZED");
  });

  it("rejects an Authorization header without the Bearer scheme", async () => {
    const response = await supertest(app)
      .get("/protected")
      .set("Authorization", "Basic sometoken");

    expect(response.status).toBe(401);
  });

  it("rejects an empty Bearer token", async () => {
    const response = await supertest(app)
      .get("/protected")
      .set("Authorization", "Bearer ");

    expect(response.status).toBe(401);
  });

  it("rejects an invalid access token", async () => {
    const response = await supertest(app)
      .get("/protected")
      .set("Authorization", "Bearer invalid-token");

    expect(response.status).toBe(401);
    expect(response.body.code).toBe("UNAUTHORIZED");
  });

  it("rejects an expired access token", async () => {
    const token = jwt.sign(
      {
        id: "middleware-user-1",
        type: "access",
      },
      env.JWT_SECRET,
      {
        algorithm: "HS256",
        expiresIn: "-1s",
      },
    );

    const response = await supertest(app)
      .get("/protected")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
  });

  it("allows optional authentication without a token", async () => {
    const response = await supertest(app).get("/optional");

    expect(response.status).toBe(200);
    expect(response.body.userId).toBeNull();
  });

  it("allows optional authentication with a valid token", async () => {
    const token = signAccessToken({ id: "optional-user-1" });

    const response = await supertest(app)
      .get("/optional")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.userId).toBe("optional-user-1");
  });

  it("continues anonymously when optional authentication receives an invalid token", async () => {
    const response = await supertest(app)
      .get("/optional")
      .set("Authorization", "Bearer invalid-token");

    expect(response.status).toBe(200);
    expect(response.body.userId).toBeNull();
  });

  it("rejects an expired token in optional authentication", async () => {
    const token = jwt.sign(
      {
        id: "optional-user-1",
        type: "access",
      },
      env.JWT_SECRET,
      {
        algorithm: "HS256",
        expiresIn: "-1s",
      },
    );

    const response = await supertest(app)
      .get("/optional")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
  });
});

describe("CSRF middleware", () => {
  let app: Express;

  beforeAll(() => {
    app = createApp();

    app.post("/csrf-protected", validateCsrfOrigin, (_req, res) => {
      res.status(204).end();
    });

    addErrorHandler(app);
  });

  it("allows the configured frontend origin", async () => {
    const response = await supertest(app)
      .post("/csrf-protected")
      .set("Origin", allowedOrigin);

    expect(response.status).toBe(204);
  });

  it("rejects an untrusted origin", async () => {
    const response = await supertest(app)
      .post("/csrf-protected")
      .set("Origin", "https://attacker.example");

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("FORBIDDEN");
  });

  it("rejects a request without an Origin header", async () => {
    const response = await supertest(app).post("/csrf-protected");

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("FORBIDDEN");
  });

  it("rejects a malformed Origin header", async () => {
    const response = await supertest(app)
      .post("/csrf-protected")
      .set("Origin", "not-a-valid-origin");

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("FORBIDDEN");
  });

  it("does not accept a matching hostname with a different port", async () => {
    const configured = new URL(allowedOrigin);
    const differentPort = configured.port === "4444" ? "5555" : "4444";

    const response = await supertest(app)
      .post("/csrf-protected")
      .set(
        "Origin",
        `${configured.protocol}//${configured.hostname}:${differentPort}`,
      );

    expect(response.status).toBe(403);
  });
});

describe("Authentication rate limiters", () => {
  const prefixes = ["rl:auth:register:", "rl:auth:login:", "rl:auth:refresh:"];

  beforeAll(async () => {
    if (redis.status !== "ready") {
      await redis.ping();
    }

    for (const prefix of prefixes) {
      const keys = await redis.keys(`${prefix}*`);

      if (keys.length > 0) {
        await redis.del(...keys);
      }
    }
  });

  afterAll(async () => {
    for (const prefix of prefixes) {
      const keys = await redis.keys(`${prefix}*`);

      if (keys.length > 0) {
        await redis.del(...keys);
      }
    }
  });

  it("uses separate middleware instances", () => {
    expect(registerLimiter).not.toBe(loginLimiter);
    expect(registerLimiter).not.toBe(refreshLimiter);
    expect(loginLimiter).not.toBe(refreshLimiter);
  });

  it("stores registration, login and refresh counters under separate Redis prefixes", async () => {
    const app = createApp();

    app.post("/register-limit", registerLimiter, (_req, res) => {
      res.status(204).end();
    });

    app.post("/login-limit", loginLimiter, (_req, res) => {
      res.status(204).end();
    });

    app.post("/refresh-limit", refreshLimiter, (_req, res) => {
      res.status(204).end();
    });

    const agent = supertest(app);

    const registerResponse = await agent.post("/register-limit");
    const loginResponse = await agent.post("/login-limit");
    const refreshResponse = await agent.post("/refresh-limit");

    expect(registerResponse.status).toBe(204);
    expect(loginResponse.status).toBe(204);
    expect(refreshResponse.status).toBe(204);

    const keys = await redis.keys("rl:auth:*");

    expect(keys.some((key) => key.startsWith("rl:auth:register:"))).toBe(true);
    expect(keys.some((key) => key.startsWith("rl:auth:login:"))).toBe(true);
    expect(keys.some((key) => key.startsWith("rl:auth:refresh:"))).toBe(true);
  });
});

describe("Validation middleware", () => {
  let app: Express;

  beforeAll(() => {
    app = createApp();

    const bodySchema = z.object({
      name: z.string().min(1),
      age: z.number().int().positive(),
    });

    const querySchema = z.object({
      page: z.coerce.number().int().positive(),
    });

    app.post("/validate-body", validate(bodySchema), (req, res) => {
      res.status(200).json(req.body);
    });

    app.get("/validate-query", validateQuery(querySchema), (req, res) => {
      res.status(200).json(req.validatedQuery);
    });

    addErrorHandler(app);
  });

  it("allows valid request bodies", async () => {
    const response = await supertest(app).post("/validate-body").send({
      name: "Test User",
      age: 25,
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      name: "Test User",
      age: 25,
    });
  });

  it("rejects invalid request bodies", async () => {
    const response = await supertest(app).post("/validate-body").send({
      name: "",
      age: -1,
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe("Validation error");
    expect(response.body.errors).toBeDefined();
  });

  it("rejects missing required body fields", async () => {
    const response = await supertest(app).post("/validate-body").send({});

    expect(response.status).toBe(400);
  });

  it("coerces valid query parameters", async () => {
    const response = await supertest(app).get("/validate-query?page=3");

    expect(response.status).toBe(200);
    expect(response.body.page).toBe(3);
  });

  it("rejects invalid query parameters", async () => {
    const response = await supertest(app).get(
      "/validate-query?page=not-a-number",
    );

    expect(response.status).toBe(400);
    expect(response.body.message).toBe("Validation error");
  });

  it("rejects missing required query parameters", async () => {
    const response = await supertest(app).get("/validate-query");

    expect(response.status).toBe(400);
  });
});

describe("Avatar upload middleware", () => {
  let app: Express;

  const validPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/nL8AAAAASUVORK5CYII=",
    "base64",
  );

  beforeAll(() => {
    app = createApp();

    app.post("/avatar", parseAvatarUpload, verifyAvatarContent, (_req, res) => {
      res.status(200).json({ message: "Upload accepted" });
    });

    addErrorHandler(app);
  });

  it("allows a valid PNG upload", async () => {
    const response = await supertest(app)
      .post("/avatar")
      .attach("avatar", validPng, {
        filename: "avatar.png",
        contentType: "image/png",
      });

    expect(response.status).toBe(200);
    expect(response.body.message).toBe("Upload accepted");
  });

  it("rejects image content that does not match its reported MIME type", async () => {
    const response = await supertest(app)
      .post("/avatar")
      .attach("avatar", Buffer.from("this is not an image"), {
        filename: "avatar.png",
        contentType: "image/png",
      });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe("Invalid or unsupported file content");
  });

  it("allows a request without an avatar file", async () => {
    const response = await supertest(app).post("/avatar");

    expect(response.status).toBe(200);
  });

  it("rejects an unsupported reported MIME type", async () => {
    const response = await supertest(app)
      .post("/avatar")
      .attach("avatar", Buffer.from("plain text"), {
        filename: "avatar.txt",
        contentType: "text/plain",
      });

    expect(response.status).toBe(400);
  });

  it("rejects an upload exceeding the 2MB limit with 413", async () => {
    const oversized = Buffer.alloc(2 * 1024 * 1024 + 1, 0);

    const response = await supertest(app)
      .post("/avatar")
      .attach("avatar", oversized, {
        filename: "huge.png",
        contentType: "image/png",
      });

    expect(response.status).toBe(413);
    expect(response.body.code).toBe("LIMIT_FILE_SIZE");
  });
});

describe("Error handling middleware", () => {
  let app: Express;

  beforeAll(() => {
    app = createApp();

    app.get("/unauthorized", (_req, _res, next) => {
      next(new UnauthorizedError("Authentication required"));
    });

    app.get("/forbidden", (_req, _res, next) => {
      next(new ForbiddenError("You do not have access"));
    });

    app.get("/unexpected", (_req, _res, next) => {
      next(new Error("Unexpected internal failure"));
    });

    addErrorHandler(app);
  });

  it("returns the correct status and code for unauthorized errors", async () => {
    const response = await supertest(app).get("/unauthorized");

    expect(response.status).toBe(401);
    expect(response.body.code).toBe("UNAUTHORIZED");
    expect(response.body.message).toBe("Authentication required");
  });

  it("returns the correct status and code for forbidden errors", async () => {
    const response = await supertest(app).get("/forbidden");

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("FORBIDDEN");
    expect(response.body.message).toBe("You do not have access");
  });

  it("returns a generic response for unexpected errors", async () => {
    const response = await supertest(app).get("/unexpected");

    expect(response.status).toBe(500);
    expect(response.body.message).toBe("Internal server error");
    expect(response.body.code).toBeUndefined();
  });
});
