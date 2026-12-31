import qrcode from "qrcode-terminal";
import type { Client as WhatsAppWebClient } from "whatsapp-web.js";
import pkg from "whatsapp-web.js";
import { env } from "@/lib/Shared/infrastructure/config/env";
import { InvalidMessageDataError } from "@/lib/Whatsapp/domain/exceptions/InvalidMessageDataError";
import { WhatsappClientIsNotReadyError } from "@/lib/Whatsapp/domain/exceptions/WhatsappClientIsNotReadyError";
import {
  notifyIncomingMessage,
  notifyMessageStatus,
  serializeProviderMessageId,
} from "@/lib/Whatsapp/infrastructure/services/WebhookService";
import { ManagedRemoteAuth } from "./services/ManagedRemoteAuth";
import { PostgresSessionStore } from "./stores/PostgresSessionStore";

const { Client, LocalAuth } = pkg;
export const DEFAULT_INSTANCE_ID = "default";
export const getAuthClientId = (instanceId: string): string =>
  instanceId === DEFAULT_INSTANCE_ID
    ? "whatsapp-n8n-server"
    : `whatsapp-n8n-server-${instanceId}`;
const AUTH_DATA_PATH = "./.wwebjs_auth";
const REMOTE_AUTH_BACKUP_SYNC_INTERVAL_MS = 300_000;
const QR_CODE_TTL_MS = 60_000;
const RECONNECT_BASE_DELAY_MS = 5_000;
const RECONNECT_MAX_DELAY_MS = 300_000;
const PUPPETEER_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-accelerated-2d-canvas",
  "--no-first-run",
  "--no-zygote",
  "--disable-gpu",
];

export type ConnectionStatus =
  "initializing" | "qr" | "authenticating" | "ready" | "disconnected";
export const INSTANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const validateInstanceId = (instanceId: string): string => {
  if (!INSTANCE_ID_PATTERN.test(instanceId)) {
    throw new InvalidMessageDataError(
      "instanceId must contain 1-64 letters, numbers, underscores or hyphens",
    );
  }
  return instanceId;
};

type InstanceState = {
  client?: WhatsAppWebClient;
  initialization?: Promise<void>;
  closing?: Promise<void>;
  deleting?: Promise<boolean>;
  keepConnected: boolean;
  reconnectAttempts: number;
  reconnectTimer?: NodeJS.Timeout;
  qrCode: string | null;
  qrCodeExpiresAt: number | null;
  status: ConnectionStatus;
};

// The provider also injects from a navigation handler that nobody awaits, where
// a rejection would end the process and take every other instance with it.
class ManagedClient extends Client {
  async inject(): Promise<void> {
    try {
      // @ts-expect-error The provider omits this method from its types.
      await super.inject();
    } catch (error) {
      this.emit("auth_failure", error);
    }
  }
}

export class WhatsAppClientManager {
  private readonly instances = new Map<string, InstanceState>();
  private postgresSessionStore: PostgresSessionStore | null = null;
  private closing?: Promise<void>;

  constructor(
    private readonly createClient = (instanceId: string): WhatsAppWebClient =>
      new ManagedClient({
        authStrategy: this.buildAuthStrategy(instanceId),
        puppeteer: { args: PUPPETEER_ARGS },
      }),
  ) {
    this.instances.set(DEFAULT_INSTANCE_ID, this.newState());
  }

  private newState(): InstanceState {
    return {
      keepConnected: false,
      reconnectAttempts: 0,
      qrCode: null,
      qrCodeExpiresAt: null,
      status: "disconnected",
    };
  }

  private state(instanceId: string): InstanceState {
    validateInstanceId(instanceId);
    let state = this.instances.get(instanceId);
    if (!state) {
      state = this.newState();
      this.instances.set(instanceId, state);
    }
    return state;
  }

  listInstances(): string[] {
    return [...this.instances.keys()];
  }

