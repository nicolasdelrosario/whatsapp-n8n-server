import type { MiddlewareHandler } from "hono";
import type { ServicesContainer } from "@/lib/Shared/infrastructure/services/createServicesContainer";

export const servicesMiddleware =
  (services: ServicesContainer): MiddlewareHandler =>
  async (c, next) => {
    c.set("services", services);
    await next();
  };
