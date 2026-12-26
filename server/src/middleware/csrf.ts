import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { ForbiddenError } from "../error.js";

const configuredOrigin = new URL(env.FRONTEND_URL).origin;

export const validateCsrfOrigin: RequestHandler = (req, _res, next) => {
  const requestOrigin = req.get("origin");

  if (!requestOrigin) {
    return next(new ForbiddenError("Missing request origin"));
  }

  let parsedOrigin: string;

  try {
    parsedOrigin = new URL(requestOrigin).origin;
  } catch {
    return next(new ForbiddenError("Invalid request origin"));
  }

  if (parsedOrigin !== configuredOrigin) {
    return next(new ForbiddenError("Invalid request origin"));
  }

  return next();
};
