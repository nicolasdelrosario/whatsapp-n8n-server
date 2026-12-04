import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { QueryResult } from "pg";
import whatsapp from "whatsapp-web.js";
import { ManagedRemoteAuth } from "../src/lib/Whatsapp/infrastructure/services/ManagedRemoteAuth";
import { PostgresSessionStore } from "../src/lib/Whatsapp/infrastructure/stores/PostgresSessionStore";

type QueryCall = {
  text: string;
  values?: unknown[];
};

class FakePool {
  readonly calls: QueryCall[] = [];
  private readonly results: QueryResult[];

  constructor(results: QueryResult[] = []) {
    this.results = results;
  }

  async query(text: string, values?: unknown[]) {
    this.calls.push({ text, values });

    return (
      this.results.shift() ?? {
        command: "",
        oid: 0,
        rowCount: 0,
        rows: [],
        fields: [],
      }
    );
  }

  async end() {
    this.calls.push({ text: "end" });
  }
}

const createQueryResult = (rows: Record<string, unknown>[] = []): QueryResult => ({
  command: "",
  oid: 0,
  rowCount: rows.length,
  rows,
  fields: [],
});

test("PostgresSessionStore initializes the sessions table before querying", async () => {
  const pool = new FakePool([createQueryResult(), createQueryResult()]);
  const store = new PostgresSessionStore("postgres://user:pass@localhost/db", {
    pool,
  });

  const exists = await store.sessionExists({ session: "RemoteAuth-test" });

  assert.equal(exists, false);
  assert.match(pool.calls[0]?.text ?? "", /CREATE TABLE IF NOT EXISTS/);
  assert.match(pool.calls[1]?.text ?? "", /SELECT session_id/);
});

test("PostgresSessionStore can retry session setup after a database failure", async () => {
  const pool = new FakePool([createQueryResult(), createQueryResult()]);
  const run = pool.query.bind(pool);
  let unavailable = true;
  pool.query = async (text, values) => {
    if (unavailable) throw new Error("database unavailable");
    return run(text, values);
  };
  const store = new PostgresSessionStore("postgres://user:pass@localhost/db", { pool });
  await assert.rejects(store.sessionExists({ session: "test" }), /unavailable/);
  unavailable = false;
  assert.equal(await store.sessionExists({ session: "test" }), false);
  assert.match(pool.calls[0]?.text ?? "", /CREATE TABLE IF NOT EXISTS/);
});

test("PostgresSessionStore normalizes path-like sessions when saving", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wwebjs-store-"));
  const sessionPath = path.join(tempDir, "RemoteAuth-whatsapp-n8n-server");
  const archive = Buffer.from("zip-content");
  await fs.writeFile(`${sessionPath}.zip`, archive);

  const pool = new FakePool([createQueryResult(), createQueryResult()]);
  const store = new PostgresSessionStore("postgres://user:pass@localhost/db", {
    pool,
  });

  await store.save({ session: sessionPath });

  assert.equal(pool.calls[1]?.values?.[0], "RemoteAuth-whatsapp-n8n-server");
  assert.deepEqual(pool.calls[1]?.values?.[1], archive);

  await fs.rm(tempDir, { recursive: true, force: true });
});

test("RemoteAuth saves and finishes restoring an archive under its data path", async (t) => {
  const dataPath = await fs.mkdtemp(path.join(os.tmpdir(), "wwebjs-backup-"));
  t.after(() => fs.rm(dataPath, { recursive: true, force: true }));
  const pool = new FakePool();
  const store = new PostgresSessionStore("postgres://user:pass@localhost/db", {
    pool,
    archiveDirectory: dataPath,
  });
  const config = {
    clientId: "test",
    dataPath,
    backupSyncIntervalMs: 60_000,
  };
  const strategy = new ManagedRemoteAuth({ ...config, store });
  new whatsapp.Client({ authStrategy: strategy });
  await strategy.beforeBrowserInitialized();
  const indexedDB = path.join(dataPath, "RemoteAuth-test", "Default", "IndexedDB");
  await fs.mkdir(indexedDB, { recursive: true });
  await fs.writeFile(path.join(indexedDB, "session"), "mock session");

  await strategy.storeRemoteSession();

  const saved = pool.calls.find((call) => call.text.includes("INSERT INTO"));
  assert.equal(saved?.values?.[0], "RemoteAuth-test");
  const archive = saved?.values?.[1];
  assert.ok(Buffer.isBuffer(archive));

  const restoringStore = new PostgresSessionStore("postgres://user:pass@localhost/db", {
    archiveDirectory: dataPath,
    pool: new FakePool([
      createQueryResult(),
      createQueryResult([{ session_id: "RemoteAuth-test" }]),
      createQueryResult([{ session_archive: archive }]),
    ]),
  });
  const restoring = new ManagedRemoteAuth({ ...config, store: restoringStore });
  new whatsapp.Client({ authStrategy: restoring });
  await restoring.beforeBrowserInitialized();
  assert.equal(await fs.readFile(path.join(indexedDB, "session"), "utf8"), "mock session");
  await assert.rejects(
    restoring.unCompressSession(path.join(dataPath, "missing.zip")),
    { code: "ENOENT" },
  );
});

