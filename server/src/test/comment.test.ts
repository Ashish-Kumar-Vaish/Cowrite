import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as Y from "yjs";
import supertest from "supertest";
import app from "../app.js";
import { prisma } from "../config/db.js";
import { logger } from "../config/logger.js";

const request = supertest(app);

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
        // The collaboration update may not have been persisted yet.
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

const owner = {
  name: "Comment Owner",
  username: "commentowner",
  email: "commentowner@example.com",
  password: "password123",
};

const collaborator = {
  name: "Comment Collaborator",
  username: "commentcollab",
  email: "commentcollab@example.com",
  password: "password123",
};

const outsider = {
  name: "Comment Outsider",
  username: "commentoutsider",
  email: "commentoutsider@example.com",
  password: "password123",
};

let ownerToken: string;
let collaboratorToken: string;
let outsiderToken: string;
let collaboratorId: string;
let documentId: string;
let commentId: string;
let replyId: string;

beforeAll(async () => {
  await prisma.user.deleteMany({
    where: {
      email: {
        in: [owner.email, collaborator.email, outsider.email],
      },
    },
  });

  const [ownerRes, collabRes, outsiderRes] = await Promise.all([
    request.post("/api/auth/register").send(owner),
    request.post("/api/auth/register").send(collaborator),
    request.post("/api/auth/register").send(outsider),
  ]);

  expect(ownerRes.status).toBe(201);
  expect(collabRes.status).toBe(201);
  expect(outsiderRes.status).toBe(201);

  ownerToken = ownerRes.body.token;
  collaboratorToken = collabRes.body.token;
  outsiderToken = outsiderRes.body.token;

  collaboratorId = collabRes.body.user.id;

  const docRes = await request
    .post("/api/document")
    .set("Authorization", `Bearer ${ownerToken}`)
    .send({ title: "Comment Test Doc" });

  expect(docRes.status).toBe(201);

  documentId = docRes.body.id;

  const versionsBeforePermissionUpdate = await prisma.documentVersion.count({
    where: { documentId },
  });

  const collaborationErrorSpy = vi.spyOn(logger, "error");

  try {
    const collaboratorRes = await request
      .post(`/api/document/${documentId}/collaborator`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        userId: collaboratorId,
        role: "EDITOR",
      });

    expect([200, 201]).toContain(collaboratorRes.status);

    await waitForPermissionsVersion(documentId, 1);

    const versionsAfterPermissionUpdate = await prisma.documentVersion.count({
      where: { documentId },
    });

    expect(versionsAfterPermissionUpdate).toBe(versionsBeforePermissionUpdate);

    expect(collaborationErrorSpy).not.toHaveBeenCalled();
  } finally {
    collaborationErrorSpy.mockRestore();
  }
});

afterAll(async () => {
  await prisma.user.deleteMany({
    where: {
      email: {
        in: [owner.email, collaborator.email, outsider.email],
      },
    },
  });
});

