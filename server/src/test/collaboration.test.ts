import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import jwt from "jsonwebtoken";
import { prisma } from "../config/db.js";
import { redis } from "../config/redis.js";
import { env } from "../config/env.js";
import { signAccessToken } from "../config/jwt.js";
import {
  collaborationServer,
  notifyPermissionsChanged,
} from "../websocket/collaboration.js";

const onAuthenticate =
  collaborationServer.hocuspocus.configuration.onAuthenticate!;
const onTokenSync = collaborationServer.hocuspocus.configuration.onTokenSync!;
const beforeHandleMessage =
  collaborationServer.hocuspocus.configuration.beforeHandleMessage!;

type AuthPayload = Parameters<typeof onAuthenticate>[0];
type TokenSyncPayload = Parameters<typeof onTokenSync>[0];
type BeforeHandleMessagePayload = Parameters<typeof beforeHandleMessage>[0];

function makeAuthPayload(
  documentName: string,
  token: string,
  connectionConfig: { readOnly: boolean },
): AuthPayload {
  return {
    documentName,
    token,
    connectionConfig,
  } as unknown as AuthPayload;
}

function makeTokenSyncPayload(
  documentName: string,
  token: string,
  connection: { readOnly: boolean },
): TokenSyncPayload {
  return {
    documentName,
    token,
    connection,
  } as unknown as TokenSyncPayload;
}

function makeBeforeHandleMessagePayload(context: {
  userId?: string;
  tokenExpiresAt?: number;
}): BeforeHandleMessagePayload {
  return { context } as unknown as BeforeHandleMessagePayload;
}

const owner = {
  name: "WS Owner",
  username: "wsowner",
  email: "wsowner@example.com",
  password: "hashed-password",
};

const editor = {
  name: "WS Editor",
  username: "wseditor",
  email: "wseditor@example.com",
  password: "hashed-password",
};

const viewer = {
  name: "WS Viewer",
  username: "wsviewer",
  email: "wsviewer@example.com",
  password: "hashed-password",
};

const outsider = {
  name: "WS Outsider",
  username: "wsoutsider",
  email: "wsoutsider@example.com",
  password: "hashed-password",
};

let ownerId: string;
let editorId: string;
let viewerId: string;
let outsiderId: string;
let ownerToken: string;
let editorToken: string;
let viewerToken: string;
let outsiderToken: string;
let expiredToken: string;
let privateDocId: string;
let publicDocId: string;

beforeAll(async () => {
  await prisma.user.deleteMany({
    where: {
      email: {
        in: [owner.email, editor.email, viewer.email, outsider.email],
      },
    },
  });

  const [o, e, v, u] = await Promise.all([
    prisma.user.create({ data: owner }),
    prisma.user.create({ data: editor }),
    prisma.user.create({ data: viewer }),
    prisma.user.create({ data: outsider }),
  ]);

  ownerId = o.id;
  editorId = e.id;
  viewerId = v.id;
  outsiderId = u.id;

  ownerToken = signAccessToken({ id: ownerId });
  editorToken = signAccessToken({ id: editorId });
  viewerToken = signAccessToken({ id: viewerId });
  outsiderToken = signAccessToken({ id: outsiderId });
  expiredToken = jwt.sign({ id: ownerId, type: "access" }, env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: "-1s",
  });

  const [privateDoc, publicDoc] = await Promise.all([
    prisma.document.create({
      data: {
        title: "WS Private Doc",
        ownerId,
        isPublic: false,
        collaborators: {
          create: [
            { userId: editorId, role: "EDITOR" },
            { userId: viewerId, role: "VIEWER" },
          ],
        },
      },
    }),
    prisma.document.create({
      data: {
        title: "WS Public Doc",
        ownerId,
        isPublic: true,
      },
    }),
  ]);

  privateDocId = privateDoc.id;
  publicDocId = publicDoc.id;
});

afterAll(async () => {
  await prisma.user.deleteMany({
    where: {
      email: {
        in: [owner.email, editor.email, viewer.email, outsider.email],
      },
    },
  });
});

