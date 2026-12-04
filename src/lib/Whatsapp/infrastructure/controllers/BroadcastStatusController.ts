import type { Context, TypedResponse } from "hono";
import type { StatusCode } from "hono/utils/http-status";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import * as HttpStatusPhrases from "@/lib/Shared/common/HttpStatusPhrases";
import type {
  Controller,
  ControllerResponse,
} from "@/lib/Shared/infrastructure/controllers/Controller";
import { getGatewayStore } from "@/lib/Shared/infrastructure/stores/GatewayStore";
import { broadcastQueue } from "@/lib/Whatsapp/infrastructure/services/BroadcastQueue";

export class BroadcastStatusController implements Controller {
  async run(
    c: Context,
  ): Promise<Response & TypedResponse<ControllerResponse, StatusCode, "json">> {
    const store = getGatewayStore();
    const id = c.req.param("id") ?? "";
    const job = store ? await store.getJob(id) : broadcastQueue.get(id);

    if (!job) {
      return c.json(
        {
          status: HttpStatusPhrases.NOT_FOUND,
          message: "Broadcast job not found",
        },
        HttpStatusCodes.NOT_FOUND,
      );
    }

    return c.json(job, HttpStatusCodes.OK);
  }
}
