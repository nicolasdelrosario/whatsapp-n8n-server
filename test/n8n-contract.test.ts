import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createApp } from "../src/lib/Shared/infrastructure/hono/createApp";
import { registerRoutes } from "../src/lib/Shared/infrastructure/routes/registerRoutes";
import { createServicesContainer } from "../src/lib/Shared/infrastructure/services/createServicesContainer";
import { SendMessageUseCase } from "../src/lib/Whatsapp/application/use-cases/SendMessageUseCase";

test("the n8n template request exercises the documented idempotent send contract", async () => {
  const template = JSON.parse(await readFile(new URL("../examples/n8n/send-whatsapp.json", import.meta.url), "utf8"));
  const http = template.nodes.find((node: { type: string }) => node.type === "n8n-nodes-base.httpRequest");
  const { method, url, authentication, genericAuthType, headerParameters, jsonBody, options } = http.parameters;
  assert.equal(template.active, false);
  assert.equal(authentication, "genericCredentialType");
  assert.equal(genericAuthType, "httpHeaderAuth");
  assert.equal(options.redirect?.redirect?.followRedirects, false);

  let deliveries = 0;
  const services = createServicesContainer();
  services.whatsapp.sendMessage = new SendMessageUseCase({
    async sendMessage(message) {
      assert.deepEqual(message.toPrimitives(), { chatId: "51123456789", message: "Hello from n8n" });
      deliveries++;
    },
    async replyMessage() { throw new Error("unexpected reply"); },
    async broadcastMessage() { throw new Error("unexpected broadcast"); },
  });
  const app = createApp(services);
  registerRoutes(app);
  const headers = new Headers({ "x-api-key": "test", "content-type": "application/json" });
  for (const pair of headerParameters.parameters) headers.set(pair.name, pair.value);
  const body = jsonBody.replace("REPLACE_WITH_TEST_PHONE", "51123456789");
  const send = () => app.request(new URL(url).pathname, { method, headers, body });
  const first = await send();
  const replay = await send();

  assert.equal(first.status, 200);
  assert.equal(replay.status, 200);
  assert.deepEqual(await first.json(), await replay.json());
  assert.equal(deliveries, 1);
});
