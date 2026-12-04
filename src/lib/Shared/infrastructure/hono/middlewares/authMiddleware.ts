import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import * as HttpStatusPhrases from "@/lib/Shared/common/HttpStatusPhrases";
import { env } from "@/lib/Shared/infrastructure/config/env";

const PUBLIC_PATHS = [
  "/api/v1",
  "/api/v1/health",
  "/api/v1/health/live",
  "/api/v1/health/ready",
  "/api/v1/metrics",
  "/api/v1/openapi.json",
  "/api/v1/docs",
];

const matchesApiKey = (apiKey: string): boolean => {
  const providedKey = Buffer.from(apiKey);
  const expectedKey = Buffer.from(env.API_KEY);

  return (
    providedKey.length === expectedKey.length &&
    timingSafeEqual(providedKey, expectedKey)
  );
};

export const authMiddleware: MiddlewareHandler = async (c, next) => {
  const requestPath = c.req.path.replace(/\/$/, "");

  if (
    (c.req.method === "GET" || c.req.method === "HEAD") &&
    PUBLIC_PATHS.includes(requestPath)
  ) {
    await next();
    return;
  }

  const apiKey = c.req.header("x-api-key");

  if (!apiKey || !matchesApiKey(apiKey)) {
    return c.json(
      { message: HttpStatusPhrases.UNAUTHORIZED },
      HttpStatusCodes.UNAUTHORIZED,
    );
  }

  c.set("authenticated", true);
  await next();
};
