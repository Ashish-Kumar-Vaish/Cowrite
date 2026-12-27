import { Server } from "@hocuspocus/server";
import * as Y from "yjs";
import { prisma } from "../config/db.js";
import type {
  onAuthenticatePayload,
  onLoadDocumentPayload,
  onStoreDocumentPayload,
} from "@hocuspocus/server";
import { Redis } from "@hocuspocus/extension-redis";
import { env } from "../config/env.js";
import { getRedisConnectionOptions } from "../config/redis.js";
import { getChangeSummary } from "../utils/document.utils.js";
import { logger } from "../config/logger.js";
import { verifyAccessToken } from "../middleware/auth.js";

const TWO_MINUTES = 2 * 60 * 1000;

const redisOpts = getRedisConnectionOptions();

const AUTH_DOCUMENT_SELECT = {
  ownerId: true,
  isPublic: true,
  collaborators: {
    select: {
      userId: true,
      role: true,
    },
  },
} as const;

export const collaborationServer = new Server({
  port: env.WS_PORT,
  debounce: 2000, // 2 seconds
  maxDebounce: 10000, // 10 seconds
  extensions: [
    new Redis({
      host: redisOpts.host,
      port: redisOpts.port,
      options: {
        ...(redisOpts.username ? { username: redisOpts.username } : {}),
        ...(redisOpts.password ? { password: redisOpts.password } : {}),
        ...(redisOpts.tls ? { tls: redisOpts.tls } : {}),
        retryStrategy: (times) => Math.min(times * 500, 3000),
        maxRetriesPerRequest: null, // Retry indefinitely per request
      },
    }),
  ],

  async onAuthenticate({
    token,
    documentName,
    connectionConfig,
  }: onAuthenticatePayload) {
    const document = await prisma.document.findUnique({
      where: { id: documentName },
      select: AUTH_DOCUMENT_SELECT,
    });

    if (!document) {
      logger.warn(
        { documentName },
        "Hocuspocus auth failed: document not found",
      );

      throw new Error("Document not found");
    }

    if (!token) {
      if (!document.isPublic) {
        logger.warn(
          { documentName },
          "Hocuspocus auth failed: document is not public",
        );

        throw new Error("Unauthorized");
      }

      // If the document is public allow anonymous access with read only
      connectionConfig.readOnly = true;
      return { userId: "anonymous" };
    }

    let payload;
    try {
      payload = await verifyAccessToken(token);
    } catch (error) {
      logger.warn(
        { err: error, documentName },
        "Hocuspocus auth failed: invalid token",
      );

      throw new Error("Unauthorized");
    }

    const userId = payload.id;
    const isOwner = document.ownerId === userId;
    const collaborator = document.collaborators.find(
      (c) => c.userId === userId,
    );
    const isCollaborator = !!collaborator;

    if (!document.isPublic && !isOwner && !isCollaborator) {
      logger.warn(
        { documentName, userId },
        "Hocuspocus auth failed: access denied",
      );

      throw new Error("Access denied");
    }

    // Only the OWNER and EDITOR can write, outsiders and
    // removed collaborators on public documents are read-only.
    connectionConfig.readOnly = !isOwner && collaborator?.role !== "EDITOR";

    logger.info({ documentName, userId }, "Hocuspocus auth succeeded");

    return {
      userId,
      tokenExpiresAt: payload.exp * 1000,
    };
  },

  // Reauthenticate an already connected socket when the provider calls sendToken().
  // This refreshes both tokenExpiresAt and connection.readOnly
  // without requiring a WebSocket reconnect.
  async onTokenSync({ token, documentName, connection }) {
    const document = await prisma.document.findUnique({
      where: { id: documentName },
      select: AUTH_DOCUMENT_SELECT,
    });

    if (!document) {
      logger.warn(
        { documentName },
        "Hocuspocus token sync failed: document not found",
      );

      throw new Error("Document not found");
    }

    if (!token) {
      if (!document.isPublic) {
        throw new Error("Unauthorized");
      }

      connection.readOnly = true;

      return {
        userId: "anonymous",
        tokenExpiresAt: undefined,
      };
    }

    let payload;

    try {
      payload = await verifyAccessToken(token);
    } catch (error) {
      logger.warn(
        { err: error, documentName },
        "Hocuspocus token sync failed: invalid token",
      );

      throw new Error("Unauthorized");
    }

    const userId = payload.id;
    const isOwner = document.ownerId === userId;
    const collaborator = document.collaborators.find(
      (c) => c.userId === userId,
    );
    const isCollaborator = !!collaborator;

    if (!document.isPublic && !isOwner && !isCollaborator) {
      logger.warn(
        { documentName, userId },
        "Hocuspocus token sync failed: access denied",
      );

      throw new Error("Access denied");
    }

    // Recalculate permissions as well as expiry so role changes and
    // removals on public docs take effect immediately.
    connection.readOnly = !isOwner && collaborator?.role !== "EDITOR";

    return {
      userId,
      tokenExpiresAt: payload.exp * 1000,
    };
  },

  async beforeHandleMessage({ context }) {
    const { tokenExpiresAt } = context as { tokenExpiresAt?: number };

    if (tokenExpiresAt && Date.now() >= tokenExpiresAt) {
      throw new Error("Token expired");
    }
  },

  async onLoadDocument({ documentName, document }: onLoadDocumentPayload) {
    try {
      const doc = await prisma.document.findUnique({
        where: { id: documentName },
        select: { content: true },
      });

      if (doc?.content) {
        const update = Buffer.from(doc.content, "base64");
        Y.applyUpdate(document, update);
      }
    } catch (error) {
      logger.error(
        { err: error, documentName },
        "Failed to load document content",
      );

      throw error;
    }
  },

  async onStoreDocument({
    documentName,
    document,
    lastContext,
  }: onStoreDocumentPayload) {
    try {
      const context = lastContext as
        | {
            userId?: string;
          }
        | undefined;

      // Anonymous connections are read-only.
      if (context?.userId === "anonymous") {
        return;
      }

      const update = Y.encodeStateAsUpdate(document);
      const content = Buffer.from(update).toString("base64");

      const rawMetaTitle = document
        .getMap<string | number>("meta")
        .get("title");

      const metaTitle =
        typeof rawMetaTitle === "string" && rawMetaTitle.trim().length > 0
          ? rawMetaTitle.trim().slice(0, 100)
          : undefined;

      const savedDocument = await prisma.document.update({
        where: { id: documentName },
        data: {
          content,
          ...(metaTitle ? { title: metaTitle } : {}),
        },
        select: { title: true },
      });

      if (!context?.userId) {
        logger.debug(
          { documentName },
          "Document content stored without creating a version because no user context exists",
        );

        return;
      }

      const lastVersion = await prisma.documentVersion.findFirst({
        where: { documentId: documentName },
        orderBy: { createdAt: "desc" },
      });

      if (
        !lastVersion ||
        lastVersion.createdAt < new Date(Date.now() - TWO_MINUTES)
      ) {
        let prevDoc: Y.Doc | null = null;

        try {
          if (lastVersion?.content) {
            prevDoc = new Y.Doc();
            Y.applyUpdate(prevDoc, Buffer.from(lastVersion.content, "base64"));
          }

          await prisma.documentVersion.create({
            data: {
              documentId: documentName,
              authorId: context.userId,
              title: metaTitle ?? savedDocument.title,
              content,
              changeSummary: getChangeSummary(prevDoc, document),
            },
          });
        } finally {
          prevDoc?.destroy();
        }
      }
    } catch (error) {
      logger.error({ err: error, documentName }, "Failed to store document");

      throw error;
    }
  },
});

