import type { Context, TypedResponse } from "hono";
import type { StatusCode } from "hono/utils/http-status";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import * as HttpStatusPhrases from "@/lib/Shared/common/HttpStatusPhrases";
import type {
  Controller,
  ControllerResponse,
} from "@/lib/Shared/infrastructure/controllers/Controller";
import type { ServicesContainer } from "@/lib/Shared/infrastructure/services/createServicesContainer";
import { sendMessageSchema } from "@/lib/Whatsapp/infrastructure/schemas/whatsappSchemas";
import { validateInstanceId } from "@/lib/Whatsapp/infrastructure/WhatsappClient";
import { toErrorResponse } from "./errorResponse";

export class SendMessageController implements Controller {
  async run(
    c: Context,
  ): Promise<Response & TypedResponse<ControllerResponse, StatusCode, "json">> {
    try {
      const services = c.get("services") as ServicesContainer;
      const payload = sendMessageSchema.parse(await c.req.json());
      const instanceId = c.req.param?.("instanceId");
      if (instanceId) validateInstanceId(instanceId);

      await services.whatsapp.sendMessage.run(
        payload.chatId,
        payload.message,
        instanceId,
      );

      return c.json(
        {
          status: HttpStatusPhrases.OK,
          message: "Message sent successfully",
          data: payload,
        },
        HttpStatusCodes.OK,
      );
    } catch (error) {
      return toErrorResponse(c, error);
    }
  }
}
