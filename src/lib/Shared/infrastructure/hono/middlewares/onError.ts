import type { ErrorHandler } from "hono";
import type { ContentfulStatusCode, StatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import { env } from "@/lib/Shared/infrastructure/config/env";
import { InvalidMessageDataError } from "@/lib/Whatsapp/domain/exceptions/InvalidMessageDataError";
import { RecipientNotFoundError } from "@/lib/Whatsapp/domain/exceptions/RecipientNotFoundError";
import { WhatsappClientIsNotReadyError } from "@/lib/Whatsapp/domain/exceptions/WhatsappClientIsNotReadyError";

const isProd = env?.NODE_ENV === "production";

export const onError: ErrorHandler = (err, c) => {
  if (err instanceof WhatsappClientIsNotReadyError) {
    c.header("Retry-After", "5");
    return c.json(
      { message: err.message },
      HttpStatusCodes.SERVICE_UNAVAILABLE,
    );
  }
  if (err instanceof RecipientNotFoundError)
    return c.json({ message: err.message }, HttpStatusCodes.NOT_FOUND);
  if (!isProd) console.error(err);
  const currentStatus =
    "status" in err ? (err.status as StatusCode) : c.res.status;

  const isInvalidRequest =
    err instanceof SyntaxError ||
    err instanceof ZodError ||
    err instanceof InvalidMessageDataError;
  const statusCode = isInvalidRequest
    ? HttpStatusCodes.BAD_REQUEST
    : currentStatus !== HttpStatusCodes.OK
      ? currentStatus
      : HttpStatusCodes.INTERNAL_SERVER_ERROR;
  const response: { message: string; stack?: string } = {
    message:
      err instanceof SyntaxError
        ? "Invalid JSON body"
        : err instanceof ZodError
          ? "Invalid request body"
          : isProd && !isInvalidRequest
            ? "Internal Server Error"
            : err.message,
  };

  if (!isProd && !isInvalidRequest) response.stack = err.stack;

  return c.json(response, statusCode as ContentfulStatusCode);
};
