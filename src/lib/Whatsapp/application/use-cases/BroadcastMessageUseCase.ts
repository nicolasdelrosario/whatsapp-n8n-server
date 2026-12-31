import { BroadcastMessage } from "@/lib/Whatsapp/domain/model/BroadcastMessage";
import type { WhatsappRepository } from "@/lib/Whatsapp/domain/repository/WhatsappRepository";
import { ChatId } from "@/lib/Whatsapp/domain/value-objects/ChatId";
import { MessageContent } from "@/lib/Whatsapp/domain/value-objects/MessageContent";

export class BroadcastMessageUseCase {
  constructor(private readonly repository: WhatsappRepository) {}

  async run(
    chatIds: string[],
    message: string,
    delay: number,
    instanceId?: string,
    signal?: AbortSignal,
  ) {
    const chatIdObjects = [
      ...new Map(
        chatIds.map((id) => {
          const chatId = new ChatId(id);
          return [chatId.value, chatId];
        }),
      ).values(),
    ];

    const broadcastMessage = new BroadcastMessage(
      chatIdObjects,
      new MessageContent(message),
    );

    return this.repository.broadcastMessage(
      broadcastMessage,
      delay,
      instanceId,
      signal,
    );
  }
}
