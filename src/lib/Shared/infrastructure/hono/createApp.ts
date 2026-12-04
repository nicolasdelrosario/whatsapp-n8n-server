import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { logger } from "hono/logger";
import { idempotencyMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/idempotencyMiddleware";
import { notFound } from "@/lib/Shared/infrastructure/hono/middlewares/notFound";
import { observabilityMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/observabilityMiddleware";
import { onError } from "@/lib/Shared/infrastructure/hono/middlewares/onError";
import { createRateLimitMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/rateLimitMiddleware";
import { servicesMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/servicesMiddleware";
import { createServicesContainer } from "@/lib/Shared/infrastructure/services/createServicesContainer";
import { authMiddleware } from "./middlewares/authMiddleware";

export const createRouter = () => {
  return new Hono().basePath("/api/v1/");
};

export const createApp = (services = createServicesContainer()) => {
  const app = createRouter();

  app.use(logger());
  app.use("*", observabilityMiddleware);
  app.use("*", servicesMiddleware(services));
  app.use("*", authMiddleware);
  app.use("*", createRateLimitMiddleware());
  app.use(
    "*",
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => c.json({ message: "Request body exceeds 256 KiB" }, 413),
    }),
  );
  app.use("*", idempotencyMiddleware);

  app.notFound(notFound);
  app.onError(onError);

  return app;
};
