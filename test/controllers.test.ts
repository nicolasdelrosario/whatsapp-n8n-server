import assert from "node:assert/strict";
import { test } from "node:test";
import { BroadcastMessageController } from "../src/lib/Whatsapp/infrastructure/controllers/BroadcastMessageController";
import { QRCodeController } from "../src/lib/Whatsapp/infrastructure/controllers/QRCodeController";
import { ReplyMessageController } from "../src/lib/Whatsapp/infrastructure/controllers/ReplyMessageController";
import { SendMessageController } from "../src/lib/Whatsapp/infrastructure/controllers/SendMessageController";
import { WhatsappStatusController } from "../src/lib/Whatsapp/infrastructure/controllers/WhatsappStatusController";
import { EmptyMessageContentError } from "../src/lib/Whatsapp/domain/exceptions/EmptyMessageContentError";
import { InvalidMessageDataError } from "../src/lib/Whatsapp/domain/exceptions/InvalidMessageDataError";
import { InvalidPhoneNumberError } from "../src/lib/Whatsapp/domain/exceptions/InvalidPhoneNumberError";
import { RecipientNotFoundError } from "../src/lib/Whatsapp/domain/exceptions/RecipientNotFoundError";
import type { ServicesContainer } from "../src/lib/Shared/infrastructure/services/createServicesContainer";
import { createContext, readJsonResponse } from "./helpers";

type FakeUseCases = Partial<
  Record<
    keyof ServicesContainer["whatsapp"],
    { run: (...args: never[]) => Promise<unknown> }
  >
>;

function createServices(overrides?: FakeUseCases) {
  const calls = {
    sendMessage: [] as Array<[string, string]>,
    replyMessage: [] as Array<[string, string, string]>,
    broadcastMessage: [] as Array<[string[], string, number]>,
  };

  const defaults = {
    sendMessage: {
      run: async (chatId: string, message: string) => {
        calls.sendMessage.push([chatId, message]);
      },
    },
    replyMessage: {
      run: async (chatId: string, messageId: string, message: string) => {
        calls.replyMessage.push([chatId, messageId, message]);
      },
    },
      broadcastMessage: {
        run: async (chatIds: string[], message: string, delay: number) => {
          calls.broadcastMessage.push([chatIds, message, delay]);
          return { sent: chatIds.length, failed: [] };
        },
    },
  };

  const merged = { ...defaults, ...overrides };

  const services: ServicesContainer = {
    whatsapp: merged as unknown as ServicesContainer["whatsapp"],
    broadcastQueue: null,
  };

  return { calls, services };
}

