import { getGatewayStore } from "@/lib/Shared/infrastructure/stores/GatewayStore";
import { BroadcastMessageUseCase } from "@/lib/Whatsapp/application/use-cases/BroadcastMessageUseCase";
import { ReplyMessageUseCase } from "@/lib/Whatsapp/application/use-cases/ReplyMessageUseCase";
import { SendMessageUseCase } from "@/lib/Whatsapp/application/use-cases/SendMessageUseCase";
import { DurableBroadcastQueue } from "@/lib/Whatsapp/infrastructure/services/DurableBroadcastQueue";
import { WhatsappService } from "@/lib/Whatsapp/infrastructure/services/WhatsappService";

export const createServicesContainer = () => {
  // services
  const whatsappService = new WhatsappService();

  const broadcastMessage = new BroadcastMessageUseCase(whatsappService);
  const store = getGatewayStore();
  return {
    whatsapp: {
      sendMessage: new SendMessageUseCase(whatsappService),
      replyMessage: new ReplyMessageUseCase(whatsappService),
      broadcastMessage,
      mediaMessage: {
        run: (
          payload: Parameters<WhatsappService["sendRichMessage"]>[0],
          instanceId?: string,
        ) => whatsappService.sendRichMessage(payload, instanceId),
      },
    },
    broadcastQueue: store
      ? new DurableBroadcastQueue(broadcastMessage, store)
      : null,
  };
};

export type ServicesContainer = ReturnType<typeof createServicesContainer>;
