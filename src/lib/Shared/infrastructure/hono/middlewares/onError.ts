import type { ErrorHandler } from "hono";
import type { ContentfulStatusCode, StatusCode } from "hono/utils/http-status";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import { env } from "@/lib/Shared/infrastructure/config/env";

const isProd = env?.NODE_ENV === "production";

export const onError: ErrorHandler = (err, c) => {
  const currentStatus =
    "status" in err ? (err.status as StatusCode) : c.res.status;

  const isInvalidJson = err instanceof SyntaxError;
  const statusCode = isInvalidJson
    ? HttpStatusCodes.BAD_REQUEST
    : currentStatus !== HttpStatusCodes.OK
      ? currentStatus
      : HttpStatusCodes.INTERNAL_SERVER_ERROR;
  const response: { message: string; stack?: string } = {
    message: isInvalidJson
      ? "Invalid JSON body"
      : isProd
        ? "Internal Server Error"
        : err.message,
  };

  if (!isProd && !isInvalidJson) response.stack = err.stack;

  return c.json(response, statusCode as ContentfulStatusCode);
};
