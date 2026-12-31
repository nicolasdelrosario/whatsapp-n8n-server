import assert from "node:assert/strict";
import { test } from "node:test";
import { BroadcastQueue } from "../src/lib/Whatsapp/infrastructure/services/BroadcastQueue";
import { DurableBroadcastQueue } from "../src/lib/Whatsapp/infrastructure/services/DurableBroadcastQueue";

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

test("BroadcastQueue processes broadcasts one at a time", async () => {
  const queue = new BroadcastQueue();
  let releaseFirst: (() => void) | undefined;
  const first = queue.enqueue(
    () =>
      new Promise((resolve) => {
        releaseFirst = () => resolve({ sent: 1, failed: [] });
      }),
  );
  const second = queue.enqueue(async () => ({ sent: 1, failed: [] }));

  await nextTurn();
  assert.equal(queue.get(first.id)?.status, "processing");
  assert.equal(queue.get(second.id)?.status, "queued");

  releaseFirst?.();
  await nextTurn();

  assert.equal(queue.get(first.id)?.status, "completed");
  assert.equal(queue.get(second.id)?.status, "completed");
});

test("BroadcastQueue records partial and failed jobs", async () => {
  const queue = new BroadcastQueue();
  const partial = queue.enqueue(async () => ({
    sent: 1,
    failed: [{ chatId: "51987654322", reason: "Message could not be sent" }],
  }));
  const failed = queue.enqueue(async () => {
    throw new Error("client disconnected");
  });
  const noneSent = queue.enqueue(async () => ({
    sent: 0,
    failed: [{ chatId: "51987654322", reason: "Message could not be sent" }],
  }));

  await nextTurn();

  assert.equal(queue.get(partial.id)?.status, "partial");
  assert.equal(queue.get(failed.id)?.status, "failed");
  assert.equal(queue.get(failed.id)?.error, "Broadcast could not be processed");
  assert.equal(queue.get(noneSent.id)?.status, "failed");
});

test("BroadcastQueue keeps active jobs and expires completed jobs after one day", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const queue = new BroadcastQueue();
  const first = Promise.withResolvers<{ sent: number; failed: [] }>();
  const processing = queue.enqueue(() => first.promise);
  const queued = queue.enqueue(async () => ({ sent: 1, failed: [] }));

  const day = 24 * 60 * 60 * 1000;
  t.mock.timers.tick(day);
  assert.equal(queue.get(processing.id)?.status, "processing");
  assert.equal(queue.get(queued.id)?.status, "queued");

  first.resolve({ sent: 1, failed: [] });
  await nextTurn();
  assert.equal(queue.get(processing.id)?.status, "completed");
  assert.equal(queue.get(queued.id)?.status, "completed");
  t.mock.timers.tick(day);
  assert.equal(queue.get(processing.id), undefined);
  assert.equal(queue.get(queued.id), undefined);
});

test(
  "DurableBroadcastQueue requeues an unstarted claim and waits for the write when stopping",
  { timeout: 2000 },
  async () => {
    const claiming = Promise.withResolvers<void>();
    const claim = Promise.withResolvers<{
      id: string;
      instanceId: string;
      payload: Record<string, unknown>;
    }>();
    const writing = Promise.withResolvers<{ id: string; status: string }>();
    const write = Promise.withResolvers<void>();
    let deliveries = 0;
    const queue = new DurableBroadcastQueue(
      {
        run: async () => {
          deliveries++;
          return { sent: 1, failed: [] };
        },
      },
      {
        enqueueJob: async () => {},
        failInterruptedJobs: async () => {},
        claimJob: () => {
          claiming.resolve();
          return claim.promise;
        },
        finishJob: async (id, status) => {
          writing.resolve({ id, status });
          await write.promise;
        },
      },
      () => ["default"],
    );

    queue.start();
    await claiming.promise;
    let stopped = false;
    const stopping = queue.stop().then(() => {
      stopped = true;
    });
    claim.resolve({ id: "job", instanceId: "default", payload: {} });
    try {
      assert.deepEqual(await writing.promise, { id: "job", status: "queued" });
      assert.equal(stopped, false);
    } finally {
      write.resolve();
      await stopping;
    }
    assert.equal(deliveries, 0);
  },
);

test("DurableBroadcastQueue aborts a running broadcast on stop and saves its result", { timeout: 2000 }, async () => {
  const running = Promise.withResolvers<void>();
  const writes: unknown[][] = [];
  const result = {
    sent: 1,
    failed: [{ chatId: "51987654321", reason: "Gateway stopped before sending" }],
  };
  let claimed = false;
  const queue = new DurableBroadcastQueue(
    {
      run: async (_chatIds, _message, _delay, _instanceId, signal) => {
        assert.ok(signal);
        running.resolve();
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        return result;
      },
    },
    {
      enqueueJob: async () => {},
      failInterruptedJobs: async () => {},
      claimJob: async () => {
        if (claimed) return undefined;
        claimed = true;
        return { id: "job", instanceId: "default", payload: {} };
      },
      finishJob: async (...args) => {
        writes.push(args);
      },
    },
    () => ["default"],
  );
  queue.start();
  await running.promise;
  await queue.stop();
  assert.deepEqual(writes, [["job", "partial", result]]);
});
