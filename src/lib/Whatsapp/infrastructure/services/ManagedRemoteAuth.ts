import { open, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { Store } from "whatsapp-web.js";
import whatsapp from "whatsapp-web.js";

const INITIAL_BACKUP_DELAY_MS = 60_000;
const unzipper = createRequire(import.meta.url)("unzipper") as {
  Extract: (options: { path: string; concurrency: number }) => Writable & {
    promise: () => Promise<void>;
  };
};

export class ManagedRemoteAuth extends whatsapp.RemoteAuth {
  // The provider exposes these at runtime, but omits them from its types.
  declare readonly backupSyncIntervalMs: number;
  private declare readonly sessionName: string;
  private declare readonly store: Store;
  private declare readonly userDataDir: string;
  declare storeRemoteSession: (options?: { emit: boolean }) => Promise<void>;

  private backup?: { controller: AbortController; run: Promise<void> };
  private stopped = false;
  private loggingOut = false;

  override afterAuthReady = async (): Promise<void> => {
    if (this.stopped || this.loggingOut || this.backup) return;
    const controller = new AbortController();
    this.backup = { controller, run: this.runBackups(controller.signal) };
  };

  async unCompressSession(archivePath: string): Promise<void> {
    const extract = unzipper.Extract({
      path: this.userDataDir,
      concurrency: 10,
    });
    const source = (await open(archivePath)).createReadStream();
    // The writable finish event can fire while the extracted files are still being written.
    await Promise.all([extract.promise(), pipeline(source, extract)]);
    await unlink(archivePath);
  }

  private async runBackups(signal: AbortSignal): Promise<void> {
    let firstBackup = true;
    try {
      firstBackup = !(await this.store.sessionExists({
        session: this.sessionName,
      }));
    } catch (error) {
      console.error("Failed to check for a WhatsApp session backup:", error);
    }

    while (!signal.aborted) {
      try {
        await delay(
          firstBackup ? INITIAL_BACKUP_DELAY_MS : this.backupSyncIntervalMs,
          undefined,
          { signal },
        );
      } catch {
        return;
      }
      if (signal.aborted) return;
      try {
        await this.storeRemoteSession(firstBackup ? { emit: true } : undefined);
        firstBackup = false;
      } catch (error) {
        console.error("Failed to save a WhatsApp session backup:", error);
      }
    }
  }

  private async stopBackups(): Promise<void> {
    const backup = this.backup;
    if (!backup) return;
    backup.controller.abort();
    await backup.run;
    if (this.backup === backup) this.backup = undefined;
  }

  override disconnect = async (): Promise<void> => {
    this.stopped = true;
    await this.stopBackups();
    await whatsapp.RemoteAuth.prototype.disconnect.call(this);
  };

  override logout = async (): Promise<void> => {
    this.loggingOut = true;
    try {
      await this.stopBackups();
      await whatsapp.RemoteAuth.prototype.disconnect.call(this);
    } finally {
      this.loggingOut = false;
    }
  };

  override destroy = async (): Promise<void> => {
    this.stopped = true;
    await this.stopBackups();
    await whatsapp.RemoteAuth.prototype.destroy.call(this);
  };
}