  hasInstance(instanceId: string): boolean {
    validateInstanceId(instanceId);
    return this.instances.has(instanceId);
  }

  createInstance(instanceId: string): void {
    this.state(instanceId);
  }

  getStatus(instanceId = DEFAULT_INSTANCE_ID): ConnectionStatus {
    return (
      this.instances.get(validateInstanceId(instanceId))?.status ??
      "disconnected"
    );
  }

  getQrCode(instanceId = DEFAULT_INSTANCE_ID): string | null {
    const state = this.instances.get(validateInstanceId(instanceId));
    if (!state) return null;
    if (state.qrCodeExpiresAt && state.qrCodeExpiresAt <= Date.now()) {
      state.qrCode = null;
      state.qrCodeExpiresAt = null;
    }
    return state.qrCode;
  }

  listReadyInstances(): string[] {
    return this.listInstances().filter((id) => this.getStatus(id) === "ready");
  }

  requireReady(instanceId = DEFAULT_INSTANCE_ID): WhatsAppWebClient {
    const state = this.instances.get(validateInstanceId(instanceId));
    if (state?.status !== "ready" || !state.client)
      throw new WhatsappClientIsNotReadyError("WhatsApp client is not ready");
    return state.client;
  }

  private buildAuthStrategy(instanceId: string) {
    const sessionId = getAuthClientId(instanceId);
    if (!env.POSTGRES_URL)
      return new LocalAuth({ clientId: sessionId, dataPath: AUTH_DATA_PATH });
    this.postgresSessionStore ??= new PostgresSessionStore(env.POSTGRES_URL, {
      archiveDirectory: AUTH_DATA_PATH,
    });
    return new ManagedRemoteAuth({
      clientId: sessionId,
      dataPath: AUTH_DATA_PATH,
      store: this.postgresSessionStore,
      backupSyncIntervalMs: REMOTE_AUTH_BACKUP_SYNC_INTERVAL_MS,
    });
  }

  async connect(instanceId = DEFAULT_INSTANCE_ID): Promise<void> {
    if (this.closing) return;
    const state = this.state(instanceId);
    if (state.deleting) return;
    if (state.closing) await state.closing;
    if (
      this.closing ||
      state.deleting ||
      this.instances.get(instanceId) !== state ||
      state.client
    )
      return;

    clearTimeout(state.reconnectTimer);
    const client = this.createClient(instanceId);
    state.client = client;
    state.keepConnected = true;
    state.status = "initializing";
    const active = () => state.client === client && !state.closing;
    const reset = (status: ConnectionStatus) => {
      state.status = status;
      state.qrCode = null;
      state.qrCodeExpiresAt = null;
    };
    const fail = (error: unknown) => {
      if (!active()) return;
      console.error(`WhatsApp instance ${instanceId} failed:`, error);
      void this.closeClient(instanceId, state).then(() =>
        this.scheduleReconnect(instanceId, state),
      );
    };
    client.on("qr", (qr) => {
      if (!active()) return;
      qrcode.generate(qr, { small: true });
      state.qrCode = qr;
      state.qrCodeExpiresAt = Date.now() + QR_CODE_TTL_MS;
      state.status = "qr";
    });
    client.on("authenticated", () => {
      if (active()) reset("authenticating");
    });
    client.on("ready", () => {
      if (!active()) return;
      reset("ready");
      state.reconnectAttempts = 0;
      void client
        .setBackgroundSync(true)
        .catch((error) => console.warn("Failed to sync chat history:", error));
    });
    client.on("message", (message) => {
      if (!active()) return;
      void notifyIncomingMessage(message, instanceId).catch((error) =>
        console.error("Failed to deliver incoming message webhook:", error),
      );
    });
    client.on("message_ack", (message, ack) => {
      if (!active() || !message.fromMe) return;
      const providerMessageId = serializeProviderMessageId(message.id);
      if (!providerMessageId) return;
      void notifyMessageStatus(providerMessageId, ack, instanceId).catch(
        (error) =>
          console.error("Failed to deliver message status webhook:", error),
      );
    });
    client.on("disconnected", (reason) => {
      if (!active()) return;
      if (reason === "LOGOUT") {
        // The provider reinjects after logout and can issue a new QR.
        reset("initializing");
      } else {
        fail(reason);
      }
    });
    client.on("auth_failure", fail);
    state.initialization = Promise.resolve().then(async () => {
      if (!active()) return;
      await client.initialize();
      // The provider does not report crashes once it has initialized.
      client.pupBrowser?.once("disconnected", () =>
        fail(new Error("Chromium closed unexpectedly")),
      );
      client.pupPage?.once("error", fail);
    });
    void state.initialization.catch(fail);
  }

