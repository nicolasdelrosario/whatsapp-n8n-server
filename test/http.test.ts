import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { env } from "../src/lib/Shared/infrastructure/config/env";
import { createApp } from "../src/lib/Shared/infrastructure/hono/createApp";
import { createIdempotencyMiddleware } from "../src/lib/Shared/infrastructure/hono/middlewares/idempotencyMiddleware";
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

test("OpenAPI declares the path parameters for chat and media routes", async () => {
  const response = await createTestApp().request("/api/v1/openapi.json");
  assert.equal(response.status, 200);
  const spec = await response.json();
  for (const [path, parameter] of [
    ["/instances/{instanceId}/chats", null],
    ["/instances/{instanceId}/chats/{chatId}/messages", "chatId"],
    ["/instances/{instanceId}/media/{mediaId}", "mediaId"],
  ] as const) {
    const parameters = spec.paths[path].get.parameters;
    assert.ok(
      parameters.some(
        (entry: { $ref?: string }) =>
          entry.$ref === "#/components/parameters/InstanceId",
      ),
    );
    if (parameter) {
      const local = parameters.find(
        (entry: { name?: string }) => entry.name === parameter,
      );
      assert.equal(local?.in, "path");
      assert.equal(local?.required, true);
    }
  }
});

test("OpenAPI describes instance, message and retry response contracts", async () => {
  const app = createTestApp();
  const spec = await (await app.request("/api/v1/openapi.json")).json();
  const resolve = (ref: string) =>
    ref.slice(2).split("/").reduce((value, key) => value[key], spec);
  const response = (path: string, method: string, status: number) => {
    const definition = spec.paths[path][method].responses[status];
    assert.ok(definition, `${method.toUpperCase()} ${path} ${status}`);
    return definition.$ref ? resolve(definition.$ref) : definition;
  };
  const schema = (path: string, method: string, status: number) =>
    resolve(
      response(path, method, status).content["application/json"].schema.$ref,
    );

  for (const [path, method, status, key] of [
    ["/instances", "get", 200, "instances"],
    ["/instances", "post", 201, "instanceId"],
    ["/instances/{instanceId}/status", "get", 200, "timestamp"],
    ["/instances/{instanceId}/qr", "get", 202, "message"],
    ["/instances/{instanceId}/connect", "post", 202, "instanceId"],
    ["/instances/{instanceId}/disconnect", "post", 200, "status"],
    ["/instances/{instanceId}", "delete", 200, "status"],
    ["/instances/{instanceId}/messages", "post", 200, "providerMessageId"],
    ["/instances/{instanceId}/broadcast-message", "post", 202, "jobId"],
  ] as const) {
    const body = schema(path, method, status);
    assert.ok(
      body.required.includes(key),
      `${method.toUpperCase()} ${path} ${key}`,
    );
    assert.ok(body.properties[key]);
  }

  const qrPath = "/instances/{instanceId}/qr";
  assert.equal(schema(qrPath, "get", 200).properties.qrCode.type, "string");
  assert.equal(schema(qrPath, "get", 202).required.includes("qrCode"), false);
  const chats = schema("/instances/{instanceId}/chats", "get", 200);
  assert.equal(chats.maxItems, 100);
  assert.equal(chats.items.properties.unreadCount.type, "integer");
  const history = schema(
    "/instances/{instanceId}/chats/{chatId}/messages",
    "get",
    200,
  );
  assert.ok(history.items.required.includes("providerMessageId"));
  assert.equal(history.items.properties.timestamp.type, "integer");

  const richSend = "/instances/{instanceId}/messages";
  for (const status of [401, 404, 409, 413, 429, 503]) {
    assert.equal(
      schema(richSend, "post", status).properties.message.type,
      "string",
    );
  }
  for (const status of [429, 503]) {
    const retry = response(richSend, "post", status).headers["Retry-After"];
    assert.equal(retry.required, true);
    assert.equal(retry.schema.type, "integer");
  }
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
      "x-request-id": "first-request",
    },
    body: '{"value":1}',
  };
  const first = await app.request("/api/v1/idempotent", init);
  const second = await app.request("/api/v1/idempotent", {
    ...init,
    headers: { ...init.headers, "x-request-id": "replayed-request" },
  });

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(first.headers.get("x-request-id"), "first-request");
  assert.equal(second.headers.get("x-request-id"), "replayed-request");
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

