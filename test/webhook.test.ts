import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import {
  createIncomingMessageWebhook,
  deliverWebhook,
} from "../src/lib/Whatsapp/infrastructure/services/WebhookService";

test("createIncomingMessageWebhook maps incoming WhatsApp messages", () => {
  assert.deepEqual(
    createIncomingMessageWebhook({
      id: { _serialized: "message-id" },
      from: "group@g.us",
      author: "51987654321@c.us",
      body: "Hello",
      timestamp: 123,
    }),
    {
      event: "message.received",
      messageId: "message-id",
      chatId: "group@g.us",
      from: "51987654321@c.us",
      body: "Hello",
      timestamp: 123,
    },
  );
});

test("deliverWebhook signs the JSON payload", async () => {
  const payload = {
    event: "message.received" as const,
    messageId: "message-id",
    chatId: "51987654321@c.us",
    from: "51987654321@c.us",
    body: "Hello",
    timestamp: 123,
  };
  let requestBody = "";
  let signature = "";

  await deliverWebhook(
    "https://example.com/webhook",
    "secret",
    payload,
    async (_url, init) => {
      requestBody = String(init?.body);
      signature = String(new Headers(init?.headers).get("x-webhook-signature"));
      return new Response(null, { status: 200 });
    },
  );

  assert.equal(requestBody, JSON.stringify(payload));
  assert.equal(
    signature,
    `sha256=${createHmac("sha256", "secret").update(requestBody).digest("hex")}`,
  );
});
