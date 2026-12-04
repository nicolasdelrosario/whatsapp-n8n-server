import { randomUUID } from "node:crypto";
import type { BroadcastResult } from "@/lib/Whatsapp/domain/repository/WhatsappRepository";

const JOB_TTL_MS = 24 * 60 * 60 * 1000;

export type BroadcastJob = {
  id: string;
  status: "queued" | "processing" | "completed" | "partial" | "failed";
  createdAt: string;
  completedAt?: string;
  result?: BroadcastResult;
  error?: string;
};

type QueuedJob = {
  job: BroadcastJob;
  task: () => Promise<BroadcastResult>;
};

export class BroadcastQueue {
  private readonly jobs = new Map<string, BroadcastJob>();
  private readonly queued: QueuedJob[] = [];
  private processing = false;

  enqueue(task: () => Promise<BroadcastResult>): BroadcastJob {
    this.removeExpiredJobs();

    const job: BroadcastJob = {
      id: randomUUID(),
      status: "queued",
      createdAt: new Date().toISOString(),
    };
    this.jobs.set(job.id, job);
    this.queued.push({ job, task });
    void this.process();

    return job;
  }

  get(id: string): BroadcastJob | undefined {
    this.removeExpiredJobs();
    return this.jobs.get(id);
  }

  private async process(): Promise<void> {
    if (this.processing) return;

    this.processing = true;

    while (this.queued.length > 0) {
      const queuedJob = this.queued.shift();
      if (!queuedJob) continue;

      const { job, task } = queuedJob;
      job.status = "processing";

      try {
        const result = await task();
        job.result = result;
        job.status =
          result.sent === 0
            ? "failed"
            : result.failed.length > 0
              ? "partial"
              : "completed";
      } catch (error) {
        job.status = "failed";
        job.error = "Broadcast could not be processed";
        console.error(
          `Broadcast job ${job.id} failed:`,
          error instanceof Error ? error.message : String(error),
        );
      }

      job.completedAt = new Date().toISOString();
    }

    this.processing = false;
  }

  private removeExpiredJobs(): void {
    const expiresAt = Date.now() - JOB_TTL_MS;

    for (const [id, job] of this.jobs) {
      if (job.completedAt && Date.parse(job.completedAt) <= expiresAt)
        this.jobs.delete(id);
    }
  }
}

export const broadcastQueue = new BroadcastQueue();
