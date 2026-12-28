import { Prisma } from "../../../generated/prisma/client.js";
import {
  assertEditAccess,
  assertOwnerAccess,
} from "../../access/documentAccess.js";
import { prisma } from "../../config/db.js";
import { logger } from "../../config/logger.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../error.js";
import { collaborationServer } from "../../websocket/collaboration.js";
import * as Y from "yjs";

function replaceFragmentContent(targetDoc: Y.Doc, sourceDoc: Y.Doc) {
  const targetFragment = targetDoc.getXmlFragment("default");
  const sourceFragment = sourceDoc.getXmlFragment("default");

  targetFragment.delete(0, targetFragment.length);
  targetFragment.insert(
    0,
    sourceFragment.toArray().map((el) => el.clone()) as (
      | Y.XmlElement
      | Y.XmlText
    )[],
  );
}

export const versionService = {
  async getVersions(documentId: string, userId: string) {
    const document = await prisma.document.findUnique({
      where: { id: documentId },
    });

    if (!document) {
      throw new NotFoundError("Document not found");
    }

    const isOwner = document.ownerId === userId;
    const isCollaborator = await prisma.collaborator.findUnique({
      where: { documentId_userId: { documentId, userId } },
    });

    if (!isOwner && !isCollaborator) {
      throw new ForbiddenError("Access denied");
    }

    return prisma.documentVersion.findMany({
      where: { documentId },
      include: {
        author: {
          select: { id: true, name: true, username: true, avatar: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  },

  async restoreVersion(versionId: string, userId: string) {
    const version = await prisma.documentVersion.findUnique({
      where: { id: versionId },
      include: { document: true },
    });

    if (!version) {
      throw new NotFoundError("Version not found");
    }

    const documentId = version.documentId;

    await assertEditAccess(documentId, version.document, userId);

    const dateStr = new Date(version.createdAt).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    });

    const incomingYdoc = new Y.Doc();

    try {
      if (version.content) {
        Y.applyUpdate(incomingYdoc, Buffer.from(version.content, "base64"));
      }
    } catch (err) {
      incomingYdoc.destroy();
      logger.error({ err, documentId, versionId }, "Corrupt version content");
      throw new ValidationError("Selected version content is corrupted");
    }

    // Current DB title stays untouched; only the document body is restored.
    const currentTitle = version.document.title;
    let effectiveTitle = currentTitle;
    let previousContent = version.document.content;
    let previousBody = "";
    let restoredBody = "";
    let restoredContent = "";

    const canUseDirectConnection =
      Boolean(collaborationServer.hocuspocus) &&
      collaborationServer.hocuspocus.documents.has(documentId);

    let connection;

    try {
      if (canUseDirectConnection) {
        connection =
          await collaborationServer.hocuspocus.openDirectConnection(documentId);

        // Read current live state without mutating it yet.
        await connection.transact((liveDoc) => {
          previousContent = Buffer.from(
            Y.encodeStateAsUpdate(liveDoc),
          ).toString("base64");

          const liveTitle = liveDoc
            .getMap<string | number>("meta")
            .get("title");

          if (typeof liveTitle === "string" && liveTitle.trim().length > 0) {
            effectiveTitle = liveTitle;
          }
        });
      }

      // Compute candidate restored state in memory first.
      const baseYdoc = new Y.Doc();

      try {
        if (previousContent) {
          Y.applyUpdate(baseYdoc, Buffer.from(previousContent, "base64"));
        }

        const meta = baseYdoc.getMap<string | number>("meta");
        previousBody = baseYdoc.getXmlFragment("default").toString();

        replaceFragmentContent(baseYdoc, incomingYdoc);
        restoredBody = baseYdoc.getXmlFragment("default").toString();

        if (canUseDirectConnection) {
          const liveTitle = meta.get("title");

          if (!(typeof liveTitle === "string" && liveTitle.trim().length > 0)) {
            meta.set("title", currentTitle);
          }
        } else {
          meta.set("title", currentTitle);
        }

        restoredContent = Buffer.from(Y.encodeStateAsUpdate(baseYdoc)).toString(
          "base64",
        );
      } finally {
        baseYdoc.destroy();
      }

      const now = Date.now();
      const shouldSavePreRestore =
        Boolean(previousContent) && previousBody !== restoredBody;

      // Persist the pre-restore backup BEFORE mutating the live Yjs document.
      if (shouldSavePreRestore) {
        await prisma.documentVersion.create({
          data: {
            documentId,
            authorId: userId,
            title: effectiveTitle,
            content: previousContent,
            changeSummary: "Saved automatically before restore",
            createdAt: new Date(now - 1),
          },
        });
      }

      if (connection) {
        await connection.transact((liveDoc) => {
          const meta = liveDoc.getMap<string | number>("meta");
          const liveTitle = meta.get("title");

          replaceFragmentContent(liveDoc, incomingYdoc);

          // Preserve a fresher live Yjs rename instead of rolling it back to a stale DB title.
          if (typeof liveTitle === "string" && liveTitle.trim().length > 0) {
            effectiveTitle = liveTitle;
          } else {
            meta.set("title", currentTitle);
          }

          restoredContent = Buffer.from(
            Y.encodeStateAsUpdate(liveDoc),
          ).toString("base64");
        });
      }

      const [restoredDocument] = await prisma.$transaction([
        prisma.document.update({
          where: { id: documentId },
          data: {
            content: restoredContent,
          },
        }),
        prisma.documentVersion.create({
          data: {
            documentId,
            authorId: userId,
            title: effectiveTitle,
            content: restoredContent,
            changeSummary: `Restored from version (${dateStr})`,
            createdAt: new Date(now),
          },
        }),
      ]);

      return restoredDocument;
    } finally {
      incomingYdoc.destroy();

      if (connection) {
        await connection.disconnect().catch((disconnectErr) => {
          logger.error(
            { err: disconnectErr, documentId, versionId },
            "Failed to disconnect direct Hocuspocus connection after restore",
          );
        });
      }
    }
  },

  async deleteVersion(versionId: string, userId: string) {
    const version = await prisma.documentVersion.findUnique({
      where: { id: versionId },
      include: { document: true },
    });

    if (!version) {
      throw new NotFoundError("Version not found");
    }

    assertOwnerAccess(version.document, userId);

    try {
      await prisma.documentVersion.delete({ where: { id: versionId } });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2025"
      ) {
        throw new NotFoundError("Version not found");
      }

      throw err;
    }

    return { success: true };
  },
};
