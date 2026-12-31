import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { env } from "@/lib/Shared/infrastructure/config/env";
import { createApp } from "@/lib/Shared/infrastructure/hono/createApp";
import { observabilityMiddleware } from "@/lib/Shared/infrastructure/hono/middlewares/observabilityMiddleware";
import { registerRoutes } from "@/lib/Shared/infrastructure/routes/registerRoutes";
import { createServicesContainer } from "@/lib/Shared/infrastructure/services/createServicesContainer";
import { getGatewayStore } from "@/lib/Shared/infrastructure/stores/GatewayStore";
import { stopWebhookDeliveries } from "@/lib/Whatsapp/infrastructure/services/WebhookService";
import {
  initializeClient,
  whatsappClientManager,
} from "@/lib/Whatsapp/infrastructure/WhatsappClient";

const services = createServicesContainer();
const api = createApp(services);

registerRoutes(api);

const app = new Hono();
app.get("/", observabilityMiddleware, (c) => c.redirect("/api/v1/docs"));
app.route("/", api);

console.log("WhatsApp client initialization started");
initializeClient();
services.broadcastQueue?.start();

const server = serve(
  {
    fetch: app.fetch,
    port: env.PORT,
  },
  (info) => {
    if (env.NODE_ENV === "development") {
      console.log(`Server is running on http://localhost:${info.port}`);
    }
  },
);

let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const timeout = setTimeout(() => process.exit(1), 8000);
    const queueStopped = services.broadcastQueue?.stop();
    const httpClosed = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    void Promise.all([httpClosed, queueStopped])
      .then(async () => {
        await stopWebhookDeliveries();
        await whatsappClientManager.close();
        await getGatewayStore()?.close();
        clearTimeout(timeout);
        // An in-memory broadcast can still hold the event loop open.
        process.exit(0);
      })
      .catch((error) => {
        console.error("Gateway shutdown failed:", error);
        process.exit(1);
      });
  });
}

export { app };
