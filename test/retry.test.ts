import assert from "node:assert/strict";
import { test } from "node:test";
import {
  withRetries,
} from "../src/lib/Whatsapp/infrastructure/services/retry";

test("withRetries retries transient failures and returns the result", async () => {
  let attempts = 0;

  const result = await withRetries(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("network timeout");
      return "sent";
    },
    { maxRetries: 2, delayMs: 0, shouldRetry: (error) => error instanceof Error && error.message === "network timeout" },
  );

  assert.equal(result, "sent");
  assert.equal(attempts, 3);
});

test("withRetries does not retry non-transient failures", async () => {
  let attempts = 0;

  await assert.rejects(
    () =>
      withRetries(
        async () => {
          attempts += 1;
          throw new Error("Recipient not found");
        },
        { maxRetries: 2, delayMs: 0, shouldRetry: (error) => error instanceof Error && error.message === "network timeout" },
      ),
    { message: "Recipient not found" },
  );

  assert.equal(attempts, 1);
});
