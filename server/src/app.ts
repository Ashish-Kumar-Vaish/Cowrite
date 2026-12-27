import express from "express";
import cors from "cors";
import helmet from "helmet";
import routes from "./routes.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { env } from "./config/env.js";
import cookieParser from "cookie-parser";

const app = express();

app.set("trust proxy", env.NODE_ENV === "production" ? 5 : 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);

app.use(
  cors({
    origin: env.FRONTEND_URL,
    methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
    credentials: true,
  }),
);

app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api", routes);

app.use(errorHandler);

export default app;
