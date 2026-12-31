import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "@/lib/Shared/infrastructure/config/env";
import { getGatewayStore } from "@/lib/Shared/infrastructure/stores/GatewayStore";
import { InvalidMessageDataError } from "@/lib/Whatsapp/domain/exceptions/InvalidMessageDataError";
import { readBoundedMedia } from "./media";
import { withRetries } from "./retry";

const WEBHOOK_TIMEOUT_MS = 10_000;
const WEBHOOK_RETRY_OPTIONS = {
  maxRetries: 2,
  delayMs: 1000,
  shouldRetry: (error: unknown) =>
    error instanceof Error &&
    /timeout|network|econn|webhook request failed with 5/i.test(error.message),
};

type WhatsAppMessageId = {
  _serialized?: string | null;
  fromMe?: boolean;
  remote?: string | { _serialized?: string };
  id?: string;
};

type IncomingMessage = {
  id: WhatsAppMessageId;
  from: string;
  author?: string;
  body: string;
  timestamp: number;
  type?: string;
  hasMedia?: boolean;
  downloadMediaStream?: (options: { chunkSize: number }) => Promise<
    | {
        stream: AsyncIterable<Buffer>;
        mimetype?: string;
        filename?: string | null;
      }
    | undefined
  >;
  _data?: { caption?: string; quotedStanzaID?: string };
};

export type IncomingMessageWebhook = {
  event: "message.received";
  messageId: string;
  chatId: string;
  from: string;
  body: string;
  timestamp: number;
  instanceId: string;
  providerMessageId: string;
  direction: "inbound";
  type: string;
  messageType?: "text" | "image" | "audio" | "video" | "document";
  caption?: string;
  media?: { mediaId: string; mimetype: string; filename?: string };
  quotedMessageId?: string;
};
type WebhookPayload =
  IncomingMessageWebhook | ReturnType<typeof createMessageStatusWebhook>;

const pendingWebhooks = new Set<Promise<void>>();
let acceptingWebhooks = true;

async function notifyWebhook(
  createPayload: () => Promise<WebhookPayload> | WebhookPayload,
) {
  const { WEBHOOK_URL: url, WEBHOOK_SECRET: secret } = env;
  if (!acceptingWebhooks || !url || !secret) return;

  const delivery = (async () =>
    deliverWebhook(url, secret, await createPayload()))();
  pendingWebhooks.add(delivery);
  try {
    await delivery;
  } finally {
    pendingWebhooks.delete(delivery);
  }
}

export async function stopWebhookDeliveries(): Promise<void> {
  acceptingWebhooks = false;
  await Promise.allSettled(pendingWebhooks);
}

export const serializeProviderMessageId = (
  id: WhatsAppMessageId,
): string | undefined => {
  if (typeof id._serialized === "string" && id._serialized)
    return id._serialized;
  const remote =
    typeof id.remote === "string" ? id.remote : id.remote?._serialized;
  if (typeof id.fromMe === "boolean" && remote && id.id)
    return `${id.fromMe ? "true" : "false"}_${remote}_${id.id}`;
};

const normalizeMessageType = (
  type: string,
): IncomingMessageWebhook["messageType"] => {
  switch (type) {
    case "chat":
    case "text":
      return "text";
    case "image":
      return "image";
    case "audio":
    case "ptt":
      return "audio";
    case "video":
      return "video";
    case "document":
      return "document";
  }
};

export const createIncomingMessageWebhook = (
  message: IncomingMessage,
  instanceId?: string,
): IncomingMessageWebhook => {
  const providerMessageId = serializeProviderMessageId(message.id);
  if (!providerMessageId)
    throw new Error("Incoming WhatsApp message has no stable provider ID");
  const type = message.type ?? "text";
  const messageType = normalizeMessageType(type);
  return {
    event: "message.received",
    messageId: providerMessageId,
    providerMessageId,
    direction: "inbound",
    type,
    ...(messageType ? { messageType } : {}),
    chatId: message.from,
    from: message.author ?? message.from,
    body: message.body,
    timestamp: message.timestamp,
    instanceId: instanceId ?? "default",
    ...(message._data?.caption ? { caption: message._data.caption } : {}),
    ...(message._data?.quotedStanzaID
      ? { quotedMessageId: message._data.quotedStanzaID }
      : {}),
  };
};

