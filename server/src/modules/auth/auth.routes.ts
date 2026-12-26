import { Router } from "express";
import { authController } from "./auth.controller.js";
import { authenticate } from "../../middleware/auth.js";
import { validate } from "../../middleware/validate.js";
import { registerSchema, loginSchema } from "./auth.schema.js";
import {
  loginAccountLimiter,
  loginLimiter,
  refreshLimiter,
  registerLimiter,
} from "../../middleware/rateLimiter.js";
import { validateCsrfOrigin } from "../../middleware/csrf.js";

const router = Router();

router.post(
  "/register",
  registerLimiter,
  validate(registerSchema),
  authController.register,
);
router.post(
  "/login",
  loginLimiter,
  validate(loginSchema),
  loginAccountLimiter,
  authController.login,
);
router.post(
  "/refresh",
  validateCsrfOrigin,
  refreshLimiter,
  authController.refresh,
);
router.post("/logout", authenticate, authController.logout);
router.post("/logout-all", authenticate, authController.logoutAll);
router.get("/me", authenticate, authController.getMe);

export default router;
