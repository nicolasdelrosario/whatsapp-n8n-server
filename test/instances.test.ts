import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Client } from "whatsapp-web.js";
import { test } from "node:test";
import { Pool } from "pg";
import whatsapp from "whatsapp-web.js";
import { env } from "../src/lib/Shared/infrastructure/config/env";
import { createApp } from "../src/lib/Shared/infrastructure/hono/createApp";
import { registerRoutes } from "../src/lib/Shared/infrastructure/routes/registerRoutes";
import { getGatewayStore } from "../src/lib/Shared/infrastructure/stores/GatewayStore";
import {
  DEFAULT_INSTANCE_ID,
  getAuthClientId,
  WhatsAppClientManager,
  validateInstanceId,
  whatsappClientManager,
} from "../src/lib/Whatsapp/infrastructure/WhatsappClient";

test("default WhatsApp instance keeps the pre-upgrade auth ID", () => {
  assert.equal(getAuthClientId(DEFAULT_INSTANCE_ID), "whatsapp-n8n-server");
  assert.equal(getAuthClientId("sales"), "whatsapp-n8n-server-sales");
});

test("instance state is isolated and IDs are validated", () => {
  const manager = new WhatsAppClientManager();
  manager.createInstance("one");
  manager.createInstance("two");

  assert.equal(manager.getStatus(DEFAULT_INSTANCE_ID), "disconnected");
  assert.equal(manager.getStatus("one"), "disconnected");
  assert.equal(manager.getQrCode("two"), null);
  assert.deepEqual(manager.listInstances(), [DEFAULT_INSTANCE_ID, "one", "two"]);
  assert.throws(() => validateInstanceId("../unsafe"), /instanceId/);
  assert.throws(() => manager.getStatus("has spaces"), /instanceId/);
});

test("instance lifecycle routes preserve the legacy status route", async () => {
  const app = createApp();
  registerRoutes(app);
  const headers = { "x-api-key": "test" };

  const legacy = await app.request("/api/v1/status", { headers });
  const scoped = await app.request("/api/v1/instances/scoped/status", { headers });
  const invalid = await app.request("/api/v1/instances/bad%20id/status", { headers });

  assert.equal(legacy.status, 200);
  assert.equal(scoped.status, 200);
  assert.equal(invalid.status, 400);
});

test("instances can be created and deleted without durable metadata", async () => {
  const app = createApp();
  registerRoutes(app);
  const headers = { "x-api-key": "test", "content-type": "application/json" };

  const created = await app.request("/api/v1/instances", {
    method: "POST", headers, body: JSON.stringify({ instanceId: "temporary" }),
  });
  const deleted = await app.request("/api/v1/instances/temporary", { method: "DELETE", headers });

  assert.equal(created.status, 201);
  assert.equal(deleted.status, 200);
});


test("disconnect during launch ignores stale ready events and closes before reconnecting", async () => {
  const browserStarted = Promise.withResolvers<void>();
  const launch = Promise.withResolvers<void>();
  const first = Object.assign(new EventEmitter(), {
    initialize: async () => {
      browserStarted.resolve();
      await launch.promise;
    },
    destroy: async () => { closed++; },
    setBackgroundSync: async () => {},
  });
  const next = Object.assign(new EventEmitter(), {
    initialize: async () => {},
    destroy: async () => {},
    setBackgroundSync: async () => {},
  });
  let closed = 0;
  let created = 0;
  const manager = new WhatsAppClientManager(() =>
    (created++ === 0 ? first : next) as unknown as Client,
  );
  await manager.connect();
  await browserStarted.promise;
  assert.throws(() => manager.requireReady(), /not ready/);
  const closing = manager.disconnect();
  const reconnecting = manager.connect();
  first.emit("ready");
  assert.equal(manager.getStatus(), "disconnected");
  assert.equal(created, 1);
  launch.resolve();
  await Promise.all([closing, reconnecting]);
  assert.equal(closed, 1);
  assert.equal(created, 2);
  first.emit("ready");
  assert.throws(() => manager.requireReady(), /not ready/);
  next.emit("ready");
  assert.equal(manager.requireReady(), next);
  await manager.close();
});

