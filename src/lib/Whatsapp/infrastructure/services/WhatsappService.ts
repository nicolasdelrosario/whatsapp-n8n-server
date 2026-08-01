import { RecipientNotFoundError } from "@/lib/Whatsapp/domain/exceptions/RecipientNotFoundError";
import type { BroadcastMessage } from "@/lib/Whatsapp/domain/model/BroadcastMessage";
import type { Message } from "@/lib/Whatsapp/domain/model/Message";
import type { ReplyMessage } from "@/lib/Whatsapp/domain/model/ReplyMessage";
import type {
  BroadcastResult,
  WhatsappRepository,
} from "@/lib/Whatsapp/domain/repository/WhatsappRepository";
import { getWhatsAppClient } from "@/lib/Whatsapp/infrastructure/WhatsappClient";
import { WhatsappClientIsNotReadyError } from "../../domain/exceptions/WhatsappClientIsNotReadyError";
import { isRetryableWhatsappError, withRetries } from "./retry";

const WHATSAPP_SUFFIX = "@c.us";
const RETRY_OPTIONS = {
  maxRetries: 2,
  delayMs: 1000,
  shouldRetry: isRetryableWhatsappError,
};

export class WhatsappService implements WhatsappRepository {
  private async getReadyClient() {
    const client = await getWhatsAppClient();

    if (!client) {
      throw new WhatsappClientIsNotReadyError(
        "Client not ready or disconnected",
      );
    }

    return client;
  }

  async sendMessage(message: Message): Promise<void> {
    const { chatId, message: text } = message.toPrimitives();

    if (!chatId || !text) {
      throw new Error("chatId and message are required");
    }

    const client = await this.getReadyClient();
    await withRetries(
      () => client.sendMessage(`${chatId}${WHATSAPP_SUFFIX}`, text),
      RETRY_OPTIONS,
    );
  }

  async replyMessage(replyMessage: ReplyMessage): Promise<void> {
    const { chatId, messageId, message } = replyMessage.toPrimitives();

    if (!chatId || !message) {
      throw new Error("chatId and message are required");
    }

    const client = await this.getReadyClient();

    if (messageId) {
      const targetMessage = await client.getMessageById(messageId);

      if (!targetMessage) {
        throw new RecipientNotFoundError("Target message not found");
      }

      await withRetries(() => targetMessage.reply(message), RETRY_OPTIONS);
      return;
    }

    await withRetries(
      () => client.sendMessage(`${chatId}${WHATSAPP_SUFFIX}`, message),
      RETRY_OPTIONS,
    );
  }

  async broadcastMessage(
    broadcastMessage: BroadcastMessage,
    delay: number,
  ): Promise<BroadcastResult> {
    const { chatIds, message } = broadcastMessage.toPrimitives();

    if (!chatIds || !message) {
      throw new Error("chatIds and message are required");
    }

    const client = await this.getReadyClient();
    const failed: BroadcastResult["failed"] = [];
    let sent = 0;

    for (const [index, chatId] of chatIds.entries()) {
      try {
        await withRetries(
          () => client.sendMessage(`${chatId}${WHATSAPP_SUFFIX}`, message),
          RETRY_OPTIONS,
        );
        sent += 1;
      } catch (error) {
        console.error(
          `Failed to send broadcast message to ${chatId}:`,
          error instanceof Error ? error.message : String(error),
        );
        failed.push({ chatId, reason: "Message could not be sent" });
      }

      if (index < chatIds.length - 1 && delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    return { sent, failed };
  }
}
