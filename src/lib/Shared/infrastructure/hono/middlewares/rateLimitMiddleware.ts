import type { MiddlewareHandler } from "hono";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import * as HttpStatusPhrases from "@/lib/Shared/common/HttpStatusPhrases";
import { env } from "@/lib/Shared/infrastructure/config/env";

type Window = {
  count: number;
  resetAt: number;
};

export const createRateLimitMiddleware = (): MiddlewareHandler => {
  let window: Window = { count: 0, resetAt: 0 };

  return async (c, next) => {
    if (!c.get("authenticated")) {
      await next();
      return;
    }

    const now = Date.now();
    if (window.resetAt <= now) {
      window = { count: 0, resetAt: now + env.RATE_LIMIT_WINDOW_MS };
    }

    if (window.count >= env.RATE_LIMIT_MAX_REQUESTS) {
      c.header("Retry-After", String(Math.ceil((window.resetAt - now) / 1000)));
      return c.json(
        { message: HttpStatusPhrases.TOO_MANY_REQUESTS },
        HttpStatusCodes.TOO_MANY_REQUESTS,
      );
    }

    window.count += 1;
    await next();
  };
};
