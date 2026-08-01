import { createHmac } from "node:crypto";
import { env } from "@/lib/Shared/infrastructure/config/env";
import { withRetries } from "./retry";

const WEBHOOK_TIMEOUT_MS = 10_000;
const WEBHOOK_RETRY_OPTIONS = {
  maxRetries: 2,
  delayMs: 1000,
  shouldRetry: (error: unknown) =>
    error instanceof Error &&
    /timeout|network|econn|webhook request failed with 5/i.test(error.message),
};

type IncomingMessage = {
  id: { _serialized: string };
  from: string;
  author?: string;
  body: string;
  timestamp: number;
};

export type IncomingMessageWebhook = {
  event: "message.received";
  messageId: string;
  chatId: string;
  from: string;
  body: string;
  timestamp: number;
};

export const createIncomingMessageWebhook = (
  message: IncomingMessage,
): IncomingMessageWebhook => ({
  event: "message.received",
  messageId: message.id._serialized,
  chatId: message.from,
  from: message.author ?? message.from,
  body: message.body,
  timestamp: message.timestamp,
});

export async function deliverWebhook(
  url: string,
  secret: string,
  payload: IncomingMessageWebhook,
  request: typeof fetch = fetch,
): Promise<void> {
  const body = JSON.stringify(payload);
  const signature = createHmac("sha256", secret).update(body).digest("hex");

  await withRetries(async () => {
    const response = await request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-webhook-signature": `sha256=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Webhook request failed with ${response.status}`);
    }
  }, WEBHOOK_RETRY_OPTIONS);
}

export const notifyIncomingMessage = async (
  message: IncomingMessage,
): Promise<void> => {
  if (!env.WEBHOOK_URL || !env.WEBHOOK_SECRET) return;

  await deliverWebhook(
    env.WEBHOOK_URL,
    env.WEBHOOK_SECRET,
    createIncomingMessageWebhook(message),
  );
};
