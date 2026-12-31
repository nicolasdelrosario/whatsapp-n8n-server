import type { BroadcastMessage } from "@/lib/Whatsapp/domain/model/BroadcastMessage";
import type { Message } from "@/lib/Whatsapp/domain/model/Message";
import type { ReplyMessage } from "@/lib/Whatsapp/domain/model/ReplyMessage";

export type BroadcastFailure = {
  chatId: string;
  reason: string;
};

export type BroadcastResult = {
  sent: number;
  failed: BroadcastFailure[];
};

export interface WhatsappRepository {
  sendMessage(message: Message, instanceId?: string): Promise<void>;
  replyMessage(reply: ReplyMessage, instanceId?: string): Promise<void>;
  broadcastMessage(
    broadcast: BroadcastMessage,
    delay: number,
    instanceId?: string,
    signal?: AbortSignal,
  ): Promise<BroadcastResult>;
}