  private scheduleReconnect(instanceId: string, state: InstanceState): void {
    if (this.closing || !state.keepConnected || state.client) return;
    const delayMs = Math.min(
      RECONNECT_BASE_DELAY_MS * 2 ** state.reconnectAttempts,
      RECONNECT_MAX_DELAY_MS,
    );
    state.reconnectAttempts += 1;
    console.warn(
      `Reconnecting WhatsApp instance ${instanceId} in ${delayMs / 1000}s`,
    );
    state.reconnectTimer = setTimeout(() => {
      void this.connect(instanceId).catch((error) =>
        console.error(
          `Failed to reconnect WhatsApp instance ${instanceId}:`,
          error,
        ),
      );
    }, delayMs).unref();
  }

  async disconnect(instanceId = DEFAULT_INSTANCE_ID): Promise<void> {
    const state = this.instances.get(validateInstanceId(instanceId));
    if (!state) return;
    state.keepConnected = false;
    state.reconnectAttempts = 0;
    clearTimeout(state.reconnectTimer);
    await this.closeClient(instanceId, state);
  }

  private async closeClient(
    instanceId: string,
    state: InstanceState,
  ): Promise<void> {
    const client = state.client;
    if (!client) return;
    if (state.closing) return state.closing;

    state.status = "disconnected";
    state.qrCode = null;
    state.qrCodeExpiresAt = null;
    state.closing = Promise.resolve()
      .then(async () => {
        // If launch is still pending, wait before destroying the new browser.
        if (!client.pupBrowser)
          await state.initialization?.catch(() => undefined);
        await client.destroy();
      })
      .catch((error) => {
        console.error(
          `Failed to close WhatsApp instance ${instanceId}:`,
          error,
        );
      })
      .finally(() => {
        state.client = undefined;
        state.initialization = undefined;
        state.closing = undefined;
      });
    return state.closing;
  }

  async deleteInstance(instanceId: string): Promise<boolean> {
    const state = this.instances.get(validateInstanceId(instanceId));
    if (!state) return false;
    state.deleting ??= this.disconnect(instanceId)
      .then(() => {
        if (instanceId !== DEFAULT_INSTANCE_ID)
          this.instances.delete(instanceId);
        return true;
      })
      .finally(() => {
        state.deleting = undefined;
      });
    return state.deleting;
  }

  close(): Promise<void> {
    this.closing ??= Promise.all(
      [...this.instances.keys()].map((id) => this.disconnect(id)),
    ).then(async () => {
      await this.postgresSessionStore?.close();
    });
    return this.closing;
  }
}

export const whatsappClientManager = new WhatsAppClientManager();
export const getWhatsAppClient = (instanceId = DEFAULT_INSTANCE_ID) =>
  whatsappClientManager.requireReady(instanceId);
export const getQrCode = (instanceId = DEFAULT_INSTANCE_ID) =>
  whatsappClientManager.getQrCode(instanceId);
export const getConnectionStatus = (instanceId = DEFAULT_INSTANCE_ID) =>
  whatsappClientManager.getStatus(instanceId);
export const initializeClient = (): void => {
  void whatsappClientManager.connect().catch(console.error);
};
