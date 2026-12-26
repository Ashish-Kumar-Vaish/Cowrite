import type { NextFunction, Request, Response } from "express";
import { authService } from "./auth.service.js";
import type { RegisterInput, LoginInput } from "./auth.schema.js";
import type { AuthRequest } from "../../middleware/auth.js";
import { UnauthorizedError } from "../../error.js";
import {
  clearRefreshCookie,
  extractTokenMeta,
  REFRESH_COOKIE_NAME,
  setRefreshCookie,
} from "../../utils/auth.utils.js";

export const authController = {
  async register(req: Request, res: Response, next: NextFunction) {
    try {
      const data = req.body as RegisterInput;

      const { refreshToken, ...result } = await authService.register(
        data,
        extractTokenMeta(req),
      );

      setRefreshCookie(res, refreshToken);

      return res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  },

  async login(req: Request, res: Response, next: NextFunction) {
    try {
      const data = req.body as LoginInput;

      const { refreshToken, ...result } = await authService.login(
        data,
        extractTokenMeta(req),
      );

      setRefreshCookie(res, refreshToken);

      return res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  },

  async refresh(req: Request, res: Response, next: NextFunction) {
    try {
      const presentedToken = (req.cookies as Record<string, string>)?.[
        REFRESH_COOKIE_NAME
      ];

      if (!presentedToken) {
        throw new UnauthorizedError("Missing refresh token");
      }

      const { accessToken, refreshToken } = await authService.refresh(
        presentedToken,
        extractTokenMeta(req),
      );

      setRefreshCookie(res, refreshToken);

      return res.status(200).json({ token: accessToken });
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        clearRefreshCookie(res);
      }

      next(error);
    }
  },

  async getMe(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const user = await authService.getMe(req.userId!);

      return res.status(200).json(user);
    } catch (error) {
      next(error);
    }
  },

  async logout(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const presentedRefreshToken = (req.cookies as Record<string, string>)?.[
        REFRESH_COOKIE_NAME
      ];

      await authService.logout(req.token!, presentedRefreshToken);
      clearRefreshCookie(res);

      return res.status(200).json({ message: "Logged out successfully" });
    } catch (error) {
      next(error);
    }
  },

  async logoutAll(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await authService.logoutAll(req.userId!);
      clearRefreshCookie(res);

      return res.status(200).json({ message: "Logged out of all devices" });
    } catch (error) {
      next(error);
    }
  },
};
