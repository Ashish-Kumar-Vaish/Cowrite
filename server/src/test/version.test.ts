import { describe, it, expect, beforeAll, afterAll } from "vitest";
import supertest from "supertest";
import * as Y from "yjs";
import { collaborationServer } from "../websocket/collaboration.js";
import app from "../app.js";
import { prisma } from "../config/db.js";

const request = supertest(app);

const owner = {
  name: "Version Owner",
  username: "versionowner",
  email: "versionowner@example.com",
  password: "password123",
};

const editor = {
  name: "Version Editor",
  username: "versioneditor",
  email: "versioneditor@example.com",
  password: "password123",
};

const viewer = {
  name: "Version Viewer",
  username: "versionviewer",
  email: "versionviewer@example.com",
  password: "password123",
};

const outsider = {
  name: "Version Outsider",
  username: "versionoutsider",
  email: "versionoutsider@example.com",
  password: "password123",
};

let ownerToken: string;
let editorToken: string;
let viewerToken: string;
let outsiderToken: string;
let ownerId: string;
let editorId: string;
let viewerId: string;
let documentId: string;
let versionId: string;

function createVersionContent(
  title: string,
  bodyText = "Historical document body",
): string {
  const ydoc = new Y.Doc();

  ydoc.getMap<string | number>("meta").set("title", title);

  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();

  text.insert(0, bodyText);
  paragraph.insert(0, [text]);

  ydoc.getXmlFragment("default").insert(0, [paragraph]);

  const content = Buffer.from(Y.encodeStateAsUpdate(ydoc)).toString("base64");

  ydoc.destroy();

  return content;
}

function readTitleFromContent(content: string): string | undefined {
  const ydoc = new Y.Doc();

  Y.applyUpdate(ydoc, Buffer.from(content, "base64"));

  const title = ydoc.getMap<string | number>("meta").get("title");

  ydoc.destroy();

  return typeof title === "string" ? title : undefined;
}

function readPermissionsVersionFromContent(
  content: string,
): number | undefined {
  const ydoc = new Y.Doc();

  Y.applyUpdate(ydoc, Buffer.from(content, "base64"));

  const version = ydoc
    .getMap<string | number>("meta")
    .get("permissionsVersion");

  ydoc.destroy();

  return typeof version === "number" ? version : undefined;
}

function readBodyFromContent(content: string): string {
  const ydoc = new Y.Doc();

  Y.applyUpdate(ydoc, Buffer.from(content, "base64"));

  const body = ydoc.getXmlFragment("default").toString();

  ydoc.destroy();

  return body;
}

