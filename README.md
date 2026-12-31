# WhatsApp n8n Server

[![Verify](https://github.com/nicolasdelrosario/whatsapp-n8n-server/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/nicolasdelrosario/whatsapp-n8n-server/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-22%2B-339933.svg?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1-6BA539.svg?logo=openapiinitiative&logoColor=white)](#api)

Self-hosted gateway that lets n8n or any HTTP client send WhatsApp messages and receive events through webhooks. It uses [`whatsapp-web.js`](https://github.com/wwebjs/whatsapp-web.js) and links to your WhatsApp account by QR code.

[Quick start](#quick-start-with-docker) · [Try it in n8n](#try-it-in-n8n) · [API](#api) · [Webhooks](#incoming-webhooks) · [Configuration](#configuration) · [Deployment](./DEPLOYMENT.md)

> [!IMPORTANT]
> This is an unofficial WhatsApp Web integration. WhatsApp Web changes can interrupt authentication or delivery. Message only people who agreed to hear from you.

## Features

- **Messages:** send text, replies, images, audio, video and documents.
- **Broadcasts:** queue up to 100 recipients per request and poll the result of each job.
- **Webhooks:** receive incoming messages and delivery status, signed with HMAC-SHA256.
- **Safe retries:** repeat a request with the same idempotency key without sending the message twice.
- **Several accounts:** run a separate session for each named instance.
- **Recovery:** instances reconnect on their own after a crash or a dropped connection.
- **Optional PostgreSQL:** keep sessions, queued broadcasts and idempotency keys across restarts.
- **Operations:** health checks, Prometheus request counters, rate limiting and an interactive API reference.

## How It Works

```mermaid
flowchart LR
  client["n8n or HTTP client"] -- "REST API + API key" --> gateway["WhatsApp n8n Server"]
  gateway -- "signed webhooks" --> receiver["n8n webhook"]
  gateway <-- "Chromium session" --> whatsapp["WhatsApp Web"]
  gateway -. "optional" .-> postgres[("PostgreSQL")]
```

## Requirements

- Git and a WhatsApp account whose linked devices you manage.
- Docker Engine with the Compose plugin, or Docker Desktop, for the container setup. The image includes Chromium.
- Node.js 22 or newer for native development.

## Quick Start With Docker

1. Clone the repository and create the local configuration.

   ```bash
   git clone https://github.com/nicolasdelrosario/whatsapp-n8n-server.git
   cd whatsapp-n8n-server
   cp .env.example .env
   ```

2. Set `API_KEY` in `.env` to a long random secret. You can generate one with a password manager or `openssl rand -hex 32`. The example binds the published port to this machine. If port 3000 is busy, set `HOST_PORT=127.0.0.1:3100` and use port 3100 in the commands below.

   ```bash
   docker compose up -d --build
   curl --retry 10 --retry-delay 1 --retry-connrefused -i http://127.0.0.1:3000/api/v1/health/live
   ```

3. Once liveness returns `200`, open **Linked devices → Link a device** in WhatsApp on your phone and scan the QR from the container logs. Treat the QR like a credential.

   ```bash
   docker compose logs --no-color -f app
   ```

4. Check readiness in another terminal. It returns `503` before linking and `200` when the default session can send messages. Open `http://127.0.0.1:3000/api/v1/docs` to explore the API or run the first test with [curl](#send-a-message) or [n8n](#try-it-in-n8n).

   ```bash
   curl -i http://127.0.0.1:3000/api/v1/health/ready
   ```

The `whatsapp-session` Docker volume keeps the default local session across restarts. See the [deployment guide](./DEPLOYMENT.md) for persistent storage, HTTPS, and running the gateway on another machine.

## Local Development

From a fresh clone, install the locked dependencies and copy the sample configuration.

```bash
npm ci
cp .env.example .env
```

Set `API_KEY` in `.env` and run:

```bash
npm run dev
```

Scan the QR in the terminal and check `GET /api/v1/health/ready` as in the Docker setup. The default native session directory is `.wwebjs_auth`.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `HOST_PORT` | `3000` | Compose host binding. The example uses `127.0.0.1:3000`. |
| `PORT` | `3000` | Native HTTP port. Compose fixes the container port at `3000`. |
| `NODE_ENV` | `development` | Native mode. Compose runs in `production`. |
| `API_KEY` | required | Secret required by protected endpoints. |
| `BROADCAST_DELAY_MS` | `1500` | Delay between broadcast deliveries. |
| `RATE_LIMIT_MAX_REQUESTS` | `60` | Requests allowed per API key per window. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window in milliseconds. |
| `POSTGRES_URL` | empty | Enables PostgreSQL-backed sessions, instance metadata, broadcasts and idempotency. |
| `MEDIA_DIR` | `./data/media` | Native directory for received attachments. Compose mounts `whatsapp-media` at `/app/data/media`. |
| `MEDIA_MAX_BYTES` | `26214400` | Maximum outbound download and inbound stored attachment size in bytes. See [Outbound media](#outbound-media). |
| `WEBHOOK_URL` | empty | HTTP(S) destination for WhatsApp webhook events. |
| `WEBHOOK_SECRET` | empty | HMAC secret. Required when `WEBHOOK_URL` is set. |

Do not commit `.env`, API keys or webhook secrets.

## API

The [interactive reference](http://127.0.0.1:3000/api/v1/docs) lists routes, schemas, and responses. Fetch the OpenAPI document at `/api/v1/openapi.json`. The base URL for the examples is `http://127.0.0.1:3000/api/v1`.

Protected endpoints require the API key.

```http
x-api-key: REPLACE_WITH_YOUR_API_KEY
```

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/status` | Connection status of the default session |
| `GET` | `/qr-code` | Current QR of the default session |
| `POST` | `/send-message` | Send a text message |
| `POST` | `/reply-message` | Reply to a message |
| `POST` | `/broadcast-message` | Queue a broadcast |
| `GET` | `/broadcasts/:id` | Broadcast job status and result |
| `GET` `POST` | `/instances` | List or register named instances |
| `DELETE` | `/instances/:instanceId` | Remove an instance |
| `GET` | `/instances/:instanceId/status` | Connection status of an instance |
| `GET` | `/instances/:instanceId/qr` | Current QR of an instance |
| `POST` | `/instances/:instanceId/connect` | Connect an instance |
| `POST` | `/instances/:instanceId/disconnect` | Disconnect an instance |
| `POST` | `/instances/:instanceId/messages` | Send text or media |
| `POST` | `/instances/:instanceId/send-message` | Send a text message from an instance |
| `POST` | `/instances/:instanceId/reply-message` | Reply from an instance |
| `POST` | `/instances/:instanceId/broadcast-message` | Queue a broadcast from an instance |
| `GET` | `/instances/:instanceId/chats` | List up to 100 chats |
| `GET` | `/instances/:instanceId/chats/:chatId/messages` | Recent messages of a chat |
| `GET` | `/instances/:instanceId/media/:mediaId` | Download a received attachment |

These endpoints are public: `/health`, `/health/live`, `/health/ready`, `/metrics`, `/openapi.json` and `/docs`.

## Send A Message

Wait for readiness to return `200`. Replace the phone placeholder with your own test number or one you are authorized to contact. Use the country code and digits only.

```bash
curl -i -X POST http://127.0.0.1:3000/api/v1/send-message \
  -H 'content-type: application/json' \
  -H 'x-api-key: REPLACE_WITH_YOUR_API_KEY' \
  -H 'idempotency-key: first-test-send-1' \
  -d '{"chatId":"REPLACE_WITH_TEST_PHONE","message":"Hello from WhatsApp n8n Server"}'
```

Expect `200 OK` and check that the test number receives the message. Repeat the same request with the same key and body to replay the original status and body.

## Try It In n8n

1. Download the [test workflow](./examples/n8n/send-whatsapp.json) and use [Import from File in n8n](https://docs.n8n.io/build/manage-workflows/export-and-import/).
2. In **Send WhatsApp message**, create a **Header Auth** credential with name `x-api-key` and the gateway's API key as its value.
3. Set the direct endpoint URL as seen by the n8n process. Use `http://127.0.0.1:3000/api/v1/send-message` when both run on the same host and n8n runs natively, `http://app:3000/api/v1/send-message` when both containers share a Docker network, or the gateway's HTTPS URL from another host.
4. Wait for readiness to return `200`, replace the phone placeholder, and set a unique idempotency key for the test. Run the workflow twice with the same key and body. Expect one WhatsApp message and the same HTTP status and response body on the second run.

To receive messages in n8n, follow the [signed webhook setup](#incoming-webhooks).

## Reply To A Message

```bash
curl -X POST http://127.0.0.1:3000/api/v1/reply-message \
  -H 'content-type: application/json' \
  -H 'x-api-key: REPLACE_WITH_YOUR_API_KEY' \
  -d '{"chatId":"REPLACE_WITH_TEST_PHONE","messageId":"MESSAGE_ID","message":"This is a reply"}'
```

## Broadcasts And Jobs

Broadcasts support up to 100 recipients per request. Duplicate recipients are removed after phone-number normalization. Delivery is sequential and respects `BROADCAST_DELAY_MS`.

Create a job:

```bash
curl -X POST http://127.0.0.1:3000/api/v1/broadcast-message \
  -H 'content-type: application/json' \
  -H 'x-api-key: REPLACE_WITH_YOUR_API_KEY' \
  -H 'idempotency-key: campaign-2026-08-01' \
  -d '{"chatIds":["TEST_PHONE_1","TEST_PHONE_2"],"message":"Test broadcast"}'
```

Response:

```json
{
  "status": "queued",
  "jobId": "95d8baf4-5b45-4af4-8a9b-2e9d7e8fbe7b"
}
```

Poll the job:

```bash
curl http://127.0.0.1:3000/api/v1/broadcasts/REPLACE_WITH_JOB_ID \
  -H 'x-api-key: REPLACE_WITH_YOUR_API_KEY'
```

Possible job states are `queued`, `processing`, `completed`, `partial` and `failed`.

Without PostgreSQL the queue is in memory and job results expire 24 hours after processing ends. With PostgreSQL, queued jobs survive a restart and wait until their instance ID is ready. Removing an instance leaves its queued PostgreSQL jobs in place. A clean shutdown stops a running PostgreSQL broadcast and saves its result, listing the recipients it did not reach in `failed`. After a crash or forced stop, the interrupted job is marked `failed` without that list. Some recipients may already have received the message, so review the original broadcast before resending it.

## Idempotency

Protected `POST` requests accept the optional `Idempotency-Key` header.

- Retry with the same path, key, and serialized request body. Even changes to JSON formatting count as a different body and return `409 Conflict`. A repeated response includes the new request's `X-Request-Id`.
- The replay window is 24 hours. Keys survive restart with PostgreSQL. Without it, keys are kept in process memory and lost on restart.
- PostgreSQL returns `409` if the original request is still running. An unexpected `5xx` can mean the outcome is unknown. Check whether the original send reached the recipient before retrying with a different key.
- If a send returns `503` because WhatsApp is offline, reconnect and retry with the same key. No send was attempted in that case.

Use a key stable across retries of the same business event, for example `send-order-123`. Do not generate a new key for each attempt.

## Outbound Media

For image, audio, video and documents, send a direct public HTTP(S) URL in `mediaUrl`. The server requires a public IPv4 destination, does not follow redirects, and enforces a request timeout and the configured `MEDIA_MAX_BYTES` while reading. The Compose deployment stores inbound attachments in the `whatsapp-media` volume; apply your own retention policy.

## Incoming Webhooks

Create a Webhook node in n8n that accepts `POST`, publish the workflow, and copy its **Production URL**. Set it in the gateway configuration with a separate random signing secret. Use a URL reachable from the gateway. Within a shared Docker network, this can be the n8n service name. Inside a gateway container, `localhost` refers to the gateway itself.

```env
WEBHOOK_URL=https://n8n.example.com/webhook/whatsapp
WEBHOOK_SECRET=replace-with-a-separate-random-secret
```

Restart the native gateway or run `docker compose up -d` to apply the configuration. The gateway sends the signature in `x-webhook-signature: sha256=<hex-digest>`.

Enable **Raw Body** in n8n and verify the HMAC-SHA256 of the original request bytes with `WEBHOOK_SECRET` before processing parsed JSON. Set the Webhook node's **Respond** option to **Using 'Respond to Webhook' Node**. Reject invalid signatures with `401` or `403` and acknowledge accepted events with a `2xx` within 10 seconds. If your workflow cannot verify the raw bytes, use a verifier in front of it. See the [Webhook node options](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/#node-options).

Incoming messages use `message.received`. The `type` field keeps the original WhatsApp Web type. The stable `messageType` value is `text` for `chat`, `audio` for `ptt`, and unchanged for image, audio, video, and document. Unsupported types omit `messageType`.

```json
{
  "event": "message.received",
  "messageId": "false_51123456789@c.us_ABC123",
  "providerMessageId": "false_51123456789@c.us_ABC123",
  "direction": "inbound",
  "type": "chat",
  "messageType": "text",
  "chatId": "51123456789@c.us",
  "from": "51123456789@c.us",
  "body": "Hello",
  "timestamp": 1764633600,
  "instanceId": "sales"
}
```

Group messages use the group JID in `chatId` and the sender JID in `from`. Optional `caption` and `quotedMessageId` provide context for attachments and replies. For an attachment, the webhook supplies `mediaId`, `mimetype`, and an optional filename. Download its bytes with `GET /api/v1/instances/:instanceId/media/:mediaId` and the API key.

The same receiver also gets outbound `message.status` events with the provider message ID, instance ID, provider ACK status, and Unix-seconds timestamp. Filter for `message.received` in workflows that reply to messages. Deduplicate those events using the instance and provider message IDs, and use a stable idempotency key for each automatic reply.

Network errors and `5xx` responses are retried twice. Redirects and `4xx` responses end delivery. With PostgreSQL, the gateway records the final result and attempt count. See the [deployment guide](./DEPLOYMENT.md#postgresql-and-persistent-data) for how to protect and retain this data.

For a local Signaldesk setup with both processes running natively, run the gateway on a separate port and set `WEBHOOK_URL` to the Signaldesk endpoint, for example `http://127.0.0.1:3000/api/webhooks/whatsapp`. Set Signaldesk's `GATEWAY_WEBHOOK_SECRET` to the same value as the gateway's `WEBHOOK_SECRET`.

## Observability And Limits

- API responses and the root redirect include `X-Request-Id`. Clients may provide their own `x-request-id` value.
- `/api/v1/metrics` exposes basic `http_requests_total` counters.
- Protected requests are limited to 60 per API key per minute by default. JSON request bodies are limited to 256 KiB.
- Configure `RATE_LIMIT_MAX_REQUESTS` and `RATE_LIMIT_WINDOW_MS` to change the limit.
- The QR endpoint is protected and QR values expire after one minute.
- Use `/api/v1/health/live` for liveness checks and `/api/v1/health/ready` for readiness of the default session.

## Session Persistence

The default session connects at startup. For a named or explicitly disconnected session, call `POST /api/v1/instances/:instanceId/connect` (use `default` for the default session), poll its status, and scan its QR if needed. If Chromium crashes, a launch fails, or WhatsApp drops the connection, the gateway reconnects that instance on its own, waiting 5 seconds at first and up to 5 minutes between attempts. Disconnecting or deleting the instance stops the retries. Send and chat history requests return `503` with `Retry-After` while their instance is offline. Deleting an instance removes its registration and closes the client. Its authentication data and existing PostgreSQL jobs can still be used if that ID is connected again. To revoke the device, unlink it from WhatsApp's **Linked devices** screen.

### LocalAuth

When `POSTGRES_URL` is empty, `whatsapp-web.js` stores the session under `.wwebjs_auth`.

- Local development uses the local `.wwebjs_auth` directory.
- Docker mounts the `whatsapp-session` volume at `/app/.wwebjs_auth`.
- Keep the volume when recreating the container to avoid scanning the QR again.

### RemoteAuth With PostgreSQL

With `POSTGRES_URL`, the server uses `RemoteAuth` and creates the session and gateway tables automatically. Wait for the first successful backup before relying on PostgreSQL to restore a newly linked session.

```env
POSTGRES_URL=postgresql://user:password@db.example.com:5432/database?sslmode=verify-full
```

## Docker Operations

```bash
# Check container status
docker compose ps

# Stop and keep persistent volumes
docker compose down
```

**`docker compose down --volumes` deletes both the WhatsApp session volume and the stored inbound attachments.** See the [deployment guide](./DEPLOYMENT.md#postgresql-and-persistent-data) for storage and backups.

If Chromium reports a locked profile after an unclean shutdown, stop the container before removing the temporary `SingletonCookie`, `SingletonLock`, and `SingletonSocket` files from the session volume.

## Verification

Run the complete local verification:

```bash
npm run verify
```

This runs the test suite, Biome and TypeScript checking of the source and the tests.

Validate the Docker image and liveness endpoint:

```bash
npm run smoke:docker
```

The smoke test uses a separate Compose project and an ephemeral port. It checks liveness, API-key enforcement, status and the docs redirect without scanning a QR. To run the PostgreSQL integration tests locally, set `TEST_DATABASE_URL` to a test database where the user can create schemas before running `npm run verify`.

## Documentation

- [Deployment](./DEPLOYMENT.md) covers HTTPS, storage, backups, and a dedicated live test.
- [Architecture and planning](./PLANNING.md) explains the project structure.
- [Contributing](./CONTRIBUTING.md) covers local checks, issues, and pull requests.
- [Security policy](./SECURITY.md) describes how to report vulnerabilities privately.

## Current Limits

- One gateway replica; multiple named WhatsApp sessions within that replica are supported. Do not point two replicas at the same profiles or gateway tables.
- Signed webhooks retry inline. A restart can interrupt deliveries that exceed the eight-second shutdown deadline. Inbound media remains in local storage.

## License

[MIT](./LICENSE)
