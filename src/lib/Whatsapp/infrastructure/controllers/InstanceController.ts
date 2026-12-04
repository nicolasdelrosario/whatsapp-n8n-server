import type { Context } from "hono";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import { getGatewayStore } from "@/lib/Shared/infrastructure/stores/GatewayStore";
import { InvalidMessageDataError } from "../../domain/exceptions/InvalidMessageDataError";
import { readStoredMedia } from "../services/WebhookService";
import { validateInstanceId, whatsappClientManager } from "../WhatsappClient";

const instanceId = (c: Context) => c.req.param("instanceId") ?? "";

export class InstanceController {
  async status(c: Context) {
    try {
      return c.json(
        {
          status: whatsappClientManager.getStatus(instanceId(c)),
          service: "whatsapp",
          timestamp: new Date().toISOString(),
        },
        HttpStatusCodes.OK,
      );
    } catch (error) {
      return c.json(
        {
          message:
            error instanceof Error ? error.message : "Invalid instanceId",
        },
        HttpStatusCodes.BAD_REQUEST,
      );
    }
  }

  async qr(c: Context) {
    try {
      const id = instanceId(c);
      const status = whatsappClientManager.getStatus(id);
      const qrCode = whatsappClientManager.getQrCode(id);
      if (status === "ready")
        return c.json(
          { message: "Whatsapp is already connected", status },
          HttpStatusCodes.OK,
        );
      if (!qrCode)
        return c.json(
          { message: "QR code not available yet. Please try again.", status },
          HttpStatusCodes.ACCEPTED,
        );
      return c.json(
        { message: "Scan this QR code with WhatsApp", status, qrCode },
        HttpStatusCodes.OK,
      );
    } catch (error) {
      return c.json(
        {
          message:
            error instanceof Error ? error.message : "Invalid instanceId",
        },
        HttpStatusCodes.BAD_REQUEST,
      );
    }
  }

  async connect(c: Context) {
    const id = validateInstanceId(instanceId(c));
    await getGatewayStore()?.saveInstance(id);
    void whatsappClientManager.connect(id).catch((error) => {
      console.error(`Failed to connect WhatsApp instance ${id}:`, error);
    });

    return c.json(
      { status: whatsappClientManager.getStatus(id), instanceId: id },
      HttpStatusCodes.ACCEPTED,
    );
  }

  async disconnect(c: Context) {
    const id = instanceId(c);
    await whatsappClientManager.disconnect(id);
    return c.json(
      { status: "disconnected", instanceId: id },
      HttpStatusCodes.OK,
    );
  }

  async remove(c: Context) {
    const id = validateInstanceId(instanceId(c));
    const deleted = await getGatewayStore()?.deleteInstance(id);
    const removed = await whatsappClientManager.deleteInstance(id);
    if (!deleted && !removed)
      return c.json(
        { message: "Instance not found" },
        HttpStatusCodes.NOT_FOUND,
      );
    return c.json({ status: "deleted", instanceId: id }, HttpStatusCodes.OK);
  }

  async list(c: Context) {
    const durable = await getGatewayStore()?.listInstances();
    const instances = new Set(whatsappClientManager.listInstances());
    for (const item of durable ?? []) instances.add(item.id);
    return c.json({ instances: [...instances] }, HttpStatusCodes.OK);
  }

  async create(c: Context) {
    const body = (await c.req.json()) as { instanceId?: unknown } | null;
    if (typeof body?.instanceId !== "string")
      throw new InvalidMessageDataError("instanceId is required");
    const id = validateInstanceId(body.instanceId);
    await getGatewayStore()?.saveInstance(id);
    whatsappClientManager.createInstance(id);
    return c.json(
      { instanceId: id, status: whatsappClientManager.getStatus(id) },
      HttpStatusCodes.CREATED,
    );
  }

  async chats(c: Context) {
    const id = instanceId(c);
    validateInstanceId(id);
    const client = whatsappClientManager.requireReady(id);
    const chats = await client.getChats();
    return c.json(
      chats.slice(0, 100).map((chat) => ({
        id: chat.id._serialized,
        name: chat.name,
        unreadCount: chat.unreadCount,
        timestamp: chat.timestamp,
      })),
    );
  }

  async messages(c: Context) {
    const id = instanceId(c);
    validateInstanceId(id);
    const chatId = c.req.param("chatId") ?? "";
    if (!/^[A-Za-z0-9:_\-.@]+$/.test(chatId))
      return c.json({ message: "Invalid chatId" }, HttpStatusCodes.BAD_REQUEST);
    const limit = Math.min(
      Math.max(Number(c.req.query("limit") ?? 50) || 50, 1),
      100,
    );
    const client = whatsappClientManager.requireReady(id);
    const chat = await client.getChatById(chatId);
    const messages = await chat.fetchMessages({ limit });
    return c.json(
      messages.map((message) => ({
        providerMessageId: message.id._serialized,
        messageId: message.id._serialized,
        from: message.from,
        to: message.to,
        body: message.body,
        type: message.type,
        timestamp: message.timestamp,
      })),
    );
  }

  async media(c: Context) {
    const id = instanceId(c);
    validateInstanceId(id);
    const file = await readStoredMedia(id, c.req.param("mediaId") ?? "");
    if (!file)
      return c.json({ message: "Media not found" }, HttpStatusCodes.NOT_FOUND);
    return new Response(new Uint8Array(file.data), {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `inline; filename="${file.filename}"`,
      },
    });
  }
}