describe("Comments", () => {
  describe("POST /api/comment/:documentId", () => {
    it("should reject whitespace-only comment content", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ content: "   " });

      expect(res.status).toBe(400);
    });

    it("should reject selectedText exceeding max length", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          content: "Valid comment",
          selectedText: "a".repeat(2001),
        });

      expect(res.status).toBe(400);
    });

    it("should allow owner to create a comment", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ content: "Owner comment" });

      expect(res.status).toBe(201);
      expect(res.body.content).toBe("Owner comment");

      commentId = res.body.id;
    });

    it("should allow collaborator to create a comment", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${collaboratorToken}`)
        .send({ content: "Collaborator comment" });

      expect(res.status).toBe(201);
    });

    it("should allow creating a reply", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          content: "Reply comment",
          parentId: commentId,
        });

      expect(res.status).toBe(201);
      expect(res.body.parentId).toBe(commentId);

      replyId = res.body.id;
    });

    it("should reject replying to a reply", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          content: "Reply to a reply",
          parentId: replyId,
        });

      expect(res.status).toBe(400);
    });

    it("should reject outsider from creating comment on private doc", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${outsiderToken}`)
        .send({ content: "Outsider comment" });

      expect(res.status).toBe(403);
    });

    it("should reject unauthenticated comment", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .send({ content: "Anonymous comment" });

      expect(res.status).toBe(401);
    });

    it("should reject comment with invalid parentId", async () => {
      const res = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          content: "Reply",
          parentId: "nonexistentid",
        });

      expect(res.status).toBe(404);
    });
  });

  describe("GET /api/comment/:documentId", () => {
    it("should allow owner to get comments", async () => {
      const res = await request
        .get(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });

    it("should return replies ordered by createdAt ascending", async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));

      const secondReplyRes = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${collaboratorToken}`)
        .send({
          content: "Second reply",
          parentId: commentId,
        });

      expect(secondReplyRes.status).toBe(201);

      const res = await request
        .get(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);

      const parent = (
        res.body as Array<{ id: string; replies: Array<{ id: string }> }>
      ).find((c) => c.id === commentId);

      expect(parent).toBeDefined();
      expect(parent!.replies.map((r) => r.id)).toEqual([
        replyId,
        secondReplyRes.body.id,
      ]);

      await prisma.comment.delete({ where: { id: secondReplyRes.body.id } });
    });

    it("should allow collaborator to get comments", async () => {
      const res = await request
        .get(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${collaboratorToken}`);

      expect(res.status).toBe(200);
    });

    it("should reject outsider from getting comments on private doc", async () => {
      const res = await request
        .get(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${outsiderToken}`);

      expect(res.status).toBe(403);
    });

    it("should reject unauthenticated get", async () => {
      const res = await request.get(`/api/comment/${documentId}`);

      expect(res.status).toBe(401);
    });
  });

  describe("PUT /api/comment/:id", () => {
    it("should allow author to update their comment", async () => {
      const res = await request
        .put(`/api/comment/${commentId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ content: "Updated comment" });

      expect(res.status).toBe(200);
      expect(res.body.content).toBe("Updated comment");
    });

    it("should reject non-author from updating comment", async () => {
      const res = await request
        .put(`/api/comment/${commentId}`)
        .set("Authorization", `Bearer ${collaboratorToken}`)
        .send({ content: "Hacked comment" });

      expect(res.status).toBe(403);
    });

    it("should reject unauthenticated update", async () => {
      const res = await request
        .put(`/api/comment/${commentId}`)
        .send({ content: "Hacked" });

      expect(res.status).toBe(401);
    });

    it("should return 404 when updating non-existent comment", async () => {
      const res = await request
        .put("/api/comment/nonexistentid")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ content: "..." });

      expect(res.status).toBe(404);
    });
  });

  describe("PUT /api/comment/:id/resolve", () => {
    it("should reject unauthenticated resolve", async () => {
      const res = await request.put(`/api/comment/${commentId}/resolve`);

      expect(res.status).toBe(401);
    });

    it("should return 404 when resolving non-existent comment", async () => {
      const res = await request
        .put("/api/comment/nonexistentid/resolve")
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(404);
    });

    it("should allow owner to resolve a comment", async () => {
      const res = await request
        .put(`/api/comment/${commentId}/resolve`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
      expect(res.body.resolved).toBe(true);
    });

    it("should allow owner to unresolve a comment", async () => {
      const res = await request
        .put(`/api/comment/${commentId}/resolve`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
      expect(res.body.resolved).toBe(false);
    });

    it("should reject collaborator from resolving comment", async () => {
      const res = await request
        .put(`/api/comment/${commentId}/resolve`)
        .set("Authorization", `Bearer ${collaboratorToken}`);

      expect(res.status).toBe(403);
    });
  });

  describe("DELETE /api/comment/:id", () => {
    it("should reject unauthenticated delete", async () => {
      const res = await request.delete(`/api/comment/${commentId}`);

      expect(res.status).toBe(401);
    });

    it("should return 404 when deleting non-existent comment", async () => {
      const res = await request
        .delete("/api/comment/nonexistentid")
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(404);
    });

    it("should allow author to delete their reply", async () => {
      const res = await request
        .delete(`/api/comment/${replyId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
    });

    it("should reject non-author from deleting comment", async () => {
      const res = await request
        .delete(`/api/comment/${commentId}`)
        .set("Authorization", `Bearer ${collaboratorToken}`);

      expect(res.status).toBe(403);
    });

    it("should allow owner to delete any comment on their document", async () => {
      const collabCommentRes = await request
        .post(`/api/comment/${documentId}`)
        .set("Authorization", `Bearer ${collaboratorToken}`)
        .send({ content: "To be deleted by owner" });

      const collabCommentId = collabCommentRes.body.id;

      const res = await request
        .delete(`/api/comment/${collabCommentId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
    });

    it("should allow author to delete their own comment", async () => {
      const res = await request
        .delete(`/api/comment/${commentId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
    });
  });

  describe("Comments on a public document", () => {
    let publicDocId: string;

    beforeAll(async () => {
      const res = await request
        .post("/api/document")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ title: "Public Comment Doc" });

      expect(res.status).toBe(201);

      publicDocId = res.body.id;

      const versionsBeforeVisibilityUpdate = await prisma.documentVersion.count(
        {
          where: { documentId: publicDocId },
        },
      );

      const collaborationErrorSpy = vi.spyOn(logger, "error");

      try {
        const visibilityRes = await request
          .put(`/api/document/${publicDocId}/visibility`)
          .set("Authorization", `Bearer ${ownerToken}`)
          .send({ isPublic: true });

        expect(visibilityRes.status).toBe(200);

        await waitForPermissionsVersion(publicDocId, 1);

        const versionsAfterVisibilityUpdate =
          await prisma.documentVersion.count({
            where: { documentId: publicDocId },
          });

        expect(versionsAfterVisibilityUpdate).toBe(
          versionsBeforeVisibilityUpdate,
        );

        expect(collaborationErrorSpy).not.toHaveBeenCalled();
      } finally {
        collaborationErrorSpy.mockRestore();
      }
    });

    it("should allow outsider to comment on a public document", async () => {
      const res = await request
        .post(`/api/comment/${publicDocId}`)
        .set("Authorization", `Bearer ${outsiderToken}`)
        .send({
          content: "Outsider comment on public doc",
        });

      expect(res.status).toBe(201);
    });

    it("should allow outsider to view comments on a public document", async () => {
      const res = await request
        .get(`/api/comment/${publicDocId}`)
        .set("Authorization", `Bearer ${outsiderToken}`);

      expect(res.status).toBe(200);
    });
  });
});

describe("Comments of deleted users", () => {
  it("keeps the comment and other people's replies", async () => {
    const make = (username: string) =>
      prisma.user.create({
        data: {
          name: username,
          username,
          email: `${username}@example.com`,
          password: "hashed-password",
        },
      });
    const owner = await make("keepowner");
    const leaver = await make("keepleaver");

    try {
      const doc = await prisma.document.create({
        data: { title: "Keep replies", ownerId: owner.id },
      });
      const parent = await prisma.comment.create({
        data: { content: "parent", documentId: doc.id, authorId: leaver.id },
      });
      const reply = await prisma.comment.create({
        data: {
          content: "reply",
          documentId: doc.id,
          authorId: owner.id,
          parentId: parent.id,
        },
      });

      await prisma.user.delete({ where: { id: leaver.id } });

      const kept = await prisma.comment.findUnique({
        where: { id: parent.id },
      });
      expect(kept?.authorId).toBeNull();
      expect(
        await prisma.comment.findUnique({ where: { id: reply.id } }),
      ).not.toBeNull();
    } finally {
      await prisma.user.deleteMany({
        where: { id: { in: [owner.id, leaver.id] } },
      });
    }
  });
});