async function syncDocumentConnections(documentId: string) {
  try {
    const liveDoc = collaborationServer.hocuspocus?.documents.get(documentId);

    if (!liveDoc || liveDoc.connections.size === 0) {
      return;
    }

    const document = await prisma.document.findUnique({
      where: { id: documentId },
      select: AUTH_DOCUMENT_SELECT,
    });

    for (const connection of liveDoc.connections.keys()) {
      const connUserId = (connection.context as { userId?: string } | undefined)
        ?.userId;

      if (!document) {
        connection.close({ code: 4404, reason: "Document not found" });
        continue;
      }

      if (!connUserId || connUserId === "anonymous") {
        if (!document.isPublic) {
          connection.close({ code: 4403, reason: "Access denied" });
        } else {
          connection.readOnly = true;
        }

        continue;
      }

      const isOwner = document.ownerId === connUserId;
      const collaborator = document.collaborators.find(
        (c) => c.userId === connUserId,
      );

      if (!document.isPublic && !isOwner && !collaborator) {
        connection.close({ code: 4403, reason: "Access denied" });
        continue;
      }

      connection.readOnly = !isOwner && collaborator?.role !== "EDITOR";
    }
  } catch (error) {
    logger.error(
      { err: error, documentId },
      "Failed to sync live WebSocket connection permissions",
    );
  }
}

async function bumpMetaCounter(
  documentId: string,
  key: "permissionsVersion" | "commentsVersion",
) {
  let connection;

  try {
    connection =
      await collaborationServer.hocuspocus.openDirectConnection(documentId);

    await connection.transact((document) => {
      const meta = document.getMap<string | number>("meta");
      const current = meta.get(key);

      meta.set(key, typeof current === "number" ? current + 1 : 1);
    });
  } catch (error) {
    logger.error(
      { err: error, documentId, key },
      "Failed to bump meta counter",
    );
  } finally {
    if (connection) {
      await connection.disconnect().catch((disconnectErr) => {
        logger.error(
          { err: disconnectErr, documentId, key },
          "Failed to disconnect direct Hocuspocus connection",
        );
      });
    }
  }
}

export async function notifyPermissionsChanged(documentId: string) {
  await syncDocumentConnections(documentId);
  await bumpMetaCounter(documentId, "permissionsVersion");
}

export async function notifyCommentsChanged(documentId: string) {
  await bumpMetaCounter(documentId, "commentsVersion");
}

export function closeDocumentConnections(documentId: string) {
  try {
    if (collaborationServer.hocuspocus) {
      collaborationServer.hocuspocus.closeConnections(documentId);
    }
  } catch (error) {
    logger.error(
      { err: error, documentId },
      "Failed to close document WebSocket connections",
    );
  }
}
