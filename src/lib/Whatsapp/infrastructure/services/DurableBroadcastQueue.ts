import { randomUUID } from "node:crypto";
import { env } from "@/lib/Shared/infrastructure/config/env";
import type { GatewayStore } from "@/lib/Shared/infrastructure/stores/GatewayStore";
import type { BroadcastMessageUseCase } from "@/lib/Whatsapp/application/use-cases/BroadcastMessageUseCase";
import { WhatsappClientIsNotReadyError } from "@/lib/Whatsapp/domain/exceptions/WhatsappClientIsNotReadyError";
import { whatsappClientManager } from "@/lib/Whatsapp/infrastructure/WhatsappClient";

export class DurableBroadcastQueue {
  private processing?: Promise<void>;
  private recovered = false;
  private timer?: NodeJS.Timeout;
  private shutdown = new AbortController();
  private pendingResult?: Parameters<GatewayStore["finishJob"]>;

  constructor(
    private readonly useCase: Pick<BroadcastMessageUseCase, "run">,
    private readonly store: Pick<
      GatewayStore,
      "enqueueJob" | "claimJob" | "failInterruptedJobs" | "finishJob"
    >,
    private readonly readyInstances = () =>
      whatsappClientManager.listReadyInstances(),
  ) {}

  start() {
    if (this.timer) return;
    this.shutdown = new AbortController();
    this.timer = setInterval(() => this.process(), 1000).unref();
    this.process();
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.shutdown.abort();
    await this.processing;
  }

  async enqueue(instanceId: string, chatIds: string[], message: string) {
    const id = randomUUID();
    await this.store.enqueueJob(id, instanceId, {
      chatIds,
      message,
      delay: env.BROADCAST_DELAY_MS,
    });
    if (this.timer) this.process();
    return { id, status: "queued" as const };
  }

  private process() {
    this.processing ??= this.drain().finally(() => {
      this.processing = undefined;
    });
  }

  private async drain() {
    try {
      if (!this.recovered) {
        await this.store.failInterruptedJobs();
        this.recovered = true;
      }
      while (this.timer || this.pendingResult) {
        if (this.pendingResult) {
          // Retry only the database write, never the WhatsApp sends.
          const [, status] = this.pendingResult;
          await this.store.finishJob(...this.pendingResult);
          this.pendingResult = undefined;
          if (status === "queued") break;
        }

        if (!this.timer) break;
        const ready = this.readyInstances();
        if (!ready.length) break;
        const job = await this.store.claimJob(ready);
        if (!job) break;
        if (!this.timer) {
          this.pendingResult = [job.id, "queued"];
          continue;
        }

        try {
          const result = await this.useCase.run(
            job.payload.chatIds as string[],
            job.payload.message as string,
            Number(job.payload.delay),
            job.instanceId,
            this.shutdown.signal,
          );
          this.pendingResult = [
            job.id,
            result.sent === 0
              ? "failed"
              : result.failed.length
                ? "partial"
                : "completed",
            result,
          ];
        } catch (error) {
          if (error instanceof WhatsappClientIsNotReadyError)
            this.pendingResult = [job.id, "queued"];
          else {
            console.error(`Broadcast job ${job.id} failed:`, error);
            this.pendingResult = [
              job.id,
              "failed",
              undefined,
              "Broadcast could not be processed",
            ];
          }
        }
      }
    } catch (error) {
      console.error("Durable broadcast worker:", error);
    }
  }
}
