import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Client } from "whatsapp-web.js";
import { test } from "node:test";
import { Pool } from "pg";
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
