import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Hono } from "hono";
import { Pool } from "pg";
import { createIdempotencyMiddleware } from "../src/lib/Shared/infrastructure/hono/middlewares/idempotencyMiddleware";
import { onError } from "../src/lib/Shared/infrastructure/hono/middlewares/onError";
import { WhatsappClientIsNotReadyError } from "../src/lib/Whatsapp/domain/exceptions/WhatsappClientIsNotReadyError";
import { DurableBroadcastQueue } from "../src/lib/Whatsapp/infrastructure/services/DurableBroadcastQueue";
import { GatewayStore } from "../src/lib/Shared/infrastructure/stores/GatewayStore";

const connectionString = process.env.TEST_DATABASE_URL;

test("PostgreSQL gateway reservations and restart recovery", { skip: !connectionString, timeout: 10_000 }, async (t) => {
  const admin = new Pool({ connectionString });
  const schema = `gateway_test_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  const store = new GatewayStore(pool);

  await t.test("executes only the reservation holder and replays a completed response", async () => {
    const app = new Hono();
    app.use("*", createIdempotencyMiddleware(() => store));
    let calls = 0;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    app.post("/send", async (c) => {
      calls++;
      entered.resolve();
      await release.promise;
      return c.json({ calls });
    });
    const send = async (body: string) =>
      app.request("/send", { method: "POST", headers: { "idempotency-key": "test" }, body });
    const first = send("one");
    await Promise.race([
      entered.promise,
      first.then(() => assert.fail("first request returned before execution")),
    ]);
    try {
      assert.equal((await send("one")).status, 409);
      assert.equal((await send("different")).status, 409);
      assert.equal(calls, 1);
    } finally {
      release.resolve();
    }
    assert.deepEqual(await (await first).json(), { calls: 1 });
    assert.deepEqual(await (await send("one")).json(), { calls: 1 });

    await pool.query("UPDATE gateway_idempotency SET expires_at=NOW()-INTERVAL '1 second'");
    assert.deepEqual(await (await send("two")).json(), { calls: 2 });
    assert.deepEqual(await (await send("two")).json(), { calls: 2 });
  });

  await t.test("reserving a key purges the expired ones", async () => {
    const count = async () =>
      (await pool.query("SELECT 1 FROM gateway_idempotency WHERE route_key IN ('expired','live')")).rowCount;
    const purging = new GatewayStore(pool);
    await pool.query(
      "INSERT INTO gateway_idempotency (route_key, fingerprint, expires_at) VALUES ('expired','a',NOW()-INTERVAL '1 second'),('live','b',NOW()+INTERVAL '1 hour')",
    );
    assert.equal(await count(), 2);
    assert.equal(await purging.reserveIdempotency("purge-trigger", "c"), true);
    assert.equal(await count(), 1);
    assert.equal((await purging.getIdempotency("live"))?.fingerprint, "b");
  });

  await t.test("a definite pre-send 503 releases the key without relaxing unknown failures", async () => {
    const app = new Hono();
    app.onError(onError);
    app.use("*", createIdempotencyMiddleware(() => store));
    let ready = false;
    let calls = 0;
    app.post("/readiness", (c) => {
      if (!ready) throw new WhatsappClientIsNotReadyError("WhatsApp client is not ready");
      return c.json({ calls: ++calls });
    });
    app.post("/unknown", (c) => c.json({ error: "unknown outcome" }, 500));
    const send = (path: string) =>
      app.request(path, { method: "POST", headers: { "idempotency-key": "stable" }, body: "payload" });
    assert.equal((await send("/readiness")).status, 503);
    ready = true;
    assert.deepEqual(await (await send("/readiness")).json(), { calls: 1 });
    assert.deepEqual(await (await send("/readiness")).json(), { calls: 1 });
    assert.equal((await send("/unknown")).status, 500);
    assert.equal((await send("/unknown")).status, 409);
  });

  await t.test("restart fails interrupted jobs without replaying them", async () => {
    assert.equal(await store.getJob("missing"), undefined);
    const interrupted = randomUUID();
    const queued = randomUUID();
    const offline = randomUUID();
    await store.enqueueJob(offline, "offline", { chatIds: ["51123456789"], message: "test" });
    await store.enqueueJob(interrupted, "default", {});
    assert.equal((await store.claimJob(["default"]))?.id, interrupted);
    await store.enqueueJob(queued, "default", {});

    const restarted = new GatewayStore(pool);
    assert.equal((await restarted.getJob(interrupted))?.status, "processing");
    await restarted.failInterruptedJobs();
    const failed = await restarted.getJob(interrupted);
    assert.equal(failed?.status, "failed");
    assert.match(failed?.error ?? "", /may have already received/);
    assert.equal((await restarted.claimJob(["default"]))?.id, queued);
    await restarted.finishJob(queued, "completed", { sent: 1, failed: [] });
    assert.equal((await restarted.getJob(queued))?.status, "completed");
    assert.equal(await restarted.claimJob(["default"]), undefined);
    const offlineJob = await restarted.getJob(offline);
    assert.deepEqual(JSON.parse(JSON.stringify(offlineJob)), {
      id: offline,
      status: "queued",
      createdAt: offlineJob?.createdAt.toISOString(),
    });
  });

  await t.test("a database failure after delivery retries only the job status write", async () => {
    let deliveries = 0;
    let writes = 0;
    const queue = new DurableBroadcastQueue(
      { run: async () => {
        deliveries++;
        return { sent: 1, failed: [] };
      } },
      {
        enqueueJob: store.enqueueJob.bind(store),
        failInterruptedJobs: store.failInterruptedJobs.bind(store),
        claimJob: store.claimJob.bind(store),
        finishJob: async (...args) => {
          if (++writes === 1) throw new Error("temporary database failure");
          await store.finishJob(...args);
        },
      },
      () => ["delivery-test"],
    );
    try {
      queue.start();
      const { id } = await queue.enqueue("delivery-test", ["51123456789"], "test");
      for (let i = 0; i < 40 && (await store.getJob(id))?.status !== "completed"; i++)
        await delay(50);
      assert.equal((await store.getJob(id))?.status, "completed");
      assert.equal(writes, 2);
      assert.equal(deliveries, 1);
    } finally {
      await queue.stop();
    }
  });

  await t.test("webhook delivery records the actual request count", async () => {
    const payload = { event: "message.received" };
    await store.recordWebhookAttempt("trace", "https://example.com", payload, "delivered", 2);
    const { rows: [row] } = await pool.query("SELECT attempts, status, delivered_at FROM gateway_webhook_attempts");
    assert.equal(row?.attempts, 2);
    assert.equal(row?.status, "delivered");
    assert.ok(row?.delivered_at);
  });

});
