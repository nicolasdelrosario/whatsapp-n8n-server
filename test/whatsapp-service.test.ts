import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Client } from "whatsapp-web.js";
import { BroadcastMessage } from "../src/lib/Whatsapp/domain/model/BroadcastMessage";
import { Message } from "../src/lib/Whatsapp/domain/model/Message";
import { ReplyMessage } from "../src/lib/Whatsapp/domain/model/ReplyMessage";
import { ChatId } from "../src/lib/Whatsapp/domain/value-objects/ChatId";
import { MessageContent } from "../src/lib/Whatsapp/domain/value-objects/MessageContent";
import { MessageId } from "../src/lib/Whatsapp/domain/value-objects/MessageId";
import { WhatsappService, sendMessageAndCaptureProviderId } from "../src/lib/Whatsapp/infrastructure/services/WhatsappService";

test("returns the created message ID when whatsapp-web.js omits the send result", async () => {
  const client = new EventEmitter() as EventEmitter & {
    sendMessage: (
      chatId: string,
      content: string,
      options?: { waitUntilMsgSent?: boolean },
    ) => Promise<undefined>;
  };
  let sends = 0;
  let sentTo = "";
  client.sendMessage = async (chatId, content, options) => {
    sends += 1;
    sentTo = chatId;
    assert.equal(options?.waitUntilMsgSent, true);
    client.emit("message_create", {
      fromMe: true,
      to: chatId,
      body: content,
      id: { fromMe: true, id: "ABC123", remote: chatId },
    });
    return undefined;
  };

  const providerMessageId = await sendMessageAndCaptureProviderId(
    client as never,
    "119481745576037@lid",
    "test",
  );

  assert.equal(providerMessageId, "true_119481745576037@lid_ABC123");
  assert.equal(sends, 1);
  assert.equal(sentTo, "119481745576037@lid");
  assert.equal(client.listenerCount("message_create"), 0);
});

test("captures the provider ID from the ACK event", async () => {
  const client = new EventEmitter() as EventEmitter & {
    sendMessage: (
      chatId: string,
      content: string,
      options?: { waitUntilMsgSent?: boolean },
    ) => Promise<undefined>;
  };
  client.sendMessage = async (chatId, content) => {
    client.emit("message_ack", {
      fromMe: true,
      to: chatId,
      body: content,
      id: { _serialized: "provider-message-ack", remote: chatId },
    }, 1);
    return undefined;
  };

  assert.equal(
    await sendMessageAndCaptureProviderId(client as never, "chat@lid", "test"),
    "provider-message-ack",
  );
  assert.equal(client.listenerCount("message_create"), 0);
  assert.equal(client.listenerCount("message_ack"), 0);
});

test("does not use the ID of an unrelated outgoing message", async () => {
  const client = new EventEmitter() as EventEmitter & {
    sendMessage: () => Promise<undefined>;
  };
  client.sendMessage = async () => {
    for (const [remote, body] of [["other@lid", "test"], ["chat@lid", "other"]]) {
      client.emit("message_ack", {
        fromMe: true,
        body,
        id: { fromMe: true, remote, id: "UNRELATED" },
      }, 2);
    }
    return undefined;
  };
  assert.equal(await sendMessageAndCaptureProviderId(client as never, "chat@lid", "test"), undefined);
  assert.equal(client.listenerCount("message_ack"), 0);
});


test("legacy sends do not repeat after an ambiguous provider error", async () => {
  let attempts = 0;
  const client = Object.assign(new EventEmitter(), {
    async sendMessage() {
      attempts++;
      throw new Error("network timeout");
    },
  }) as unknown as Client;
  const service = new WhatsappService(() => client);
  const message = new Message(new ChatId("51123456789"), new MessageContent("test"));
  await assert.rejects(service.sendMessage(message), /network timeout/);
  assert.equal(attempts, 1);
});

