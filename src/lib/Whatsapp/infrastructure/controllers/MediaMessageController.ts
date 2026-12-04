import type { Context } from "hono";
import type { ServicesContainer } from "@/lib/Shared/infrastructure/services/createServicesContainer";
import { mediaMessageSchema } from "@/lib/Whatsapp/infrastructure/schemas/whatsappSchemas";
import { validateInstanceId } from "../WhatsappClient";

export class MediaMessageController {
  async run(c: Context) {
    const instanceId = c.req.param("instanceId") ?? "";
    validateInstanceId(instanceId);
    const payload = mediaMessageSchema.parse(await c.req.json());
    const providerMessageId = await (
      c.get("services") as ServicesContainer
    ).whatsapp.mediaMessage.run(payload, instanceId);
    return c.json(
      { status: "OK", message: "Message sent successfully", providerMessageId },
      200,
    );
  }
}
