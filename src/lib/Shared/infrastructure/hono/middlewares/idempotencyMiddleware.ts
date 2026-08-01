import { createHash } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import * as HttpStatusCodes from "@/lib/Shared/common/HttpStatusCodes";

const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

type Entry = {
  fingerprint: string;
  expiresAt: number;
  response?: Response;
  pending?: Promise<Response>;
};

const entries = new Map<string, Entry>();

const fingerprint = (body: string): string =>
  createHash("sha256").update(body).digest("hex");

const removeExpiredEntries = (now: number): void => {
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) entries.delete(key);
  }
};

export const idempotencyMiddleware: MiddlewareHandler = async (c, next) => {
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

    if (response.status >= 500) {
      entries.delete(key);
      return response;
    }

    entry.response = response.clone();
    entry.pending = undefined;
    return response;
  } catch (error) {
    entries.delete(key);
    throw error;
  }
};