async function waitForPermissionsVersion(
  targetDocumentId: string,
  expectedVersion: number,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const document = await prisma.document.findUnique({
      where: { id: targetDocumentId },
      select: { content: true },
    });

    if (document?.content) {
      const ydoc = new Y.Doc();

      try {
        Y.applyUpdate(ydoc, Buffer.from(document.content, "base64"));

        if (
          ydoc.getMap<string | number>("meta").get("permissionsVersion") ===
          expectedVersion
        ) {
          return;
        }
      } catch {
        // Wait for the collaboration update to finish persisting.
      } finally {
        ydoc.destroy();
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(
    `Document ${targetDocumentId} did not persist permissionsVersion ${expectedVersion} within ${timeoutMs}ms`,
  );
}

const versionContent = createVersionContent("Historical Version Title");

beforeAll(async () => {
  await prisma.user.deleteMany({
    where: {
      email: {
        in: [owner.email, editor.email, viewer.email, outsider.email],
      },
    },
  });

  const [ownerRes, editorRes, viewerRes, outsiderRes] = await Promise.all([
    request.post("/api/auth/register").send(owner),
    request.post("/api/auth/register").send(editor),
    request.post("/api/auth/register").send(viewer),
    request.post("/api/auth/register").send(outsider),
  ]);

  expect(ownerRes.status).toBe(201);
  expect(editorRes.status).toBe(201);
  expect(viewerRes.status).toBe(201);
  expect(outsiderRes.status).toBe(201);

  ownerToken = ownerRes.body.token;
  editorToken = editorRes.body.token;
  viewerToken = viewerRes.body.token;
  outsiderToken = outsiderRes.body.token;

  ownerId = ownerRes.body.user.id;
  editorId = editorRes.body.user.id;
  viewerId = viewerRes.body.user.id;

  const docRes = await request
    .post("/api/document")
    .set("Authorization", `Bearer ${ownerToken}`)
    .send({ title: "Version Test Doc" });

  expect(docRes.status).toBe(201);

  documentId = docRes.body.id;

  const editorCollaboratorRes = await request
    .post(`/api/document/${documentId}/collaborator`)
    .set("Authorization", `Bearer ${ownerToken}`)
    .send({
      userId: editorId,
      role: "EDITOR",
    });

  expect([200, 201]).toContain(editorCollaboratorRes.status);

  await waitForPermissionsVersion(documentId, 1);

  const viewerCollaboratorRes = await request
    .post(`/api/document/${documentId}/collaborator`)
    .set("Authorization", `Bearer ${ownerToken}`)
    .send({
      userId: viewerId,
      role: "VIEWER",
    });

  expect([200, 201]).toContain(viewerCollaboratorRes.status);

  await waitForPermissionsVersion(documentId, 2);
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

describe("Versions", () => {
  describe("GET /api/version/:documentId", () => {
    beforeAll(async () => {
      const version = await prisma.documentVersion.create({
        data: {
          documentId,
          authorId: ownerId,
          title: "Historical Version Title",
          content: versionContent,
        },
      });

      versionId = version.id;
    });

    it("should allow owner to get versions", async () => {
      const res = await request
        .get(`/api/version/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThan(0);
    });

    it("should allow editor to get versions", async () => {
      const res = await request
        .get(`/api/version/${documentId}`)
        .set("Authorization", `Bearer ${editorToken}`);

      expect(res.status).toBe(200);
    });

    it("should allow viewer to get versions", async () => {
      const res = await request
        .get(`/api/version/${documentId}`)
        .set("Authorization", `Bearer ${viewerToken}`);

      expect(res.status).toBe(200);
    });

    it("should reject outsider from getting versions", async () => {
      const res = await request
        .get(`/api/version/${documentId}`)
        .set("Authorization", `Bearer ${outsiderToken}`);

      expect(res.status).toBe(403);
    });

    it("should reject unauthenticated request", async () => {
      const res = await request.get(`/api/version/${documentId}`);

      expect(res.status).toBe(401);
    });

    it("should preserve version snapshots when their author deletes their account", async () => {
      const tempUser = await prisma.user.create({
        data: {
          name: "Deleted Author",
          username: "deletedversionauthor",
          email: "deletedversionauthor@example.com",
          password: "hashed-password",
        },
      });

      const authoredVersion = await prisma.documentVersion.create({
        data: {
          documentId,
          authorId: tempUser.id,
          title: "Version By Deleted User",
          content: versionContent,
        },
      });

      try {
        await prisma.user.delete({ where: { id: tempUser.id } });

        const res = await request
          .get(`/api/version/${documentId}`)
          .set("Authorization", `Bearer ${ownerToken}`);

        expect(res.status).toBe(200);

        const kept = res.body.find(
          (v: { id: string }) => v.id === authoredVersion.id,
        );

        expect(kept).toBeDefined();
        expect(kept.authorId).toBeNull();
        expect(kept.author).toBeNull();
      } finally {
        await prisma.documentVersion
          .delete({ where: { id: authoredVersion.id } })
          .catch(() => {});
        await prisma.user
          .delete({ where: { id: tempUser.id } })
          .catch(() => {});
      }
    });
  });

  describe("PUT /api/version/:id/restore", () => {
    it("should reject unauthenticated request", async () => {
      const res = await request.put(`/api/version/${versionId}/restore`);

      expect(res.status).toBe(401);
    });

    it("should allow owner to restore a version", async () => {
      const res = await request
        .put(`/api/version/${versionId}/restore`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
    });

    it("should allow editor to restore a version", async () => {
      const res = await request
        .put(`/api/version/${versionId}/restore`)
        .set("Authorization", `Bearer ${editorToken}`);

      expect(res.status).toBe(200);
    });

    it("should save a pre-restore snapshot before overwriting different content", async () => {
      const tempDoc = await prisma.document.create({
        data: {
          title: "Pre-restore Backup Doc",
          ownerId,
          content: createVersionContent(
            "Pre-restore Backup Doc",
            "Latest unsaved edits",
          ),
        },
      });

      try {
        const oldVersion = await prisma.documentVersion.create({
          data: {
            documentId: tempDoc.id,
            authorId: ownerId,
            title: "Pre-restore Backup Doc",
            content: createVersionContent(
              "Pre-restore Backup Doc",
              "Older body",
            ),
          },
        });

        const res = await request
          .put(`/api/version/${oldVersion.id}/restore`)
          .set("Authorization", `Bearer ${ownerToken}`);

        expect(res.status).toBe(200);

        const versions = await prisma.documentVersion.findMany({
          where: { documentId: tempDoc.id },
          orderBy: { createdAt: "desc" },
        });

        const restored = versions.find((v) =>
          v.changeSummary?.startsWith("Restored from version"),
        );
        const backup = versions.find(
          (v) => v.changeSummary === "Saved automatically before restore",
        );

        expect(restored).toBeDefined();
        expect(backup).toBeDefined();
        expect(readBodyFromContent(backup!.content)).toContain(
          "Latest unsaved edits",
        );
        expect(readBodyFromContent(restored!.content)).toContain("Older body");
        expect(backup!.createdAt.getTime()).toBeLessThan(
          restored!.createdAt.getTime(),
        );
      } finally {
        await prisma.document.delete({ where: { id: tempDoc.id } });
      }
    });

    it("backs up unsaved edits when restoring an open document", async () => {
      const doc = await prisma.document.create({
        data: {
          title: "Live Restore Doc",
          ownerId,
          content: createVersionContent("Live Restore Doc", "Saved body"),
        },
      });
      const oldVersion = await prisma.documentVersion.create({
        data: {
          documentId: doc.id,
          authorId: ownerId,
          title: "Live Restore Doc",
          content: createVersionContent("Live Restore Doc", "Older body"),
        },
      });
      const connection =
        await collaborationServer.hocuspocus.openDirectConnection(doc.id);

      try {
        await connection.transact((liveDoc) => {
          const fragment = liveDoc.getXmlFragment("default");
          const paragraph = new Y.XmlElement("paragraph");
          paragraph.insert(0, [new Y.XmlText("Unsaved live edit")]);
          fragment.insert(fragment.length, [paragraph]);
        });

        const res = await request
          .put(`/api/version/${oldVersion.id}/restore`)
          .set("Authorization", `Bearer ${ownerToken}`);
        expect(res.status).toBe(200);

        let live = "";
        await connection.transact((liveDoc) => {
          live = liveDoc.getXmlFragment("default").toString();
        });
        expect(live).toContain("Older body");
        expect(live).not.toContain("Unsaved live edit");

        const backup = await prisma.documentVersion.findFirstOrThrow({
          where: {
            documentId: doc.id,
            changeSummary: "Saved automatically before restore",
          },
        });
        expect(readBodyFromContent(backup.content)).toContain(
          "Unsaved live edit",
        );
      } finally {
        await connection.disconnect();
        await prisma.document.delete({ where: { id: doc.id } });
      }
    });

    it("should preserve the current document title, permissionsVersion, and historical body when restoring", async () => {
      const currentTitle = "Current Title Must Survive Restore";

      const updateTitleRes = await request
        .put(`/api/document/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ title: currentTitle });

      expect(updateTitleRes.status).toBe(200);
      expect(updateTitleRes.body.title).toBe(currentTitle);

      const restoreRes = await request
        .put(`/api/version/${versionId}/restore`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.title).toBe(currentTitle);

      expect(readTitleFromContent(restoreRes.body.content)).toBe(currentTitle);
      expect(readPermissionsVersionFromContent(restoreRes.body.content)).toBe(
        2,
      );

      expect(readBodyFromContent(restoreRes.body.content)).toContain(
        "Historical document body",
      );

      const databaseDocument = await prisma.document.findUnique({
        where: { id: documentId },
        select: {
          title: true,
          content: true,
        },
      });

      expect(databaseDocument).not.toBeNull();
      expect(databaseDocument?.title).toBe(currentTitle);
      expect(databaseDocument?.content).toBe(restoreRes.body.content);

      expect(readTitleFromContent(databaseDocument!.content)).toBe(
        currentTitle,
      );
      expect(readPermissionsVersionFromContent(databaseDocument!.content)).toBe(
        2,
      );

      expect(readBodyFromContent(databaseDocument!.content)).toContain(
        "Historical document body",
      );

      const restoreSnapshot = await prisma.documentVersion.findFirst({
        where: {
          documentId,
          changeSummary: {
            startsWith: "Restored from version",
          },
        },
        orderBy: {
          createdAt: "desc",
        },
      });

      expect(restoreSnapshot).not.toBeNull();
      expect(restoreSnapshot?.authorId).toBe(ownerId);
      expect(restoreSnapshot?.title).toBe(currentTitle);
      expect(restoreSnapshot?.content).toBe(databaseDocument!.content);
    });

    it("should return 400 when restoring a version with corrupted content", async () => {
      const corruptVersion = await prisma.documentVersion.create({
        data: {
          documentId,
          authorId: ownerId,
          title: "Corrupt Version",
          content: "not-valid-yjs-base64!!!",
        },
      });

      try {
        const res = await request
          .put(`/api/version/${corruptVersion.id}/restore`)
          .set("Authorization", `Bearer ${ownerToken}`);

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("VALIDATION_ERROR");
      } finally {
        await prisma.documentVersion.delete({
          where: { id: corruptVersion.id },
        });
      }
    });

    it("should reject viewer from restoring a version", async () => {
      const res = await request
        .put(`/api/version/${versionId}/restore`)
        .set("Authorization", `Bearer ${viewerToken}`);

      expect(res.status).toBe(403);
    });

    it("should reject outsider from restoring a version", async () => {
      const res = await request
        .put(`/api/version/${versionId}/restore`)
        .set("Authorization", `Bearer ${outsiderToken}`);

      expect(res.status).toBe(403);
    });

    it("should return 404 for non-existent version", async () => {
      const res = await request
        .put("/api/version/nonexistentid/restore")
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(404);
    });
  });

  describe("DELETE /api/version/:id", () => {
    it("should reject unauthenticated request", async () => {
      const res = await request.delete(`/api/version/${versionId}`);

      expect(res.status).toBe(401);
    });

    it("should reject editor from deleting a version", async () => {
      const res = await request
        .delete(`/api/version/${versionId}`)
        .set("Authorization", `Bearer ${editorToken}`);

      expect(res.status).toBe(403);
    });

    it("should reject outsider from deleting a version", async () => {
      const res = await request
        .delete(`/api/version/${versionId}`)
        .set("Authorization", `Bearer ${outsiderToken}`);

      expect(res.status).toBe(403);
    });

    it("should allow owner to delete a version", async () => {
      const res = await request
        .delete(`/api/version/${versionId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
    });

    it("should return 404 after deletion", async () => {
      const res = await request
        .delete(`/api/version/${versionId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(404);
    });
  });
});
