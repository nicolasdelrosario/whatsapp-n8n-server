import assert from "node:assert/strict";
import { test } from "node:test";
import { BroadcastQueue } from "../src/lib/Whatsapp/infrastructure/services/BroadcastQueue";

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

  await nextTurn();

  assert.equal(queue.get(partial.id)?.status, "partial");
  assert.equal(queue.get(failed.id)?.status, "failed");
  assert.equal(queue.get(failed.id)?.error, "Broadcast could not be processed");
});
