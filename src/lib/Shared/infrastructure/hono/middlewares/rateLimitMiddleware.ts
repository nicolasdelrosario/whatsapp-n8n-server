import type { MiddlewareHandler } from "hono";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import * as HttpStatusPhrases from "@/lib/Shared/common/HttpStatusPhrases";
import { env } from "@/lib/Shared/infrastructure/config/env";

type Window = {
  count: number;
  resetAt: number;
};

const windows = new Map<string, Window>();

export const rateLimitMiddleware: MiddlewareHandler = async (c, next) => {
  const apiKey = c.req.header("x-api-key");

  if (!apiKey) {
    await next();
    return;
  }

  const now = Date.now();
  const current = windows.get(apiKey);
  const window =
    !current || current.resetAt <= now
      ? { count: 0, resetAt: now + env.RATE_LIMIT_WINDOW_MS }
      : current;

  window.count += 1;
  windows.set(apiKey, window);

  if (window.count > env.RATE_LIMIT_MAX_REQUESTS) {
    c.header("Retry-After", String(Math.ceil((window.resetAt - now) / 1000)));
    return c.json(
      { message: HttpStatusPhrases.TOO_MANY_REQUESTS },
      HttpStatusCodes.TOO_MANY_REQUESTS,
    );
  }

  await next();
};
