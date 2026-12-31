import type { Context } from "hono";
import { ZodError } from "zod";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import * as HttpStatusPhrases from "@/lib/Shared/common/HttpStatusPhrases";
import { EmptyMessageContentError } from "@/lib/Whatsapp/domain/exceptions/EmptyMessageContentError";
import { InvalidMessageDataError } from "@/lib/Whatsapp/domain/exceptions/InvalidMessageDataError";
import { InvalidPhoneNumberError } from "@/lib/Whatsapp/domain/exceptions/InvalidPhoneNumberError";
import { RecipientNotFoundError } from "@/lib/Whatsapp/domain/exceptions/RecipientNotFoundError";

/** Maps message errors to a client response and rethrows anything else. */
export const toErrorResponse = (c: Context, error: unknown) => {
  if (
    error instanceof InvalidPhoneNumberError ||
    error instanceof InvalidMessageDataError ||
    error instanceof EmptyMessageContentError ||
    error instanceof ZodError
  ) {
    return c.json(
      { status: HttpStatusPhrases.BAD_REQUEST, message: error.message },
      HttpStatusCodes.BAD_REQUEST,
    );
  }

  if (error instanceof RecipientNotFoundError) {
    return c.json(
      { status: HttpStatusPhrases.NOT_FOUND, message: error.message },
      HttpStatusCodes.NOT_FOUND,
    );
  }

  throw error;
};
