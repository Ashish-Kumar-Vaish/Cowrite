import { z } from "zod";

export const createCommentSchema = z.object({
  content: z.string().trim().min(1).max(500),
  parentId: z.string().nullish(),
  selectedText: z.string().max(2000).nullish(),
  fromPos: z.number().int().min(0).nullish(),
  toPos: z.number().int().min(0).nullish(),
});

export const updateCommentSchema = z.object({
  content: z.string().trim().min(1).max(500),
});

export type CreateCommentInput = z.infer<typeof createCommentSchema>;
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>;
