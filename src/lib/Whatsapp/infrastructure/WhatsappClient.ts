import qrcode from "qrcode-terminal";
import type { Client as WhatsAppWebClient } from "whatsapp-web.js";
import pkg from "whatsapp-web.js";
import { env } from "@/lib/Shared/infrastructure/config/env";
import { WhatsappClientIsNotReadyError } from "@/lib/Whatsapp/domain/exceptions/WhatsappClientIsNotReadyError";
import { notifyIncomingMessage } from "@/lib/Whatsapp/infrastructure/services/WebhookService";
import { PostgresSessionStore } from "./stores/PostgresSessionStore";

const { Client, LocalAuth, RemoteAuth } = pkg;

const CLIENT_ID = "whatsapp-n8n-server";
const AUTH_DATA_PATH = "./.wwebjs_auth";
const REMOTE_AUTH_BACKUP_SYNC_INTERVAL_MS = 300_000;
const QR_CODE_TTL_MS = 60_000;
const PUPPETEER_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-accelerated-2d-canvas",
  "--no-first-run",
  "--no-zygote",
  "--disable-gpu",
];

let client: WhatsAppWebClient | undefined;
let isReady = false;
let initializationPromise: Promise<void> | null = null;
let currentQrCode: string | null = null;
let qrCodeExpiresAt: number | null = null;
let postgresSessionStore: PostgresSessionStore | null = null;
let shutdownHandlersRegistered = false;
let destroyingClient: WhatsAppWebClient | null = null;
let connectionStatus:
  | "initializing"
  | "qr"
  | "authenticating"
  | "ready"
  | "disconnected" = "disconnected";

const registerPostgresStoreShutdown = (store: PostgresSessionStore): void => {
  if (shutdownHandlersRegistered) return;

  const closeStore = async () => {
    await store.close().catch((error) => {
      console.error("Failed to close PostgreSQL session store:", error);
    });
  };

  process.once("beforeExit", () => {
    void closeStore();
  });
  process.once("SIGINT", async () => {
    await closeStore();
    process.exit(0);
  });
  process.once("SIGTERM", async () => {
    await closeStore();
    process.exit(0);
  });

  shutdownHandlersRegistered = true;
};

const buildAuthStrategy = () => {
  if (!env.POSTGRES_URL) {
    return new LocalAuth({
      clientId: CLIENT_ID,
      dataPath: AUTH_DATA_PATH,
    });
  }

  postgresSessionStore ??= new PostgresSessionStore(env.POSTGRES_URL);
  registerPostgresStoreShutdown(postgresSessionStore);

  return new RemoteAuth({
    clientId: CLIENT_ID,
    dataPath: AUTH_DATA_PATH,
    store: postgresSessionStore,
    backupSyncIntervalMs: REMOTE_AUTH_BACKUP_SYNC_INTERVAL_MS,
  });
};

const destroyClient = async (
  currentClient: WhatsAppWebClient,
): Promise<void> => {
  if (destroyingClient === currentClient) return;

  destroyingClient = currentClient;

  try {
    await currentClient.destroy();
  } catch (error) {
    console.error(
      "Failed to destroy WhatsApp client:",
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    if (client === currentClient) client = undefined;
    if (destroyingClient === currentClient) destroyingClient = null;
  }
};

export const getWhatsAppClient = async (): Promise<
  InstanceType<typeof Client>
> => {
  if (!initializationPromise) {
    initializationPromise = new Promise<void>((resolve, reject) => {
      connectionStatus = "initializing";

      const currentClient = new Client({
        authStrategy: buildAuthStrategy(),
        puppeteer: {
          args: PUPPETEER_ARGS,
        },
      });
      client = currentClient;

      const failInitialization = (error: unknown) => {
        isReady = false;
        currentQrCode = null;
        qrCodeExpiresAt = null;
        connectionStatus = "disconnected";
        void destroyClient(currentClient).finally(() => {
          initializationPromise = null;
          reject(error instanceof Error ? error : new Error(String(error)));
        });
      };

      currentClient.on("qr", (qr) => {
        console.log("Scan the QR code to log in:");
        qrcode.generate(qr, { small: true });

        currentQrCode = qr;
        qrCodeExpiresAt = Date.now() + QR_CODE_TTL_MS;
        connectionStatus = "qr";
      });

      currentClient.on("ready", () => {
        console.log("WhatsApp client is ready!");

        try {
          currentClient.setBackgroundSync(true);
        } catch (syncError) {
          console.warn(
            "Failed to sync chat history: ",
            syncError instanceof Error ? syncError.message : String(syncError),
          );
        }

        isReady = true;
        currentQrCode = null;
        qrCodeExpiresAt = null;
        connectionStatus = "ready";

        resolve();
      });

      currentClient.on("authenticated", () => {
        console.log("Client authenticated!");
        connectionStatus = "authenticating";
      });

      currentClient.on("message", (message) => {
        void notifyIncomingMessage(message).catch((error) => {
          console.error(
            "Failed to deliver incoming message webhook:",
            error instanceof Error ? error.message : String(error),
          );
        });
      });

      currentClient.on("disconnected", (reason) => {
        console.log("Client was disconnected:", reason);

        if (!isReady) {
          failInitialization(
            new WhatsappClientIsNotReadyError(
              `WhatsApp client disconnected during initialization: ${reason}`,
            ),
          );
          return;
        }

        isReady = false;
        currentQrCode = null;
        qrCodeExpiresAt = null;
        connectionStatus = "disconnected";
        void destroyClient(currentClient).finally(() => {
          initializationPromise = null;
        });
      });

      currentClient.on("auth_failure", (msg) => {
        console.error("Authentication failure:", msg);
        failInitialization(new Error(`WhatsApp authentication failed: ${msg}`));
      });

      void currentClient.initialize().catch(failInitialization);
    });
  }

  await initializationPromise;

  if (!isReady)
    throw new WhatsappClientIsNotReadyError("WhatsApp client is not ready");

  if (!client)
    throw new WhatsappClientIsNotReadyError("WhatsApp client is unavailable");

  return client;
};

export const getQrCode = (): string | null => {
  if (qrCodeExpiresAt && qrCodeExpiresAt <= Date.now()) {
    currentQrCode = null;
    qrCodeExpiresAt = null;
  }

  return currentQrCode;
};

export const getConnectionStatus = (): string => {
  return connectionStatus;
};

export const initializeClient = (): void => {
  if (!initializationPromise) getWhatsAppClient().catch(console.error);
};
