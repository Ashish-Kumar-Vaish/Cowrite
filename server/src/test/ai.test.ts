import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import supertest from "supertest";
import app from "../app.js";
import { prisma } from "../config/db.js";

// Mock the Gemini SDK so tests are deterministic and never hit the network.
// ThinkingLevel and the rest of the SDK stay real.
const mocks = vi.hoisted(() => {
  const generateContentStream = vi.fn();
  const GoogleGenAI = vi.fn(function () {
    return { models: { generateContentStream } };
  });

  return { generateContentStream, GoogleGenAI };
});

vi.mock("@google/genai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@google/genai")>();

  return { ...actual, GoogleGenAI: mocks.GoogleGenAI };
});

const request = supertest(app);

const user = {
  name: "AI Test User",
  username: "aitestuser",
  email: "aitestuser@example.com",
  password: "password123",
};

const TEST_API_KEY = "AIzaSyTestKey1234567890abcdef";

let userToken: string;

async function* fakeStream(chunks: string[], failAfter?: Error) {
  for (const text of chunks) {
    yield { text };
  }

  if (failAfter) {
    throw failAfter;
  }
}

const geminiError = (status: number, message = "gemini error") =>
  Object.assign(new Error(message), { status });

const setApiKey = (apiKey: string | null) =>
  request
    .put("/api/user/me/gemini-key")
    .set("Authorization", `Bearer ${userToken}`)
    .send({ apiKey });

const improve = (text = "Hello world") =>
  request
    .post("/api/ai/improve")
    .set("Authorization", `Bearer ${userToken}`)
    .send({ text });

const parseSse = (body: string) =>
  body
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice(6));

const expectApiKeyError = (message: string) => {
  expect(message).toMatch(/Gemini.*API key|API key.*Settings/i);
};

beforeAll(async () => {
  await prisma.user.deleteMany({
    where: {
      OR: [{ email: user.email }, { username: user.username }],
    },
  });

  const res = await request.post("/api/auth/register").send(user);

  expect(res.status).toBe(201);
  userToken = res.body.token;
});

afterAll(async () => {
  await prisma.user.deleteMany({
    where: {
      OR: [{ email: user.email }, { username: user.username }],
    },
  });
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AI", () => {
  describe("POST /api/ai/improve validation", () => {
    it("should reject unauthenticated request", async () => {
      const res = await request
        .post("/api/ai/improve")
        .send({ text: "Hello world" });

      expect(res.status).toBe(401);
    });

    it("should reject empty text", async () => {
      const res = await improve("");

      expect(res.status).toBe(400);
    });

    it("should reject missing text", async () => {
      const res = await request
        .post("/api/ai/improve")
        .set("Authorization", `Bearer ${userToken}`)
        .send({});

      expect(res.status).toBe(400);
    });

    it("should reject whitespace-only text", async () => {
      const res = await improve("   ");

      expect(res.status).toBe(400);
    });

    it("should reject text exceeding max length", async () => {
      const res = await improve("a".repeat(20001));

      expect(res.status).toBe(400);
    });
  });

  describe("POST /api/ai/improve without an API key", () => {
    beforeAll(async () => {
      await setApiKey(null);
    });

    it("should return 400 asking the user to add a key", async () => {
      const res = await improve();

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
      expectApiKeyError(res.body.message);
      expect(mocks.GoogleGenAI).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/ai/improve with an API key", () => {
    beforeAll(async () => {
      const res = await setApiKey(TEST_API_KEY);

      expect(res.status).toBe(200);
    });

    it("should store the Gemini API key encrypted at rest in Postgres", async () => {
      const dbUser = await prisma.user.findUnique({
        where: { email: user.email },
        select: { geminiApiKey: true },
      });

      expect(dbUser?.geminiApiKey).toBeDefined();
      expect(dbUser?.geminiApiKey).not.toBe(TEST_API_KEY);
      expect(dbUser?.geminiApiKey?.startsWith("enc:v1:")).toBe(true);
    });

    it("should stream chunks and use the user's own key", async () => {
      mocks.generateContentStream.mockImplementation(async () =>
        fakeStream(["Improved ", "text."]),
      );

      const res = await improve("Hello world");

      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/event-stream");

      expect(parseSse(res.text)).toEqual([
        JSON.stringify({ text: "Improved " }),
        JSON.stringify({ text: "text." }),
        "[DONE]",
      ]);

      expect(mocks.GoogleGenAI).toHaveBeenCalledWith({
        apiKey: TEST_API_KEY,
      });

      expect(mocks.generateContentStream).toHaveBeenCalledWith(
        expect.objectContaining({
          contents: "Hello world",
        }),
      );
    });

    it.each([400, 401, 403])(
      "should map Gemini %i to a 400 telling the user to check their key",
      async (status) => {
        mocks.generateContentStream.mockRejectedValue(geminiError(status));

        const res = await improve();

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("VALIDATION_ERROR");
        expectApiKeyError(res.body.message);
      },
    );

    it("should map Gemini 429 to a 429 rate limit error", async () => {
      mocks.generateContentStream.mockRejectedValue(geminiError(429));

      const res = await improve();

      expect(res.status).toBe(429);
      expect(res.body.code).toBe("RATE_LIMITED");
      expect(res.body.message).toContain("quota");
    });

    it("should map Gemini 503 to a 503 service unavailable error", async () => {
      mocks.generateContentStream.mockRejectedValue(geminiError(503));

      const res = await improve();

      expect(res.status).toBe(503);
      expect(res.body.code).toBe("SERVICE_UNAVAILABLE");
    });

    it("should return 500 for an unexpected error without a status", async () => {
      mocks.generateContentStream.mockRejectedValue(
        new Error("Unexpected Gemini failure"),
      );

      const res = await improve();

      expect(res.status).toBe(500);
    });

    it("should send an SSE error event when the stream fails midway", async () => {
      mocks.generateContentStream.mockImplementation(async () =>
        fakeStream(["Partial "], new Error("stream broke")),
      );

      const res = await improve();

      expect(res.status).toBe(200);

      const events = parseSse(res.text);

      expect(events[0]).toBe(JSON.stringify({ text: "Partial " }));
      expect(events).toContain(JSON.stringify({ error: "stream broke" }));
      expect(events).not.toContain("[DONE]");
    });

    it("should return 400 again after the key is removed", async () => {
      const clearRes = await setApiKey(null);

      expect(clearRes.status).toBe(200);

      mocks.GoogleGenAI.mockClear();

      const res = await improve();

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
      expectApiKeyError(res.body.message);
      expect(mocks.GoogleGenAI).not.toHaveBeenCalled();
    });
  });
});
