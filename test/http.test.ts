import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/lib/Shared/infrastructure/hono/createApp";
import { registerRoutes } from "../src/lib/Shared/infrastructure/routes/registerRoutes";

function createTestApp() {
  const app = createApp();
  registerRoutes(app);
  return app;
}

test("protected routes reject an invalid API key", async () => {
  const app = createTestApp();
  app.get("/protected", (c) => c.text("ok"));

  const response = await app.request("/api/v1/protected", {
    headers: { "x-api-key": "invalid" },
  });

  assert.equal(response.status, 401);
});

test("protected routes accept the configured API key", async () => {
  const app = createTestApp();
  app.get("/protected", (c) => c.text("ok"));

  const response = await app.request("/api/v1/protected", {
    headers: { "x-api-key": "test" },
  });

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
});

test("invalid JSON returns 400", async () => {
  const app = createTestApp();

  const response = await app.request("/api/v1/send-message", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": "test",
    },
    body: '{"chatId":',
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { message: "Invalid JSON body" });
});

test("live health returns 200 while the process is running", async () => {
  const app = createTestApp();

  const response = await app.request("/api/v1/health/live");

  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
});

test("ready health returns 503 while WhatsApp is disconnected", async () => {
  const app = createTestApp();

  const response = await app.request("/api/v1/health/ready");
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.equal(body.status, "not_ready");
  assert.equal(body.service, "whatsapp-n8n-server");
  assert.equal(body.whatsapp, "disconnected");
  assert.equal(typeof body.timestamp, "string");
});

test("responses include a correlation ID and metrics count requests", async () => {
  const app = createTestApp();

  const health = await app.request("/api/v1/health/live", {
    headers: { "x-request-id": "request-123" },
  });
  const metrics = await app.request("/api/v1/metrics");

  assert.equal(health.headers.get("x-request-id"), "request-123");
  assert.match(await metrics.text(), /http_requests_total\{method="GET",status="200"\}/);
});

test("idempotency replays the first response without running the handler again", async () => {
  const app = createTestApp();
  let calls = 0;

  app.post("/idempotent", async (c) => {
    calls += 1;
    return c.json({ calls, body: await c.req.text() });
  });

  const init = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": "test",
      "idempotency-key": "replay-key",
    },
    body: '{"value":1}',
  };
  const first = await app.request("/api/v1/idempotent", init);
  const second = await app.request("/api/v1/idempotent", init);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { calls: 1, body: '{"value":1}' });
  assert.equal(calls, 1);
});

test("idempotency rejects reusing a key for a different request", async () => {
  const app = createTestApp();
  app.post("/idempotent-conflict", (c) => c.text("ok"));

  const first = await app.request("/api/v1/idempotent-conflict", {
    method: "POST",
    headers: { "x-api-key": "test", "idempotency-key": "conflict-key" },
    body: "first",
  });
  const second = await app.request("/api/v1/idempotent-conflict", {
    method: "POST",
    headers: { "x-api-key": "test", "idempotency-key": "conflict-key" },
    body: "second",
  });

  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
});

test("broadcast job status returns 404 for an unknown job", async () => {
  const app = createTestApp();

  const response = await app.request("/api/v1/broadcasts/missing", {
    headers: { "x-api-key": "test" },
  });

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    status: "Not Found",
    message: "Broadcast job not found",
  });
});

test("protected routes enforce the per-key rate limit", async () => {
  const app = createTestApp();
  app.get("/rate-limited", (c) => c.text("ok"));

  let response: Response | undefined;

  for (let request = 0; request <= 60; request += 1) {
    response = await app.request("/api/v1/rate-limited", {
      headers: { "x-api-key": "test" },
    });
  }

  assert.equal(response?.status, 429);
  assert.equal(response?.headers.get("Retry-After") !== null, true);
});
