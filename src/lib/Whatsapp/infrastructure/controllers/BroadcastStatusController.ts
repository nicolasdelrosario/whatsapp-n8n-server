import type { Context, TypedResponse } from "hono";
import type { StatusCode } from "hono/utils/http-status";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import * as HttpStatusPhrases from "@/lib/Shared/common/HttpStatusPhrases";
import type {
  Controller,
  ControllerResponse,
} from "@/lib/Shared/infrastructure/controllers/Controller";
import { broadcastQueue } from "@/lib/Whatsapp/infrastructure/services/BroadcastQueue";

export class BroadcastStatusController implements Controller {
  async run(
    c: Context,
  ): Promise<Response & TypedResponse<ControllerResponse, StatusCode, "json">> {
    const job = broadcastQueue.get(c.req.param("id") ?? "");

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
