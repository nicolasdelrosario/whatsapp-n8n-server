import { Pool, type QueryResult } from "pg";
import { env } from "@/lib/Shared/infrastructure/config/env";

type Queryable = {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ) => Promise<QueryResult<T>>;
};
type PoolLike = Queryable & { end?: () => Promise<void> };

const schema = `
CREATE TABLE IF NOT EXISTS gateway_instances (id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), state TEXT NOT NULL DEFAULT 'disconnected', metadata JSONB NOT NULL DEFAULT '{}'::jsonb);
CREATE TABLE IF NOT EXISTS gateway_idempotency (route_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, status INTEGER, headers JSONB, body TEXT, expires_at TIMESTAMPTZ NOT NULL);
CREATE TABLE IF NOT EXISTS gateway_outbound_jobs (id UUID PRIMARY KEY, instance_id TEXT NOT NULL, payload JSONB NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued','processing','completed','partial','failed')), result JSONB, error TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), completed_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS gateway_outbound_jobs_ready ON gateway_outbound_jobs(status, created_at);
CREATE TABLE IF NOT EXISTS gateway_webhook_attempts (id BIGSERIAL PRIMARY KEY, event_id TEXT NOT NULL, url TEXT NOT NULL, payload JSONB NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'queued', last_error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), delivered_at TIMESTAMPTZ);`;

const IDEMPOTENCY_PURGE_INTERVAL_MS = 60 * 60 * 1000;