describe("Collaboration WebSocket auth & permissions", () => {
  describe("onAuthenticate", () => {
    it("rejects unknown document", async () => {
      await expect(
        onAuthenticate(
          makeAuthPayload("non-existent-doc-id", ownerToken, {
            readOnly: false,
          }),
        ),
      ).rejects.toThrow("Document not found");
    });

    it("rejects anonymous access on a private document", async () => {
      await expect(
        onAuthenticate(makeAuthPayload(privateDocId, "", { readOnly: false })),
      ).rejects.toThrow("Unauthorized");
    });

    it("allows anonymous read-only access on a public document", async () => {
      const connectionConfig = { readOnly: false };
      const context = await onAuthenticate(
        makeAuthPayload(publicDocId, "", connectionConfig),
      );

      expect(connectionConfig.readOnly).toBe(true);
      expect(context).toEqual({ userId: "anonymous" });
    });

    it("rejects invalid token", async () => {
      await expect(
        onAuthenticate(
          makeAuthPayload(privateDocId, "not-a-jwt", { readOnly: false }),
        ),
      ).rejects.toThrow("Unauthorized");
    });

    it("rejects expired token", async () => {
      await expect(
        onAuthenticate(
          makeAuthPayload(privateDocId, expiredToken, { readOnly: false }),
        ),
      ).rejects.toThrow("Unauthorized");
    });

    it("rejects blacklisted (logged-out) token", async () => {
      const loggedOutToken = signAccessToken({ id: ownerId });
      await redis.set(`blacklist:${loggedOutToken}`, "1", "EX", 60);

      try {
        await expect(
          onAuthenticate(
            makeAuthPayload(privateDocId, loggedOutToken, { readOnly: false }),
          ),
        ).rejects.toThrow("Unauthorized");
      } finally {
        await redis.del(`blacklist:${loggedOutToken}`);
      }
    });

    it("rejects non-collaborator on a private document", async () => {
      await expect(
        onAuthenticate(
          makeAuthPayload(privateDocId, outsiderToken, { readOnly: false }),
        ),
      ).rejects.toThrow("Access denied");
    });

    it("allows non-collaborator as read-only on a public document", async () => {
      const connectionConfig = { readOnly: false };
      const context = await onAuthenticate(
        makeAuthPayload(publicDocId, outsiderToken, connectionConfig),
      );

      expect(connectionConfig.readOnly).toBe(true);
      expect((context as { userId: string }).userId).toBe(outsiderId);
    });

    it("allows viewer as read-only on a private document", async () => {
      const connectionConfig = { readOnly: false };
      const context = await onAuthenticate(
        makeAuthPayload(privateDocId, viewerToken, connectionConfig),
      );

      expect(connectionConfig.readOnly).toBe(true);
      expect((context as { userId: string }).userId).toBe(viewerId);
    });

    it("allows editor with write access on a private document", async () => {
      const connectionConfig = { readOnly: true };
      const context = await onAuthenticate(
        makeAuthPayload(privateDocId, editorToken, connectionConfig),
      );

      expect(connectionConfig.readOnly).toBe(false);
      expect((context as { userId: string }).userId).toBe(editorId);
    });

    it("allows owner with write access on a private document", async () => {
      const connectionConfig = { readOnly: true };
      const context = await onAuthenticate(
        makeAuthPayload(privateDocId, ownerToken, connectionConfig),
      );

      expect(connectionConfig.readOnly).toBe(false);
      expect((context as { userId: string }).userId).toBe(ownerId);
    });
  });

  describe("onTokenSync", () => {
    it("rejects expired token", async () => {
      const connection = { readOnly: false };
      await expect(
        onTokenSync(
          makeTokenSyncPayload(privateDocId, expiredToken, connection),
        ),
      ).rejects.toThrow("Unauthorized");
    });

    it("rejects blacklisted (logged-out) token", async () => {
      const loggedOutToken = signAccessToken({ id: editorId });
      await redis.set(`blacklist:${loggedOutToken}`, "1", "EX", 60);

      try {
        const connection = { readOnly: false };
        await expect(
          onTokenSync(
            makeTokenSyncPayload(privateDocId, loggedOutToken, connection),
          ),
        ).rejects.toThrow("Unauthorized");
      } finally {
        await redis.del(`blacklist:${loggedOutToken}`);
      }
    });

    it("rejects anonymous token sync on a private document", async () => {
      const connection = { readOnly: false };
      await expect(
        onTokenSync(makeTokenSyncPayload(privateDocId, "", connection)),
      ).rejects.toThrow("Unauthorized");
    });

    it("sets readOnly on anonymous token sync for a public document", async () => {
      const connection = { readOnly: false };
      const context = await onTokenSync(
        makeTokenSyncPayload(publicDocId, "", connection),
      );

      expect(connection.readOnly).toBe(true);
      expect((context as { userId: string }).userId).toBe("anonymous");
    });

    it("rejects removed collaborator on a private document", async () => {
      const connection = { readOnly: false };
      await expect(
        onTokenSync(
          makeTokenSyncPayload(privateDocId, outsiderToken, connection),
        ),
      ).rejects.toThrow("Access denied");
    });

    it("downgrades readOnly to true when editor becomes viewer", async () => {
      const tempDoc = await prisma.document.create({
        data: {
          title: "WS Role Change Doc",
          ownerId,
          isPublic: false,
          collaborators: {
            create: [{ userId: editorId, role: "EDITOR" }],
          },
        },
      });

      try {
        const connection = { readOnly: false };
        await onTokenSync(
          makeTokenSyncPayload(tempDoc.id, editorToken, connection),
        );
        expect(connection.readOnly).toBe(false);

        await prisma.collaborator.update({
          where: {
            documentId_userId: { documentId: tempDoc.id, userId: editorId },
          },
          data: { role: "VIEWER" },
        });

        await onTokenSync(
          makeTokenSyncPayload(tempDoc.id, editorToken, connection),
        );
        expect(connection.readOnly).toBe(true);

        await prisma.collaborator.update({
          where: {
            documentId_userId: { documentId: tempDoc.id, userId: editorId },
          },
          data: { role: "EDITOR" },
        });

        await onTokenSync(
          makeTokenSyncPayload(tempDoc.id, editorToken, connection),
        );
        expect(connection.readOnly).toBe(false);
      } finally {
        await prisma.document.delete({ where: { id: tempDoc.id } });
      }
    });

    it("sets readOnly to true for removed collaborator on a public document", async () => {
      const tempPublic = await prisma.document.create({
        data: {
          title: "WS Public Revoke Doc",
          ownerId,
          isPublic: true,
          collaborators: {
            create: [{ userId: editorId, role: "EDITOR" }],
          },
        },
      });

      try {
        const connection = { readOnly: false };
        await onTokenSync(
          makeTokenSyncPayload(tempPublic.id, editorToken, connection),
        );
        expect(connection.readOnly).toBe(false);

        await prisma.collaborator.delete({
          where: {
            documentId_userId: { documentId: tempPublic.id, userId: editorId },
          },
        });

        await onTokenSync(
          makeTokenSyncPayload(tempPublic.id, editorToken, connection),
        );
        expect(connection.readOnly).toBe(true);
      } finally {
        await prisma.document.delete({ where: { id: tempPublic.id } });
      }
    });
  });

  describe("beforeHandleMessage", () => {
    it("rejects messages when token is expired", async () => {
      await expect(
        beforeHandleMessage(
          makeBeforeHandleMessagePayload({
            userId: ownerId,
            tokenExpiresAt: Date.now() - 1000,
          }),
        ),
      ).rejects.toThrow("Token expired");
    });

    it("allows messages when token is valid", async () => {
      await expect(
        beforeHandleMessage(
          makeBeforeHandleMessagePayload({
            userId: ownerId,
            tokenExpiresAt: Date.now() + 60_000,
          }),
        ),
      ).resolves.toBeUndefined();
    });

    it("allows messages for anonymous context without expiry", async () => {
      await expect(
        beforeHandleMessage(
          makeBeforeHandleMessagePayload({ userId: "anonymous" }),
        ),
      ).resolves.toBeUndefined();
    });
  });

  describe("notifyPermissionsChanged (server-side enforcement)", () => {
    it("closes removed collaborator socket on a private document", async () => {
      const close = vi.fn();
      const fakeConnection = {
        context: { userId: outsiderId },
        readOnly: false,
        close,
      };
      const fakeDoc = {
        connections: new Map([[fakeConnection, { clients: new Set() }]]),
      };

      const directSpy = vi
        .spyOn(collaborationServer.hocuspocus, "openDirectConnection")
        .mockResolvedValueOnce({
          transact: vi.fn().mockResolvedValue(undefined),
          disconnect: vi.fn().mockResolvedValue(undefined),
        } as never);

      const docs = collaborationServer.hocuspocus.documents;
      const hadDoc = docs.has(privateDocId);
      const prevDoc = docs.get(privateDocId);
      docs.set(privateDocId, fakeDoc as never);

      try {
        await notifyPermissionsChanged(privateDocId);
        expect(close).toHaveBeenCalledWith({
          code: 4403,
          reason: "Access denied",
        });
      } finally {
        directSpy.mockRestore();
        if (hadDoc && prevDoc) {
          docs.set(privateDocId, prevDoc);
        } else {
          docs.delete(privateDocId);
        }
      }
    });

    it("flips readOnly to true without closing for non-editor on a public document", async () => {
      const close = vi.fn();
      const fakeConnection = {
        context: { userId: outsiderId },
        readOnly: false,
        close,
      };
      const fakeDoc = {
        connections: new Map([[fakeConnection, { clients: new Set() }]]),
      };

      const directSpy = vi
        .spyOn(collaborationServer.hocuspocus, "openDirectConnection")
        .mockResolvedValueOnce({
          transact: vi.fn().mockResolvedValue(undefined),
          disconnect: vi.fn().mockResolvedValue(undefined),
        } as never);

      const docs = collaborationServer.hocuspocus.documents;
      const hadDoc = docs.has(publicDocId);
      const prevDoc = docs.get(publicDocId);
      docs.set(publicDocId, fakeDoc as never);

      try {
        await notifyPermissionsChanged(publicDocId);
        expect(close).not.toHaveBeenCalled();
        expect(fakeConnection.readOnly).toBe(true);
      } finally {
        directSpy.mockRestore();
        if (hadDoc && prevDoc) {
          docs.set(publicDocId, prevDoc);
        } else {
          docs.delete(publicDocId);
        }
      }
    });
  });
});
