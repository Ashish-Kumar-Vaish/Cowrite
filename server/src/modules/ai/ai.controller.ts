import type { Response, NextFunction } from "express";
import type { AuthRequest } from "../../middleware/auth.js";
import { aiService } from "./ai.service.js";
import {
  RateLimitError,
  ServiceUnavailableError,
  ValidationError,
} from "../../error.js";

export const aiController = {
  async improveWriting(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { text } = req.body as { text: string };

      const abortController = new AbortController();

      res.on("close", () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const stream = await aiService.getWritingImprovementStream(
        req.userId!,
        text,
        abortController.signal,
      );

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders();

      for await (const chunk of stream) {
        if (abortController.signal.aborted || res.writableEnded) {
          break;
        }

        if (chunk.text) {
          res.write(`data: ${JSON.stringify({ text: chunk.text })}\n\n`);
        }
      }

      if (!abortController.signal.aborted && !res.writableEnded) {
        res.write("data: [DONE]\n\n");
        res.end();
      }
    } catch (error) {
      let responseError: Error =
        error instanceof Error ? error : new Error(String(error));

      const status =
        error && typeof error === "object" && "status" in error
          ? error.status
          : undefined;

      if (status === 503) {
        responseError = new ServiceUnavailableError(
          "The AI is currently experiencing high demand. Please wait a moment and try again.",
        );
      } else if (status === 400 || status === 401 || status === 403) {
        responseError = new ValidationError(
          "Gemini rejected your API key. Check it in Settings.",
        );
      } else if (status === 429) {
        responseError = new RateLimitError(
          "Your Gemini quota is exhausted. Try again later.",
        );
      }

      if (!res.headersSent) {
        next(responseError);
      } else if (!res.writableEnded) {
        res.write(
          `data: ${JSON.stringify({ error: responseError.message ?? "Internal error" })}\n\n`,
        );

        res.end();
      }
    }
  },
};