test("rich replies send to the validated chat using quoted message options", async () => {
  let quoted: string | undefined;
  const client = Object.assign(new EventEmitter(), {
    getMessageById: async () => ({ id: { remote: "chat@lid" } }),
    sendMessage: async (_chat: string, _content: string, options: { quotedMessageId?: string }) => {
      quoted = options.quotedMessageId;
      return { id: { _serialized: "new-message" } };
    },
  });
  const service = new WhatsappService(() => client as unknown as Client);
  const input = { type: "text" as const, chatId: "chat@lid", body: "test", replyToMessageId: "source" };
  assert.equal(await service.sendRichMessage(input), "new-message");
  assert.equal(quoted, "source");
  await assert.rejects(
    service.sendRichMessage({ ...input, chatId: "other@lid" }),
    /not found in this chat/,
  );
});

test("legacy replies require the target chat or a verified phone alias", async () => {
  const targetChat = "119481745576037@lid";
  const phoneChat = "51123456789@c.us";
  const sent: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    getMessageById: async () => ({ id: { remote: targetChat }, fromMe: false, from: targetChat }),
    getContactLidAndPhone: async ([id]: string[]) =>
      id === phoneChat ? [{ lid: targetChat, pn: phoneChat }] : [],
    sendMessage: async (chatId: string, _body: string, options: { quotedMessageId?: string }) => {
      assert.equal(options.quotedMessageId, "source");
      sent.push(chatId);
      return { id: { _serialized: "reply" } };
    },
  });
  const service = new WhatsappService(() => client as unknown as Client);
  const reply = (phone: string) =>
    new ReplyMessage(new ChatId(phone), new MessageId("source"), new MessageContent("test"));

  await assert.rejects(service.replyMessage(reply("51987654321")), /not found in this chat/);
  assert.deepEqual(sent, []);
  await service.replyMessage(reply("+51123456789"));
  assert.deepEqual(sent, [targetChat]);
});

test("legacy send and broadcast do not report delivery when the provider returns nothing", async () => {
  const client = Object.assign(new EventEmitter(), {
    async sendMessage(chatId: string) {
      if (chatId === "51987654321@c.us")
        return { id: { _serialized: "known-delivery" } };
      return undefined;
    },
  });
  const service = new WhatsappService(() => client as unknown as Client);
  const missing = new ChatId("51123456789");
  const content = new MessageContent("test");
  await assert.rejects(service.sendMessage(new Message(missing, content)), /outcome is unknown/);
  const result = await service.broadcastMessage(
    new BroadcastMessage([missing, new ChatId("+51987654321")], content), 0,
  );
  assert.equal(result.sent, 1);
  assert.deepEqual(result.failed.map((failure) => failure.chatId), [missing.value]);
});

test("provider fallback refuses to choose between distinct matching acknowledgements", async () => {
  const client = Object.assign(new EventEmitter(), {
    async sendMessage(chatId: string, body: string) {
      for (const id of ["first", "second"])
        client.emit("message_ack", { fromMe: true, body, id: { _serialized: id, remote: chatId } }, 1);
      return undefined;
    },
  });
  assert.equal(
    await sendMessageAndCaptureProviderId(client as unknown as Client, "chat@lid", "test"),
    undefined,
  );
});

test("an aborted broadcast skips the wait and reports the chats it did not reach", async () => {
  const shutdown = new AbortController();
  const sent: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    async sendMessage(chatId: string) {
      sent.push(chatId);
      shutdown.abort();
      return { id: { _serialized: "delivered" } };
    },
  });
  const service = new WhatsappService(() => client as unknown as Client);
  const chats = ["51123456789", "51987654321", "51555666777"].map((id) => new ChatId(id));
  const started = Date.now();
  const result = await service.broadcastMessage(
    new BroadcastMessage(chats, new MessageContent("test")), 60_000, undefined, shutdown.signal,
  );
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(sent, ["51123456789@c.us"]);
  assert.deepEqual(result, {
    sent: 1,
    failed: ["51987654321", "51555666777"].map((chatId) => ({
      chatId,
      reason: "Gateway stopped before sending",
    })),
  });
});