export const createMessageStatusWebhook = (
  id: string,
  ack: unknown,
  instanceId: string,
) => ({
  event: "message.status" as const,
  instanceId,
  providerMessageId: id,
  messageId: id,
  direction: "outbound" as const,
  status: String(ack),
  timestamp: Math.floor(Date.now() / 1000),
});

export function notifyMessageStatus(
  id: string,
  ack: unknown,
  instanceId: string,
): Promise<void> {
  return notifyWebhook(() => createMessageStatusWebhook(id, ack, instanceId));
}

export async function storeIncomingMedia(
  message: IncomingMessage,
  instanceId: string,
): Promise<
  { mediaId: string; mimetype: string; filename?: string } | undefined
> {
  if (!message.hasMedia || !message.downloadMediaStream) return undefined;
  const media = await message.downloadMediaStream({
    chunkSize: Math.min(env.MEDIA_MAX_BYTES, 1024 * 1024),
  });
  if (!media) return undefined;
  const data = await readBoundedMedia(media.stream, env.MEDIA_MAX_BYTES).catch(
    (error: unknown) => {
      if (!(error instanceof InvalidMessageDataError)) throw error;
      console.warn("Skipped inbound WhatsApp media:", error.message);
      return undefined;
    },
  );
  if (!data) return undefined;
  const mediaId = randomUUID();
  const directory = path.join(env.MEDIA_DIR, instanceId);
  await mkdir(directory, { recursive: true });
  const mimetype = media.mimetype || "application/octet-stream";
  // Voice notes arrive as "audio/ogg; codecs=opus".
  const extension =
    mimetype
      .split(";")[0]
      ?.split("/")[1]
      ?.replace(/[^a-z0-9]/gi, "")
      .slice(0, 32) || "bin";
  await writeFile(path.join(directory, `${mediaId}.${extension}`), data);
  return {
    mediaId,
    mimetype,
    ...(media.filename ? { filename: media.filename } : {}),
  };
}

export async function readStoredMedia(
  instanceId: string,
  mediaId: string,
): Promise<{ data: Buffer; filename: string } | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(mediaId)) return undefined;
  const directory = path.join(env.MEDIA_DIR, instanceId);
  try {
    const files = await readdir(directory);
    const filename = files.find((file) => file.startsWith(`${mediaId}.`));
    if (!filename) return undefined;
    return { data: await readFile(path.join(directory, filename)), filename };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function deliverWebhook(
  url: string,
  secret: string,
  payload: WebhookPayload,
  request: typeof fetch = fetch,
  store: Pick<
    NonNullable<ReturnType<typeof getGatewayStore>>,
    "recordWebhookAttempt"
  > | null = getGatewayStore(),
): Promise<void> {
  const body = JSON.stringify(payload);
  const signature = createHmac("sha256", secret).update(body).digest("hex");

  const eventId = payload.providerMessageId ?? payload.messageId;
  let attempts = 0;
  let status: "delivered" | "failed" = "failed";
  let failure: string | undefined;
  try {
    await withRetries(async () => {
      attempts++;
      const response = await request(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-signature": `sha256=${signature}`,
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      }).catch((error) => {
        throw new Error("Webhook network request failed", { cause: error });
      });

      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) {
        throw new Error(`Webhook request failed with ${response.status}`);
      }
    }, WEBHOOK_RETRY_OPTIONS);
    status = "delivered";
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    await store
      ?.recordWebhookAttempt(eventId, url, payload, status, attempts, failure)
      .catch((error) =>
        console.error("Failed to record webhook delivery:", error),
      );
  }
}

export const notifyIncomingMessage = (
  message: IncomingMessage,
  instanceId = "default",
): Promise<void> =>
  notifyWebhook(async () => ({
    ...createIncomingMessageWebhook(message, instanceId),
    media: await storeIncomingMedia(message, instanceId).catch((error) => {
      console.error("Failed to store inbound WhatsApp media:", error);
      return undefined;
    }),
  }));
