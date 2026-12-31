import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { env } from "../src/lib/Shared/infrastructure/config/env";
import {
  createIncomingMessageWebhook,
  deliverWebhook,
  notifyIncomingMessage,
  notifyMessageStatus,
  readStoredMedia,
  serializeProviderMessageId,
  stopWebhookDeliveries,
  storeIncomingMedia,
} from "../src/lib/Whatsapp/infrastructure/services/WebhookService";

test("createIncomingMessageWebhook maps incoming WhatsApp messages", () => {
  assert.deepEqual(
    createIncomingMessageWebhook({
      id: { _serialized: "message-id" },
      from: "group@g.us",
      author: "51987654321@c.us",
      body: "Hello",
      timestamp: 123,
      type: "chat",
      _data: { caption: "A caption", quotedStanzaID: "quoted-id" },
    }),
    {
      event: "message.received",
      messageId: "message-id",
      providerMessageId: "message-id",
      direction: "inbound",
      type: "chat",
      messageType: "text",
      chatId: "group@g.us",
      from: "51987654321@c.us",
      body: "Hello",
      timestamp: 123,
      instanceId: "default",
      caption: "A caption",
      quotedMessageId: "quoted-id",
    },
  );
});

test("normalizes supported WhatsApp Web message types and omits unsupported types", () => {
  const base = {
    id: { _serialized: "message-id" },
    from: "51987654321@c.us",
    body: "Hello",
    timestamp: 123,
  };

  for (const [type, messageType] of [
    ["text", "text"],
    ["image", "image"],
    ["audio", "audio"],
    ["ptt", "audio"],
    ["video", "video"],
    ["document", "document"],
  ]) {
    assert.equal(
      createIncomingMessageWebhook({ ...base, type }).messageType,
      messageType,
    );
  }

  const unsupported = createIncomingMessageWebhook({ ...base, type: "sticker" });
  assert.equal(unsupported.type, "sticker");
  assert.equal("messageType" in unsupported, false);
});

test("reconstructs a stable provider message ID when _serialized is absent", () => {
  const id = {
    fromMe: false,
    remote: "51987654321@c.us",
    id: "ABC123",
  };
  const providerMessageId = "false_51987654321@c.us_ABC123";

  assert.equal(serializeProviderMessageId(id), providerMessageId);
  assert.deepEqual(
    createIncomingMessageWebhook({
      id,
      from: "51987654321@c.us",
      body: "Hello",
      timestamp: 123,
      type: "chat",
    }),
    {
      event: "message.received",
      messageId: providerMessageId,
      providerMessageId,
      direction: "inbound",
      type: "chat",
      messageType: "text",
      chatId: "51987654321@c.us",
      from: "51987654321@c.us",
      body: "Hello",
      timestamp: 123,
      instanceId: "default",
    },
  );
  assert.equal(serializeProviderMessageId({}), undefined);
});

test("createIncomingMessageWebhook includes the originating instance", () => {
  const payload = createIncomingMessageWebhook(
    {
      id: { _serialized: "message-id" },
      from: "51987654321@c.us",
      body: "Hello",
      timestamp: 123,
    },
    "sales",
  );

  assert.equal(payload.instanceId, "sales");
});

test("inbound media is stored within the byte limit and closes oversized streams", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "whatsapp-media-"));
  const previous = {
    MEDIA_DIR: env.MEDIA_DIR,
    MEDIA_MAX_BYTES: env.MEDIA_MAX_BYTES,
  };
  env.MEDIA_DIR = directory;
  env.MEDIA_MAX_BYTES = 4;
  t.after(async () => {
    Object.assign(env, previous);
    await rm(directory, { recursive: true, force: true });
  });

  const message = {
    id: { _serialized: "message-id" },
    from: "51123456789@c.us",
    body: "",
    timestamp: 123,
    hasMedia: true,
  };
  const media = await storeIncomingMedia(
    {
      ...message,
      downloadMediaStream: async ({ chunkSize }) => {
        assert.equal(chunkSize, 4);
        return {
          stream: (async function* () {
            yield Buffer.from("ab");
            yield Buffer.from("cd");
          })(),
          mimetype: "text/plain",
          filename: "demo.txt",
        };
      },
    },
    "sales",
  );
  assert.ok(media);
  assert.equal(media.mimetype, "text/plain");
  assert.equal(media.filename, "demo.txt");
  assert.deepEqual(await readStoredMedia("sales", media.mediaId), {
    data: Buffer.from("abcd"),
    filename: `${media.mediaId}.plain`,
  });
  assert.equal(await readStoredMedia("support", media.mediaId), undefined);

  const voiceNote = await storeIncomingMedia(
    {
      ...message,
      downloadMediaStream: async () => ({
        stream: (async function* () {
          yield Buffer.from("ogg");
        })(),
        mimetype: "audio/ogg; codecs=opus",
      }),
    },
    "voice",
  );
  assert.ok(voiceNote);
  assert.equal(voiceNote.mimetype, "audio/ogg; codecs=opus");
  assert.equal(
    (await readStoredMedia("voice", voiceNote.mediaId))?.filename,
    `${voiceNote.mediaId}.ogg`,
  );

  let closed = false;
  const oversized = await storeIncomingMedia(
    {
      ...message,
      downloadMediaStream: async () => ({
        stream: (async function* () {
          try {
            yield Buffer.from("ab");
            yield Buffer.from("cde");
            assert.fail("Oversized streams must stop without reading further");
          } finally {
            closed = true;
          }
        })(),
      }),
    },
    "sales",
  );
  assert.equal(oversized, undefined);
  assert.equal(closed, true);
  assert.deepEqual(await readdir(join(directory, "sales")), [
    `${media.mediaId}.plain`,
  ]);
});