test("PostgresSessionStore writes extracted archive to RemoteAuth path", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wwebjs-store-"));
  const archivePath = path.join(tempDir, "RemoteAuth-whatsapp-n8n-server.zip");
  const archive = Buffer.from("restored-zip");
  const pool = new FakePool([
    createQueryResult(),
    createQueryResult([{ session_archive: archive }]),
  ]);
  const store = new PostgresSessionStore("postgres://user:pass@localhost/db", {
    pool,
  });

  await store.extract({
    session: "RemoteAuth-whatsapp-n8n-server",
    path: archivePath,
  });

  assert.deepEqual(await fs.readFile(archivePath), archive);

  await fs.rm(tempDir, { recursive: true, force: true });
});

test("PostgresSessionStore normalizes sessions when deleting", async () => {
  const pool = new FakePool([createQueryResult(), createQueryResult()]);
  const store = new PostgresSessionStore("postgres://user:pass@localhost/db", {
    pool,
  });

  await store.delete({
    session: "/app/.wwebjs_auth/RemoteAuth-whatsapp-n8n-server",
  });

  assert.match(pool.calls[1]?.text ?? "", /DELETE FROM/);
  assert.equal(pool.calls[1]?.values?.[0], "RemoteAuth-whatsapp-n8n-server");
});

test("RemoteAuth retries a failed backup and waits for an active backup at shutdown", { timeout: 1_000 }, async (t) => {
  let sessionChecks = 0;
  let attempts = 0;
  const errorLog = t.mock.method(console, "error", () => {});
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const strategy = new ManagedRemoteAuth({
    clientId: "test",
    backupSyncIntervalMs: 60_000,
    store: {
      sessionExists: () => {
        sessionChecks++;
        return true;
      },
      save: async () => {},
      extract: async () => {},
      delete: async () => {},
    },
  });
  Object.defineProperty(strategy, "backupSyncIntervalMs", { value: 1 });
  strategy.storeRemoteSession = async () => {
    if (++attempts === 1) throw new Error("temporary database failure");
    entered.resolve();
    await release.promise;
  };
  t.after(async () => {
    release.resolve();
    await strategy.destroy();
  });
  await strategy.afterAuthReady();
  await strategy.afterAuthReady();
  await entered.promise;
  assert.equal(errorLog.mock.callCount(), 1);
  assert.equal(sessionChecks, 1);

  let closed = false;
  const closing = strategy.destroy().then(() => { closed = true; });
  await Promise.resolve();
  assert.equal(closed, false);
  release.resolve();
  await closing;
  await strategy.afterAuthReady();
  assert.equal(sessionChecks, 1);
  assert.equal(attempts, 2);
});

test("RemoteAuth can close while waiting to attempt its first backup", { timeout: 1_000 }, async (t) => {
  const errorLog = t.mock.method(console, "error", () => {});
  const strategy = new ManagedRemoteAuth({
    clientId: "test",
    backupSyncIntervalMs: 60_000,
    store: {
      sessionExists: async () => { throw new Error("temporary database failure"); },
      save: async () => {},
      extract: async () => {},
      delete: async () => {},
    },
  });
  const save = t.mock.method(strategy, "storeRemoteSession", async () => {});
  await strategy.afterAuthReady();
  await strategy.destroy();
  assert.equal(errorLog.mock.callCount(), 1);
  assert.equal(save.mock.callCount(), 0);
});

test("RemoteAuth defers backups during logout and allows them after pairing again", { timeout: 1_000 }, async () => {
  const deleting = Promise.withResolvers<void>();
  const deleted = Promise.withResolvers<void>();
  let sessionChecks = 0;
  const strategy = new ManagedRemoteAuth({
    clientId: "test",
    backupSyncIntervalMs: 60_000,
    store: {
      sessionExists: () => {
        sessionChecks++;
        return true;
      },
      save: async () => {},
      extract: async () => {},
      delete: async () => {
        deleting.resolve();
        await deleted.promise;
      },
    },
  });
  const loggingOut = strategy.logout();
  await deleting.promise;
  try {
    await strategy.afterAuthReady();
    assert.equal(sessionChecks, 1);
  } finally {
    deleted.resolve();
    await loggingOut;
    await strategy.afterAuthReady();
    await strategy.destroy();
  }
  assert.equal(sessionChecks, 2);
});