test("sending and reading chat history return 503 without waiting for authentication", async () => {
  const app = createApp();
  registerRoutes(app);
  const headers = { "x-api-key": "test", "content-type": "application/json" };
  const send = await app.request("/api/v1/send-message", {
    method: "POST", headers, body: JSON.stringify({ chatId: "51123456789", message: "test" }),
  });
  const history = await app.request("/api/v1/instances/offline/chats", { headers });
  assert.equal(send.status, 503);
  assert.equal(send.headers.get("Retry-After"), "5");
  assert.equal(history.status, 503);
});

test("deletion cancels a reconnect already waiting for the previous browser", async () => {
  let clients = 0;
  const stopped = Promise.withResolvers<void>();
  const manager = new WhatsAppClientManager(() => {
    clients++;
    return Object.assign(new EventEmitter(), {
      initialize: async () => {},
      destroy: () => stopped.promise,
    }) as unknown as Client;
  });
  await manager.connect("sales");
  const disconnecting = manager.disconnect("sales");
  const reconnecting = manager.connect("sales");
  const removing = manager.deleteInstance("sales");
  stopped.resolve();
  await Promise.all([disconnecting, reconnecting, removing]);

  assert.equal(manager.hasInstance("sales"), false);
  assert.equal(clients, 1);
});

test("shutdown cancels pending reconnects and closes the manager to new instances", async () => {
  let clients = 0;
  const stopped = Promise.withResolvers<void>();
  const manager = new WhatsAppClientManager(() => {
    clients++;
    return Object.assign(new EventEmitter(), {
      initialize: async () => {},
      destroy: () => stopped.promise,
    }) as unknown as Client;
  });
  await manager.connect();
  const disconnecting = manager.disconnect();
  const reconnecting = manager.connect();
  const closing = manager.close();
  const named = manager.connect("late");
  stopped.resolve();
  await Promise.all([disconnecting, reconnecting, closing, named]);

  assert.equal(manager.hasInstance("late"), false);
  assert.equal(clients, 1);
});

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

const createReconnectingManager = (
  initialize: () => Promise<void> = async () => {},
) => {
  const browsers: EventEmitter[] = [];
  const clients: EventEmitter[] = [];
  const manager = new WhatsAppClientManager(() => {
    const pupBrowser = new EventEmitter();
    const client = Object.assign(new EventEmitter(), {
      pupBrowser,
      pupPage: new EventEmitter(),
      initialize,
      destroy: async () => {},
      setBackgroundSync: async () => {},
    });
    browsers.push(pupBrowser);
    clients.push(client);
    return client as unknown as Client;
  });
  return { browsers, clients, manager };
};

test("a Chromium crash takes the instance offline and reconnects it", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { browsers, clients, manager } = createReconnectingManager();
  await manager.connect();
  await turn();
  clients[0]?.emit("ready");
  assert.equal(manager.getStatus(), "ready");

  browsers[0]?.emit("disconnected");
  assert.equal(manager.getStatus(), "disconnected");
  await turn();
  t.mock.timers.tick(4_999);
  assert.equal(clients.length, 1);
  t.mock.timers.tick(1);
  assert.equal(clients.length, 2);
  await turn();
  clients[1]?.emit("ready");
  assert.equal(manager.getStatus(), "ready");
  await manager.close();
});

test("failed launches back off, and disconnecting stops the retries", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { clients, manager } = createReconnectingManager(async () => {
    throw new Error("auth timeout");
  });
  await manager.connect();
  await turn();
  t.mock.timers.tick(5_000);
  await turn();
  assert.equal(clients.length, 2);
  t.mock.timers.tick(5_000);
  await turn();
  assert.equal(clients.length, 2);
  t.mock.timers.tick(5_000);
  await turn();
  assert.equal(clients.length, 3);

  await manager.disconnect();
  t.mock.timers.tick(600_000);
  await turn();
  assert.equal(clients.length, 3);
  await manager.close();
});

