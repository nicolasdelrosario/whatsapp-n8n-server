import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { env } from "@/lib/Shared/infrastructure/config/env";
import { createApp } from "@/lib/Shared/infrastructure/hono/createApp";
import { registerRoutes } from "@/lib/Shared/infrastructure/routes/registerRoutes";
import { initializeClient } from "@/lib/Whatsapp/infrastructure/WhatsappClient";

const api = createApp();

registerRoutes(api);

const app = new Hono();
app.get("/", (c) => c.redirect("/api/v1/docs"));
app.route("/", api);

console.log("WhatsApp client initialization started");
initializeClient();

serve(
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

export { app };
