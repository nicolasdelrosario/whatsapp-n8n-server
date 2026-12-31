import { setTimeout as sleep } from "node:timers/promises";
import type { Client as WhatsAppWebClient } from "whatsapp-web.js";
import pkg from "whatsapp-web.js";
import { env } from "@/lib/Shared/infrastructure/config/env";
import { InvalidMessageDataError } from "@/lib/Whatsapp/domain/exceptions/InvalidMessageDataError";
import { RecipientNotFoundError } from "@/lib/Whatsapp/domain/exceptions/RecipientNotFoundError";
import type { BroadcastMessage } from "@/lib/Whatsapp/domain/model/BroadcastMessage";
import type { Message } from "@/lib/Whatsapp/domain/model/Message";
import type { ReplyMessage } from "@/lib/Whatsapp/domain/model/ReplyMessage";
import type {
  BroadcastResult,
  WhatsappRepository,
} from "@/lib/Whatsapp/domain/repository/WhatsappRepository";
import { getWhatsAppClient } from "@/lib/Whatsapp/infrastructure/WhatsappClient";
import { downloadMedia } from "./media";
import { serializeProviderMessageId } from "./WebhookService";

const WHATSAPP_SUFFIX = "@c.us";
export const toChatId = (input: string) =>
  input.includes("@") ? input : `${input.replace(/^\+/, "")}${WHATSAPP_SUFFIX}`;
const { MessageMedia } = pkg;
type WhatsAppMessage = Awaited<ReturnType<WhatsAppWebClient["sendMessage"]>>;
type WhatsAppContent = Parameters<WhatsAppWebClient["sendMessage"]>[1];
type WhatsAppOptions = Parameters<WhatsAppWebClient["sendMessage"]>[2];

export const sendMessageAndCaptureProviderId = async (
  client: Pick<WhatsAppWebClient, "sendMessage" | "on" | "off">,
  chatId: string,
  content: WhatsAppContent,
  options?: WhatsAppOptions,
): Promise<string | undefined> => {
  const observedIds = new Set<string>();
  const onMessageCreate = (message: WhatsAppMessage) => {
    if (
      message?.fromMe &&
      message.id.remote === chatId &&
      (typeof content === "string"
        ? message.body === content
        : message.body === (options?.caption ?? ""))
    ) {
      const id = serializeProviderMessageId(message.id);
      if (id) observedIds.add(id);
    }
  };
  client.on("message_create", onMessageCreate);
  client.on("message_ack", onMessageCreate);
  try {
    const sent = await client.sendMessage(chatId, content, {
      ...options,
      waitUntilMsgSent: true,
    });
    return (
      (sent && serializeProviderMessageId(sent.id)) ||
      (observedIds.size === 1 ? observedIds.values().next().value : undefined)
    );
  } finally {
    client.off("message_create", onMessageCreate);
    client.off("message_ack", onMessageCreate);
  }
};

export class WhatsappService implements WhatsappRepository {
  constructor(private readonly getClient = getWhatsAppClient) {}

  async sendRichMessage(
    input: {
      chatId: string;
      type: "text" | "image" | "audio" | "video" | "document";
      body?: string;
      caption?: string;
      mediaUrl?: string;
      filename?: string;
      replyToMessageId?: string;
    },
    instanceId?: string,
  ): Promise<string | undefined> {
    const client = this.getClient(instanceId);
    const chat = toChatId(input.chatId);
    const reply = input.replyToMessageId
      ? await this.resolveReply(client, chat, input.replyToMessageId)
      : undefined;
    let content: string | InstanceType<typeof MessageMedia>;
    if (input.type === "text") {
      content = input.body ?? "";
    } else {
      if (!input.mediaUrl)
        throw new InvalidMessageDataError("mediaUrl is required");
      const media = await downloadMedia(input.mediaUrl, env.MEDIA_MAX_BYTES);
      content = new MessageMedia(
        media.mimetype,
        media.data.toString("base64"),
        input.filename ?? media.filename,
        media.data.length,
      );
    }
    const options: NonNullable<WhatsAppOptions> =
      input.type === "text"
        ? {}
        : {
            caption: input.caption ?? input.body,
            sendMediaAsDocument: input.type === "document",
            sendAudioAsVoice: input.type === "audio",
          };
    if (reply) {
      options.quotedMessageId = reply.quotedMessageId;
      options.ignoreQuoteErrors = false;
    }

    return this.sendConfirmed(client, reply?.chatId ?? chat, content, options);
  }