test("a failed injection after a navigation reconnects instead of ending the process", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  type InjectingClient = Client & { inject: () => Promise<void> };
  const clients: InjectingClient[] = [];
  t.mock.method(whatsapp.Client.prototype, "initialize", async function (this: InjectingClient) {
    clients.push(this);
  });
  t.mock.method(whatsapp.Client.prototype, "inject", async () => {
    throw "auth timeout";
  });
  const manager = new WhatsAppClientManager();
  await manager.connect();
  await turn();
  clients[0]?.emit("ready");
  assert.equal(manager.getStatus(), "ready");

  await clients[0]?.inject();
  assert.equal(manager.getStatus(), "disconnected");
  await turn();
  t.mock.timers.tick(5_000);
  await turn();
  assert.equal(clients.length, 2);
  await manager.close();
});

test("chat history accepts phone numbers and returns 404 for unknown chats", async (t) => {
  const requested: string[] = [];
  t.mock.method(whatsappClientManager, "requireReady", () => ({
    getChatById: async (chatId: string) => {
      requested.push(chatId);
      if (chatId !== "51123456789@c.us") return undefined;
      return {
        fetchMessages: async () => [
          {
            id: { fromMe: false, remote: chatId, id: "ABC123" },
            from: chatId,
            to: "51987654321@c.us",
            body: "Hello",
            type: "chat",
            timestamp: 123,
          },
        ],
      };
    },
  }));
  const app = createApp();
  registerRoutes(app);
  const headers = { "x-api-key": "test" };
  const history = (chatId: string) =>
    app.request(`/api/v1/instances/default/chats/${chatId}/messages`, { headers });

  const found = await history("51123456789");
  assert.equal(found.status, 200);
  assert.deepEqual(await found.json(), [
    {
      providerMessageId: "false_51123456789@c.us_ABC123",
      messageId: "false_51123456789@c.us_ABC123",
      from: "51123456789@c.us",
      to: "51987654321@c.us",
      body: "Hello",
      type: "chat",
      timestamp: 123,
    },
  ]);
  const missing = await history("unknown@g.us");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { message: "Chat not found" });
  assert.deepEqual(requested, ["51123456789@c.us", "unknown@g.us"]);
});

const connectionString = process.env.TEST_DATABASE_URL;
test("instance routes keep implicit connections visible in PostgreSQL", {
  skip: !connectionString,
  timeout: 10_000,
}, async (t) => {
  assert.ok(connectionString);
  const admin = new Pool({ connectionString });
  const schema = `instances_test_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const scoped = new URL(connectionString);
  scoped.searchParams.set("options", `-c search_path=${schema}`);
  const previous = env.POSTGRES_URL;
  env.POSTGRES_URL = scoped.href;
  const store = getGatewayStore()!;
  t.after(async () => {
    env.POSTGRES_URL = previous;
    await store.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  t.mock.method(whatsappClientManager, "connect", async (id: string) => {
    whatsappClientManager.createInstance(id);
  });
  await store.saveInstance("other");
  const app = createApp();
  registerRoutes(app);
  const headers = { "x-api-key": "test" };
  const list = async () => (await app.request("/api/v1/instances", { headers })).json();

  assert.deepEqual(await list(), { instances: ["default", "other"] });
  const connected = await app.request("/api/v1/instances/sales/connect", {
    method: "POST",
    headers,
  });
  assert.equal(connected.status, 202);
  assert.deepEqual((await store.listInstances()).map((item) => item.id), ["other", "sales"]);
  const removed = await app.request("/api/v1/instances/sales", { method: "DELETE", headers });
  assert.equal(removed.status, 200);
  assert.deepEqual(await list(), { instances: ["default", "other"] });
});