test("SendMessageController returns 200 for a valid payload", async () => {
  const { calls, services } = createServices();
  const controller = new SendMessageController();
  const context = createContext({
    body: {
      chatId: "51987654321",
      message: "Hello",
    },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 200);
  assert.deepEqual(body, {
    status: "OK",
    message: "Message sent successfully",
    data: {
      chatId: "51987654321",
      message: "Hello",
    },
  });
  assert.deepEqual(calls.sendMessage, [["51987654321", "Hello"]]);
});

test("SendMessageController returns 400 for invalid payloads", async () => {
  const { services } = createServices();
  const controller = new SendMessageController();
  const context = createContext({
    body: {
      chatId: "invalid",
      message: "Hello",
    },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.match(String(body.message), /chatId/i);
});

test("SendMessageController returns 400 for InvalidMessageDataError", async () => {
  const { services } = createServices({
    sendMessage: {
      run: async () => {
        throw new InvalidMessageDataError("Invalid message data");
      },
    },
  });
  const controller = new SendMessageController();
  const context = createContext({
    body: { chatId: "51987654321", message: "Hello" },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.equal(body.message, "Invalid message data");
});

test("SendMessageController returns 400 for InvalidPhoneNumberError", async () => {
  const { services } = createServices({
    sendMessage: {
      run: async () => {
        throw new InvalidPhoneNumberError("Invalid phone number");
      },
    },
  });
  const controller = new SendMessageController();
  const context = createContext({
    body: { chatId: "51987654321", message: "Hello" },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.equal(body.message, "Invalid phone number");
});

test("SendMessageController returns 400 for EmptyMessageContentError", async () => {
  const { services } = createServices({
    sendMessage: {
      run: async () => {
        throw new EmptyMessageContentError("Message content cannot be empty");
      },
    },
  });
  const controller = new SendMessageController();
  const context = createContext({
    body: { chatId: "51987654321", message: "Hello" },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.equal(body.message, "Message content cannot be empty");
});

test("SendMessageController returns 404 for RecipientNotFoundError", async () => {
  const { services } = createServices({
    sendMessage: {
      run: async () => {
        throw new RecipientNotFoundError("Recipient not found");
      },
    },
  });
  const controller = new SendMessageController();
  const context = createContext({
    body: { chatId: "51987654321", message: "Hello" },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 404);
  assert.equal(body.status, "Not Found");
  assert.equal(body.message, "Recipient not found");
});

test("ReplyMessageController returns 200 for a valid payload", async () => {
  const { calls, services } = createServices();
  const controller = new ReplyMessageController();
  const context = createContext({
    body: {
      chatId: "51987654321",
      messageId: "msg-1",
      message: "Reply",
    },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 200);
  assert.deepEqual(body, {
    status: "OK",
    message: "Message replied successfully",
    data: {
      chatId: "51987654321",
      messageId: "msg-1",
      message: "Reply",
    },
  });
  assert.deepEqual(calls.replyMessage, [["51987654321", "msg-1", "Reply"]]);
});

test("ReplyMessageController returns 400 for invalid payloads", async () => {
  const { services } = createServices();
  const controller = new ReplyMessageController();
  const context = createContext({
    body: {
      chatId: "51987654321",
      messageId: "msg-1",
      message: "",
    },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.match(String(body.message), /message/i);
});

test("ReplyMessageController returns 400 for InvalidMessageDataError", async () => {
  const { services } = createServices({
    replyMessage: {
      run: async () => {
        throw new InvalidMessageDataError("Invalid reply data");
      },
    },
  });
  const controller = new ReplyMessageController();
  const context = createContext({
    body: { chatId: "51987654321", messageId: "msg-1", message: "Reply" },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.equal(body.message, "Invalid reply data");
});

test("ReplyMessageController returns 400 for InvalidPhoneNumberError", async () => {
  const { services } = createServices({
    replyMessage: {
      run: async () => {
        throw new InvalidPhoneNumberError("Invalid phone");
      },
    },
  });
  const controller = new ReplyMessageController();
  const context = createContext({
    body: { chatId: "51987654321", messageId: "msg-1", message: "Reply" },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.equal(body.message, "Invalid phone");
});

test("ReplyMessageController returns 400 for EmptyMessageContentError", async () => {
  const { services } = createServices({
    replyMessage: {
      run: async () => {
        throw new EmptyMessageContentError("Empty reply content");
      },
    },
  });
  const controller = new ReplyMessageController();
  const context = createContext({
    body: { chatId: "51987654321", messageId: "msg-1", message: "Reply" },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.equal(body.message, "Empty reply content");
});

test("ReplyMessageController maps missing target messages to 404", async () => {
  const { services } = createServices({
    replyMessage: {
      run: async () => {
        throw new RecipientNotFoundError("Target message not found");
      },
    },
  });
  const controller = new ReplyMessageController();
  const context = createContext({
    body: {
      chatId: "51987654321",
      messageId: "msg-1",
      message: "Reply",
    },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 404);
  assert.deepEqual(body, {
    status: "Not Found",
    message: "Target message not found",
  });
});

test("BroadcastMessageController queues a valid payload", async () => {
  const { calls, services } = createServices();
  const controller = new BroadcastMessageController();
  const context = createContext({
    body: {
      chatIds: ["51987654321", "51987654322"],
      message: "Group update",
    },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 202);
  assert.equal(body.status, "queued");
  assert.equal(typeof body.jobId, "string");
});

test("BroadcastMessageController returns 400 for invalid payloads", async () => {
  const { services } = createServices();
  const controller = new BroadcastMessageController();
  const context = createContext({
    body: {
      chatIds: [],
      message: "Group update",
    },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.equal(body.status, "Bad Request");
  assert.match(String(body.message), /chatIds/i);
});

test("BroadcastMessageController limits recipient count", async () => {
  const { services } = createServices();
  const controller = new BroadcastMessageController();
  const context = createContext({
    body: {
      chatIds: Array.from({ length: 101 }, (_, index) => `5198765${String(index).padStart(4, "0")}`),
      message: "Group update",
    },
    services,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 400);
  assert.match(String(body.message), /100 recipients/i);
});

test("QRCodeController returns 202 when the QR code is not available yet", async () => {
  const controller = new QRCodeController();
  const context = createContext({
    body: {},
    services: {} as ServicesContainer,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 202);
  assert.deepEqual(body, {
    message: "QR code not available yet. Please try again.",
    status: "disconnected",
  });
});

test("WhatsappStatusController returns the current connection status", async () => {
  const controller = new WhatsappStatusController();
  const context = createContext({
    body: {},
    services: {} as ServicesContainer,
  });

  const response = await controller.run(context);
  const body = await readJsonResponse(response);

  assert.equal(response.status, 200);
  assert.equal(body.status, "disconnected");
  assert.equal(body.service, "whatsapp");
  assert.equal(typeof body.timestamp, "string");
});

// QRCodeController additional states (ready, qr available, error) require
// module-level mocking not available in Node.js 18. They should be added
// when upgrading to Node.js 22+ where mock.module() is supported.