test("deliverWebhook signs the JSON payload", async () => {
  const payload = {
    ...createIncomingMessageWebhook(
      {
        id: { _serialized: "message-id" },
        from: "51987654321@c.us",
        body: "Hello",
        timestamp: 123,
        type: "chat",
      },
      "sales",
    ),
    media: {
      mediaId: "70b98d1f-e7ef-451b-a5b1-390161132d56",
      mimetype: "image/jpeg",
      filename: "photo.jpg",
    },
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
  assert.equal(requestBody.includes("base64"), false);
  assert.equal(requestBody.includes('"data"'), false);
  assert.equal(
    signature,
    `sha256=${createHmac("sha256", "secret").update(requestBody).digest("hex")}`,
  );
});

test("a fetch network error retries, and a logging failure cannot change the delivery result", async () => {
  let calls = 0;
  const records: unknown[][] = [];
  const event = createIncomingMessageWebhook({
    id: { _serialized: "message-id" },
    from: "51123456789@c.us", body: "demo", timestamp: 123, type: "chat",
  });
  await deliverWebhook("https://example.com/webhook", "secret", event, async () => {
    if (++calls === 1) throw new TypeError("fetch failed");
    return new Response(null, { status: 204 });
  }, {
    recordWebhookAttempt: async (_id, _url, _payload, status, attempts) => {
      records.push([status, attempts]);
      throw new Error("temporary logging failure");
    },
  });
  assert.equal(calls, 2);
  assert.deepEqual(records, [["delivered", 2]]);
});

test("signed delivery does not follow webhook redirects", async () => {
  const event = createIncomingMessageWebhook({
    id: { _serialized: "message-id" },
    from: "51123456789@c.us", body: "demo", timestamp: 123,
  });
  let calls = 0;
  let policy: RequestRedirect | undefined;
  await assert.rejects(deliverWebhook("https://example.com/webhook", "secret", event, async (_url, options) => {
    calls++;
    policy = options?.redirect;
    return new Response(null, { status: 307, headers: { location: "https://example.org/" } });
  }, null), /307/);
  assert.equal(policy, "manual");
  assert.equal(calls, 1);
});

test("shutdown stops new webhooks and waits for media and delivery already in flight", async (t) => {
  const previous = {
    WEBHOOK_URL: env.WEBHOOK_URL,
    WEBHOOK_SECRET: env.WEBHOOK_SECRET,
    POSTGRES_URL: env.POSTGRES_URL,
  };
  env.WEBHOOK_URL = "https://example.test/webhook";
  env.WEBHOOK_SECRET = "secret";
  env.POSTGRES_URL = undefined;
  t.after(() => {
    Object.assign(env, previous);
  });

  const media = Promise.withResolvers<undefined>();
  const response = Promise.withResolvers<Response>();
  const requestStarted = Promise.withResolvers<void>();
  const events: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, options: { body: string }) => {
    const { event } = JSON.parse(options.body);
    events.push(event);
    if (event !== "message.received") return new Response(null, { status: 204 });
    requestStarted.resolve();
    return response.promise;
  });

  const incoming = notifyIncomingMessage({
    id: { _serialized: "message-id" },
    from: "51123456789@c.us",
    body: "",
    timestamp: 123,
    hasMedia: true,
    downloadMediaStream: () => media.promise,
  });

  let stopped = false;
  const shutdown = stopWebhookDeliveries().then(() => {
    stopped = true;
  });
  await notifyMessageStatus("after-shutdown", 1, "default");
  assert.deepEqual(events, []);
  assert.equal(stopped, false);

  media.resolve(undefined);
  await requestStarted.promise;
  assert.equal(stopped, false);

  response.resolve(new Response(null, { status: 204 }));
  await Promise.all([incoming, shutdown]);
  assert.deepEqual(events, ["message.received"]);
  assert.equal(stopped, true);
});