  private async resolveReply(
    client: WhatsAppWebClient,
    chatId: string,
    messageId: string,
  ) {
    const target = await client.getMessageById(messageId);
    if (!target)
      throw new RecipientNotFoundError("Target message not found in this chat");

    const targetChat = target.id.remote;
    if (targetChat !== chatId) {
      const [phone, lid] = targetChat?.endsWith("@lid")
        ? [chatId, targetChat]
        : [targetChat, chatId];
      const [alias] =
        phone?.endsWith(WHATSAPP_SUFFIX) && lid.endsWith("@lid")
          ? await client.getContactLidAndPhone([phone])
          : [];
      if (alias?.lid !== lid)
        throw new RecipientNotFoundError(
          "Target message not found in this chat",
        );
    }

    return {
      chatId: targetChat,
      quotedMessageId: target.id._serialized || messageId,
    };
  }

  private async sendConfirmed(
    client: WhatsAppWebClient,
    chatId: string,
    content: WhatsAppContent,
    options?: WhatsAppOptions,
  ): Promise<string> {
    const providerMessageId = await sendMessageAndCaptureProviderId(
      client,
      chatId,
      content,
      options,
    );
    if (!providerMessageId)
      throw new Error(
        "WhatsApp send outcome is unknown: missing provider message ID",
      );
    return providerMessageId;
  }

  async sendMessage(message: Message, instanceId?: string): Promise<void> {
    const { chatId, message: text } = message.toPrimitives();

    if (!chatId || !text) {
      throw new Error("chatId and message are required");
    }

    const client = this.getClient(instanceId);
    await this.sendConfirmed(client, toChatId(chatId), text);
  }

  async replyMessage(
    replyMessage: ReplyMessage,
    instanceId?: string,
  ): Promise<void> {
    const { chatId, messageId, message } = replyMessage.toPrimitives();

    if (!chatId || !message) {
      throw new Error("chatId and message are required");
    }

    const client = this.getClient(instanceId);
    const reply = await this.resolveReply(client, toChatId(chatId), messageId);
    await this.sendConfirmed(client, reply.chatId, message, {
      quotedMessageId: reply.quotedMessageId,
      ignoreQuoteErrors: false,
    });
  }

  async broadcastMessage(
    broadcastMessage: BroadcastMessage,
    delay: number,
    instanceId?: string,
    signal?: AbortSignal,
  ): Promise<BroadcastResult> {
    const { chatIds, message } = broadcastMessage.toPrimitives();

    if (!chatIds || !message) {
      throw new Error("chatIds and message are required");
    }

    const client = this.getClient(instanceId);
    const failed: BroadcastResult["failed"] = [];
    let sent = 0;

    for (const [index, chatId] of chatIds.entries()) {
      if (signal?.aborted) {
        failed.push({ chatId, reason: "Gateway stopped before sending" });
        continue;
      }
      try {
        await this.sendConfirmed(client, toChatId(chatId), message);
        sent += 1;
      } catch (error) {
        console.error(
          `Failed to send broadcast message to ${chatId}:`,
          error instanceof Error ? error.message : String(error),
        );
        failed.push({ chatId, reason: "Message could not be sent" });
      }

      if (index < chatIds.length - 1 && delay > 0) {
        // An abort only skips the wait; the loop reports the remaining chats.
        await sleep(delay, undefined, { signal }).catch(() => undefined);
      }
    }

    return { sent, failed };
  }
}
