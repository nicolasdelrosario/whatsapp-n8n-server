import { createHash } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";
import { getGatewayStore } from "@/lib/Shared/infrastructure/stores/GatewayStore";
import { WhatsappClientIsNotReadyError } from "@/lib/Whatsapp/domain/exceptions/WhatsappClientIsNotReadyError";

const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

type Entry = {
  fingerprint: string;
  expiresAt: number;
  response?: Response;
  pending?: Promise<Response>;
};

const entries = new Map<string, Entry>();

type DurableIdempotencyStore = Pick<
  NonNullable<ReturnType<typeof getGatewayStore>>,
  | "getIdempotency"
  | "reserveIdempotency"
  | "saveIdempotency"
  | "releaseIdempotency"
>;

const fingerprint = (body: string): string =>
  createHash("sha256").update(body).digest("hex");

const removeExpiredEntries = (now: number): void => {
  for (const [key, entry] of entries) {
    if (!entry.pending && entry.expiresAt <= now) entries.delete(key);
  }
};

export const createIdempotencyMiddleware =
  (
    getDurableStore: () => DurableIdempotencyStore | null = getGatewayStore,
  ): MiddlewareHandler =>
  async (c, next) => {
    if (c.req.method !== "POST") {
      await next();
      return;
    }

    const idempotencyKey = c.req.header("idempotency-key");

    if (!idempotencyKey) {
      await next();
      return;
    }

    if (
      idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH ||
      [...idempotencyKey].some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    ) {
      return c.json(
        { message: "Invalid Idempotency-Key" },
        HttpStatusCodes.BAD_REQUEST,
      );
    }

    const now = Date.now();
    removeExpiredEntries(now);

    const key = `${c.req.path}:${idempotencyKey}`;
    const requestFingerprint = fingerprint(await c.req.raw.clone().text());
    const existing = entries.get(key);

    if (existing) {
      if (existing.fingerprint !== requestFingerprint) {
        return c.json(
          { message: "Idempotency-Key was reused with a different request" },
          HttpStatusCodes.CONFLICT,
        );
      }

      if (existing.response) return existing.response.clone();
      if (existing.pending) return (await existing.pending).clone();
      return c.json(
        { message: "Request outcome is unknown" },
        HttpStatusCodes.CONFLICT,
      );
    }

    const durable = getDurableStore();
    if (durable) {
      if (!(await durable.reserveIdempotency(key, requestFingerprint))) {
        const stored = await durable.getIdempotency(key);
        if (stored && stored.fingerprint !== requestFingerprint)
          return c.json(
            { message: "Idempotency-Key was reused with a different request" },
            HttpStatusCodes.CONFLICT,
          );
        if (stored?.status)
          return new Response(stored.body, {
            status: stored.status,
            headers: stored.headers ?? undefined,
          });
        // A pending reservation could have already reached WhatsApp.
        return c.json(
          { message: "Request is in progress or its outcome is unknown" },
          HttpStatusCodes.CONFLICT,
        );
      }
      await next();
      const response = c.res;
      if (c.error instanceof WhatsappClientIsNotReadyError) {
        await durable
          .releaseIdempotency(key, requestFingerprint)
          .catch((error) =>
            console.error(
              "Failed to release unused idempotency reservation:",
              error,
            ),
          );
      } else if (response.status < 500) {
        try {
          const headers: Record<string, string> = {};
          response.headers.forEach((value, name) => {
            headers[name] = value;
          });
          await durable.saveIdempotency(
            key,
            response.status,
            headers,
            await response.clone().text(),
          );
        } catch (error) {
          console.error(
            "Failed to persist idempotency response; caching it in memory",
            error instanceof Error ? error.message : String(error),
          );
          entries.set(key, {
            fingerprint: requestFingerprint,
            expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
            response: response.clone(),
          });
        }
      }
      return response;
    }

    const entry: Entry = {
      fingerprint: requestFingerprint,
      expiresAt: now + IDEMPOTENCY_TTL_MS,
    };
    const pending = (async () => {
      await next();
      return c.res;
    })();

    entry.pending = pending;
    entries.set(key, entry);

    try {
      const response = await pending;

      if (c.error instanceof WhatsappClientIsNotReadyError) entries.delete(key);
      else if (response.status < 500) entry.response = response.clone();
      return response;
    } finally {
      entry.pending = undefined;
    }
  };

export const idempotencyMiddleware = createIdempotencyMiddleware();
