import { Hono } from "hono";
import { logger } from "hono/logger";
import { idempotencyMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/idempotencyMiddleware";
import { notFound } from "@/lib/Shared/infrastructure/hono/middlewares/notFound";
import { observabilityMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/observabilityMiddleware";
import { onError } from "@/lib/Shared/infrastructure/hono/middlewares/onError";
import { rateLimitMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/rateLimitMiddleware";
import { servicesMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/servicesMiddleware";
import { authMiddleware } from "./middlewares/authMiddleware";

export const createRouter = () => {
  return new Hono().basePath("/api/v1/");
};

export const createApp = () => {
  const app = createRouter();

  app.use(logger());
  app.use("*", observabilityMiddleware);
  app.use("*", servicesMiddleware);
  app.use("*", authMiddleware);
  app.use("*", rateLimitMiddleware);
  app.use("*", idempotencyMiddleware);

  app.notFound(notFound);
  app.onError(onError);

  return app;
};
