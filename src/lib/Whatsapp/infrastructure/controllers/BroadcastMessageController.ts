import type { Context, TypedResponse } from "hono";
import type { StatusCode } from "hono/utils/http-status";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import * as HttpStatusPhrases from "@/lib/Shared/common/HttpStatusPhrases";
import { env } from "@/lib/Shared/infrastructure/config/env";
import type {
  Controller,
  ControllerResponse,
} from "@/lib/Shared/infrastructure/controllers/Controller";
import type { ServicesContainer } from "@/lib/Shared/infrastructure/services/createServicesContainer";
import { EmptyMessageContentError } from "@/lib/Whatsapp/domain/exceptions/EmptyMessageContentError";
import { InvalidMessageDataError } from "@/lib/Whatsapp/domain/exceptions/InvalidMessageDataError";
import { InvalidPhoneNumberError } from "@/lib/Whatsapp/domain/exceptions/InvalidPhoneNumberError";
import { broadcastMessageSchema } from "@/lib/Whatsapp/infrastructure/schemas/whatsappSchemas";
import { broadcastQueue } from "@/lib/Whatsapp/infrastructure/services/BroadcastQueue";
import { validateInstanceId } from "@/lib/Whatsapp/infrastructure/WhatsappClient";

export class BroadcastMessageController implements Controller {
  async run(
    c: Context,
  ): Promise<Response & TypedResponse<ControllerResponse, StatusCode, "json">> {
    try {
      const services = c.get("services") as ServicesContainer;
      const payload = broadcastMessageSchema.parse(await c.req.json());
      const instanceId = c.req.param?.("instanceId");
      if (instanceId) validateInstanceId(instanceId);

      const durable = services.broadcastQueue;
      if (durable) {
        const job = await durable.enqueue(
          instanceId ?? "default",
          payload.chatIds,
          payload.message,
        );
        return c.json(
          { status: "queued", jobId: job.id },
          HttpStatusCodes.ACCEPTED,
        );
      }
      const job = broadcastQueue.enqueue(() =>
        services.whatsapp.broadcastMessage.run(
          payload.chatIds,
          payload.message,
          env.BROADCAST_DELAY_MS,
          instanceId,
        ),
      );

      return c.json(
        {
          status: "queued",
          jobId: job.id,
        },
        HttpStatusCodes.ACCEPTED,
      );
    } catch (error) {
      if (
        error instanceof InvalidPhoneNumberError ||
        error instanceof InvalidMessageDataError ||
        error instanceof EmptyMessageContentError
      ) {
        return c.json(
          { status: HttpStatusPhrases.BAD_REQUEST, message: error.message },
          HttpStatusCodes.BAD_REQUEST,
        );
      }

      if (error instanceof Error && error.name === "ZodError") {
        return c.json(
          { status: HttpStatusPhrases.BAD_REQUEST, message: error.message },
          HttpStatusCodes.BAD_REQUEST,
        );
      }

      throw error;
    }
  }
}