test("a durable idempotency save failure does not fail or repeat a successful request", async () => {
  const app = new Hono();
  let sends = 0;
  app.use("*", createIdempotencyMiddleware(() => ({
    getIdempotency: async () => undefined,
    reserveIdempotency: async () => true,
    releaseIdempotency: async () => {},
    saveIdempotency: async () => {
      throw new Error("database unavailable");
    },
  })));
  app.post("/send", (c) => {
    sends += 1;
    return c.json({ providerMessageId: "provider-message-1" });
  });

  const init = {
    method: "POST",
    headers: { "idempotency-key": "durable-save-failure" },
    body: "{}",
  };
  const first = await app.request("/send", init);
  const replay = await app.request("/send", init);

  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), {
    providerMessageId: "provider-message-1",
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), {
    providerMessageId: "provider-message-1",
  });
  assert.equal(sends, 1);
});

test("an ambiguous failure does not repeat an in-memory idempotent send", async () => {
  const app = createTestApp();
  let attempts = 0;
  app.post("/ambiguous-send", (c) => {
    attempts++;
    return c.json({ message: "upstream failure" }, 500);
  });
  const send = () => app.request("/api/v1/ambiguous-send", {
    method: "POST", headers: { "x-api-key": "test", "idempotency-key": "uncertain" },
  });
  assert.equal((await send()).status, 500);
  assert.equal((await send()).status, 409);
  assert.equal(attempts, 1);
});

test("oversized bodies are rejected before idempotency or JSON parsing", async () => {
  const app = createTestApp();
  const response = await app.request("/api/v1/send-message", {
    method: "POST",
    headers: { "x-api-key": "test", "idempotency-key": "oversized" },
    body: "a".repeat(256 * 1024 + 1),
  });
  assert.equal(response.status, 413);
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

  const publicHealth = () =>
    app.request("/api/v1/health/live", { headers: { "x-api-key": "test" } });
  assert.equal((await publicHealth()).status, 200);
  assert.equal(
    (await app.request("/api/v1/health/live", { method: "POST" })).status,
    401,
  );

  for (let request = 0; request <= 60; request += 1) {
    response = await app.request("/api/v1/rate-limited", {
      headers: { "x-api-key": "test" },
    });
    assert.equal(response.status, request < 60 ? 200 : 429);
  }

  assert.equal(response?.status, 429);
  assert.equal(response?.headers.get("Retry-After") !== null, true);
  assert.equal((await publicHealth()).status, 200);
});

test("production hides the cause of a 500 from the client and logs it", async (t) => {
  const previous = env.NODE_ENV;
  env.NODE_ENV = "production";
  t.after(() => {
    env.NODE_ENV = previous;
  });
  const log = t.mock.method(console, "error", () => {});
  const app = createTestApp();
  const failure = new Error("Target closed");
  app.get("/broken", () => {
    throw failure;
  });
  const headers = { "x-api-key": "test" };

  const response = await app.request("/api/v1/broken", { headers });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { message: "Internal Server Error" });
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), [[failure]]);

  const invalid = await app.request("/api/v1/instances/bad%20id/chats", { headers });
  assert.equal(invalid.status, 400);
  assert.equal(log.mock.callCount(), 1);
});

test("the docs page pins the Scalar script with an integrity hash", async () => {
  const response = await createTestApp().request("/api/v1/docs");
  const html = await response.text();
  assert.match(
    html,
    /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@scalar\/api-reference@\d+\.\d+\.\d+\/[^"]+" integrity="sha384-[A-Za-z0-9+/]{64}" crossorigin="anonymous">/,
  );
});
