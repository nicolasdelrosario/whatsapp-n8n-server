import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { recordRequest } from "@/lib/Shared/infrastructure/metrics/metrics";

export const observabilityMiddleware: MiddlewareHandler = async (c, next) => {
  c.header("X-Request-Id", c.req.header("x-request-id") ?? randomUUID());

  await next();
  recordRequest(c.req.method, c.res.status);
};
