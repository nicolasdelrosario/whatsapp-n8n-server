import type { Context, Hono } from "hono";
import { renderMetrics } from "@/lib/Shared/infrastructure/metrics/metrics";
import {
  openApiDocument,
  renderScalarHtml,
} from "@/lib/Shared/infrastructure/openapi/openapi";
import { getConnectionStatus } from "@/lib/Whatsapp/infrastructure/WhatsappClient";

const liveResponse = (c: Context) =>
  c.json(
    {
      status: "ok",
      service: "whatsapp-n8n-server",
      timestamp: new Date().toISOString(),
    },
    200,
  );

export const register = (app: Hono): void => {
  app.get("/", (c) => c.redirect("/api/v1/docs"));

  app.get("/health", liveResponse);
  app.get("/health/live", liveResponse);

  app.get("/health/ready", (c) => {
    const whatsappStatus = getConnectionStatus();
    const ready = whatsappStatus === "ready";

    return c.json(
      {
        status: ready ? "ready" : "not_ready",
        service: "whatsapp-n8n-server",
        whatsapp: whatsappStatus,
        timestamp: new Date().toISOString(),
      },
      ready ? 200 : 503,
    );
  });

  app.get("/metrics", (c) =>
    c.text(renderMetrics(), 200, {
      "content-type": "text/plain; version=0.0.4; charset=utf-8",
    }),
  );

  app.get("/openapi.json", (c) => c.json(openApiDocument));

  app.get("/docs", (c) => {
    return c.html(renderScalarHtml());
  });
};
