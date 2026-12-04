import type { Hono } from "hono";
import { BroadcastMessageController } from "@/lib/Whatsapp/infrastructure/controllers/BroadcastMessageController";
import { BroadcastStatusController } from "@/lib/Whatsapp/infrastructure/controllers/BroadcastStatusController";
import { InstanceController } from "@/lib/Whatsapp/infrastructure/controllers/InstanceController";
import { MediaMessageController } from "@/lib/Whatsapp/infrastructure/controllers/MediaMessageController";
import { QRCodeController } from "@/lib/Whatsapp/infrastructure/controllers/QRCodeController";
import { ReplyMessageController } from "@/lib/Whatsapp/infrastructure/controllers/ReplyMessageController";
import { SendMessageController } from "@/lib/Whatsapp/infrastructure/controllers/SendMessageController";
import { WhatsappStatusController } from "@/lib/Whatsapp/infrastructure/controllers/WhatsappStatusController";

const qrCode = new QRCodeController();
const status = new WhatsappStatusController();
const sendMessage = new SendMessageController();
const replyMessage = new ReplyMessageController();
const broadcastMessage = new BroadcastMessageController();
const broadcastStatus = new BroadcastStatusController();
const instances = new InstanceController();
const mediaMessage = new MediaMessageController();

export const register = (app: Hono): void => {
  app.get("/qr-code", (c) => qrCode.run(c));
  app.get("/status", (c) => status.run(c));
  app.post("/send-message", (c) => sendMessage.run(c));
  app.post("/reply-message", (c) => replyMessage.run(c));
  app.post("/broadcast-message", (c) => broadcastMessage.run(c));
  app.get("/broadcasts/:id", (c) => broadcastStatus.run(c));
  app.get("/instances", (c) => instances.list(c));
  app.post("/instances", (c) => instances.create(c));
  app.get("/instances/:instanceId/status", (c) => instances.status(c));
  app.get("/instances/:instanceId/qr", (c) => instances.qr(c));
  app.post("/instances/:instanceId/connect", (c) => instances.connect(c));
  app.post("/instances/:instanceId/disconnect", (c) => instances.disconnect(c));
  app.delete("/instances/:instanceId", (c) => instances.remove(c));
  app.get("/instances/:instanceId/chats", (c) => instances.chats(c));
  app.get("/instances/:instanceId/chats/:chatId/messages", (c) =>
    instances.messages(c),
  );
  app.get("/instances/:instanceId/media/:mediaId", (c) => instances.media(c));
  app.post("/instances/:instanceId/send-message", (c) => sendMessage.run(c));
  app.post("/instances/:instanceId/reply-message", (c) => replyMessage.run(c));
  app.post("/instances/:instanceId/broadcast-message", (c) =>
    broadcastMessage.run(c),
  );
  app.post("/instances/:instanceId/messages", (c) => mediaMessage.run(c));
};