export type DurableInstance = {
  id: string;
  createdAt: string;
  updatedAt: string;
  state: string;
  metadata: Record<string, unknown>;
};
type DurableJob = {
  id: string;
  status: "queued" | "processing" | "completed" | "partial" | "failed";
  result: object | null;
  error: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

export class GatewayStore {
  private initialization?: Promise<void>;
  private nextIdempotencyPurge = 0;

  constructor(readonly pool: PoolLike) {}

  get ready(): Promise<void> {
    this.initialization ??= this.pool.query(schema).then(
      () => undefined,
      (error) => {
        this.initialization = undefined;
        throw error;
      },
    );
    return this.initialization;
  }
  async close() {
    await this.pool.end?.();
  }
  async listInstances() {
    await this.ready;
    const r = await this.pool.query<DurableInstance>(
      'SELECT id, created_at AS "createdAt", updated_at AS "updatedAt", state, metadata FROM gateway_instances ORDER BY id',
    );
    return r.rows;
  }
  async saveInstance(id: string, metadata: Record<string, unknown> = {}) {
    await this.ready;
    await this.pool.query(
      "INSERT INTO gateway_instances (id, metadata) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET updated_at=NOW()",
      [id, metadata],
    );
  }
  async deleteInstance(id: string) {
    await this.ready;
    const r = await this.pool.query(
      "DELETE FROM gateway_instances WHERE id=$1",
      [id],
    );
    return (r.rowCount ?? 0) > 0;
  }
  async getIdempotency(key: string) {
    await this.ready;
    const r = await this.pool.query<{
      fingerprint: string;
      status: number | null;
      headers: Record<string, string> | null;
      body: string | null;
    }>(
      "SELECT fingerprint, status, headers, body FROM gateway_idempotency WHERE route_key=$1 AND expires_at > NOW()",
      [key],
    );
    return r.rows[0];
  }
  // Expired rows hold old response bodies and are otherwise only replaced when a key is reused.
  private async purgeExpiredIdempotency() {
    const now = Date.now();
    if (now < this.nextIdempotencyPurge) return;
    this.nextIdempotencyPurge = now + IDEMPOTENCY_PURGE_INTERVAL_MS;
    await this.pool
      .query("DELETE FROM gateway_idempotency WHERE expires_at <= NOW()")
      .catch((error) =>
        console.error("Failed to purge expired idempotency keys:", error),
      );
  }
  async reserveIdempotency(key: string, fingerprint: string) {
    await this.ready;
    await this.purgeExpiredIdempotency();
    const r = await this.pool.query(
      "INSERT INTO gateway_idempotency (route_key, fingerprint, expires_at) VALUES ($1,$2,NOW()+INTERVAL '24 hours') ON CONFLICT (route_key) DO UPDATE SET fingerprint=EXCLUDED.fingerprint, status=NULL, headers=NULL, body=NULL, expires_at=EXCLUDED.expires_at WHERE gateway_idempotency.expires_at <= NOW()",
      [key, fingerprint],
    );
    return (r.rowCount ?? 0) > 0;
  }
  async releaseIdempotency(key: string, fingerprint: string) {
    await this.ready;
    await this.pool.query(
      "DELETE FROM gateway_idempotency WHERE route_key=$1 AND fingerprint=$2 AND status IS NULL",
      [key, fingerprint],
    );
  }

  async saveIdempotency(
    key: string,
    status: number,
    headers: Record<string, string>,
    body: string,
  ) {
    await this.ready;
    await this.pool.query(
      "UPDATE gateway_idempotency SET status=$2, headers=$3, body=$4 WHERE route_key=$1",
      [key, status, headers, body],
    );
  }
  async enqueueJob(
    id: string,
    instanceId: string,
    payload: Record<string, unknown>,
  ) {
    await this.ready;
    await this.pool.query(
      "INSERT INTO gateway_outbound_jobs (id,instance_id,payload,status) VALUES ($1,$2,$3,'queued')",
      [id, instanceId, payload],
    );
  }
  async getJob(id: string) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))
      return undefined;
    await this.ready;
    const {
      rows: [job],
    } = await this.pool.query<DurableJob>(
      'SELECT id, status, result, error, created_at AS "createdAt", completed_at AS "completedAt" FROM gateway_outbound_jobs WHERE id=$1',
      [id],
    );
    if (!job) return undefined;
    return {
      ...job,
      result: job.result ?? undefined,
      error: job.error ?? undefined,
      completedAt: job.completedAt ?? undefined,
    };
  }
  async claimJob(readyInstances: string[]) {
    await this.ready;
    const r = await this.pool.query<{
      id: string;
      instanceId: string;
      payload: Record<string, unknown>;
    }>(
      "UPDATE gateway_outbound_jobs SET status='processing', attempts=attempts+1, updated_at=NOW() WHERE id=(SELECT id FROM gateway_outbound_jobs WHERE status='queued' AND instance_id=ANY($1::text[]) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id, instance_id AS \"instanceId\", payload",
      [readyInstances],
    );
    return r.rows[0];
  }
  async finishJob(
    id: string,
    status: DurableJob["status"],
    result?: unknown,
    error?: string,
  ) {
    await this.ready;
    await this.pool.query(
      "UPDATE gateway_outbound_jobs SET status=$2,result=$3,error=$4,updated_at=NOW(),completed_at=CASE WHEN $2 IN ('completed','partial','failed') THEN NOW() ELSE NULL END WHERE id=$1 AND status='processing'",
      [id, status, result ?? null, error ?? null],
    );
  }
  async failInterruptedJobs() {
    await this.ready;
    await this.pool.query(
      "UPDATE gateway_outbound_jobs SET status='failed', error='Interrupted; some recipients may have already received the message', updated_at=NOW(), completed_at=NOW() WHERE status='processing'",
    );
  }
  async recordWebhookAttempt(
    eventId: string,
    url: string,
    payload: unknown,
    status: "delivered" | "failed",
    attempts: number,
    error?: string,
  ) {
    await this.ready;
    await this.pool.query(
      "INSERT INTO gateway_webhook_attempts (event_id,url,payload,attempts,status,last_error,delivered_at) VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $5='delivered' THEN NOW() ELSE NULL END)",
      [eventId, url, payload, attempts, status, error ?? null],
    );
  }
}

let store: GatewayStore | null = null;
export const getGatewayStore = (): GatewayStore | null => {
  if (!env.POSTGRES_URL) return null;
  if (!store) {
    const pool = new Pool({
      connectionString: env.POSTGRES_URL,
      connectionTimeoutMillis: 5000,
      max: 5,
    });
    pool.on("error", (error) =>
      console.error("Gateway PostgreSQL pool:", error),
    );
    store = new GatewayStore(pool);
  }
  return store;
};
