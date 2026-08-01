# WhatsApp n8n Server

REST API for automating WhatsApp messages from n8n through [`whatsapp-web.js`](https://github.com/pedroslopez/whatsapp-web.js).

The project provides a protected HTTP API, QR-based WhatsApp authentication, asynchronous broadcasts, incoming webhooks, OpenAPI documentation and Docker deployment.

## Features

- Send messages and replies through a REST API.
- Queue broadcasts and track their status with a job ID.
- Optional idempotency for all protected `POST` requests.
- Incoming message webhooks signed with HMAC SHA-256.
- WhatsApp session persistence with local storage or PostgreSQL `RemoteAuth`.
- Liveness and readiness healthchecks.
- Per-API-key rate limiting.
- Request correlation IDs and basic Prometheus metrics.
- OpenAPI 3.1 specification and Scalar UI.
- Docker image with Chromium and persistent session storage.

## Requirements

- Node.js 22 LTS or newer.
- Docker Desktop and Docker Compose for containerized use.
- A WhatsApp account with access to WhatsApp on a phone.
- An API key for protected endpoints.

## Quick Start With Docker

1. Start the service with a secret API key:

```bash
API_KEY="replace-with-your-secret" docker compose up -d
```

2. Follow the logs and scan the QR code with WhatsApp on the first run:

```bash
docker compose logs --no-color -f app
```

3. Open the documentation:

```text
http://localhost:3000/
```

The root URL redirects to `/api/v1/docs`. The session is stored in the `whatsapp-session` Docker volume, so authentication survives container restarts.

If port `3000` is already in use, choose another host port:

```bash
API_KEY="replace-with-your-secret" HOST_PORT=3100 docker compose up -d
```

## Local Development

1. Install dependencies:

```bash
npm install
```

2. Create the environment file:

```bash
cp .env.example .env
```

3. Set a non-empty `API_KEY` in `.env`.

4. Start the server:

```bash
npm run dev
```

The local process prints the QR code in the terminal. The default local session directory is `.wwebjs_auth`.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port. |
| `NODE_ENV` | `development` | `development`, `production` or `test`. |
| `API_KEY` | required | Secret required by protected endpoints. |
| `BROADCAST_DELAY_MS` | `1500` | Delay between broadcast deliveries. |
| `RATE_LIMIT_MAX_REQUESTS` | `60` | Requests allowed per API key per window. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window in milliseconds. |
| `POSTGRES_URL` | empty | Enables PostgreSQL-backed WhatsApp session storage when set. |
| `WEBHOOK_URL` | empty | Destination for incoming message events. |
| `WEBHOOK_SECRET` | empty | HMAC secret. Required when `WEBHOOK_URL` is set. |

Do not commit `.env`, API keys or webhook secrets.

## API

Base URL:

```text
http://localhost:3000/api/v1
```

Protected endpoints require:

```http
x-api-key: your-api-key
```

### Public Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/` | Redirects to Scalar documentation. |
| `GET` | `/health` | Backwards-compatible liveness response. |
| `GET` | `/health/live` | Confirms that the HTTP process is alive. |
| `GET` | `/health/ready` | Returns `200` only when WhatsApp is ready; otherwise `503`. |
| `GET` | `/metrics` | Basic Prometheus request counters. |
| `GET` | `/openapi.json` | OpenAPI contract. |
| `GET` | `/docs` | Scalar documentation UI. |

### Protected Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/qr-code` | Returns the current QR state. QR values expire after one minute. |
| `GET` | `/status` | Returns the WhatsApp connection state. |
| `POST` | `/send-message` | Sends one text message. |
| `POST` | `/reply-message` | Replies to a WhatsApp message. |
| `POST` | `/broadcast-message` | Queues a broadcast and returns a job ID. |
| `GET` | `/broadcasts/:id` | Returns broadcast job status and result. |

All paths above are relative to `/api/v1`.

## Send A Message

```bash
curl -X POST http://localhost:3000/api/v1/send-message \
  -H 'content-type: application/json' \
  -H 'x-api-key: your-api-key' \
  -H 'idempotency-key: send-order-123' \
  -d '{"chatId":"51123456789","message":"Hello from n8n"}'
```

The `chatId` must be a phone number with country code. The idempotency header is optional, but recommended for n8n workflows that automatically retry failed requests.

## Reply To A Message

```bash
curl -X POST http://localhost:3000/api/v1/reply-message \
  -H 'content-type: application/json' \
  -H 'x-api-key: your-api-key' \
  -d '{"chatId":"51123456789","messageId":"MESSAGE_ID","message":"This is a reply"}'
```

## Broadcasts And Jobs

Broadcasts support up to 100 recipients per request. Duplicate recipients are removed after phone-number normalization. Delivery is sequential and respects `BROADCAST_DELAY_MS`.

Create a job:

```bash
curl -X POST http://localhost:3000/api/v1/broadcast-message \
  -H 'content-type: application/json' \
  -H 'x-api-key: your-api-key' \
  -H 'idempotency-key: campaign-2026-08-01' \
  -d '{"chatIds":["51123456789","51987654321"],"message":"Campaign message"}'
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
curl http://localhost:3000/api/v1/broadcasts/95d8baf4-5b45-4af4-8a9b-2e9d7e8fbe7b \
  -H 'x-api-key: your-api-key'
```

Possible job states are `queued`, `processing`, `completed`, `partial` and `failed`.

The current queue is intentionally in memory. Jobs are lost when the process restarts and are not shared between replicas.

## Idempotency

Protected `POST` requests accept the optional `Idempotency-Key` header.

- Reusing a key with the same request body returns the original response.
- Reusing a key with a different body returns `409 Conflict`.
- Keys are cached in process memory for 24 hours.
- Failed `5xx` requests are not cached.
- Keys are lost on restart and are not shared between replicas.

Use stable keys generated by the workflow, for example an n8n execution ID or an order ID.

## Incoming Webhooks

Set both `WEBHOOK_URL` and `WEBHOOK_SECRET` to send incoming WhatsApp messages to n8n:

```env
WEBHOOK_URL=https://n8n.example.com/webhook/whatsapp-incoming
WEBHOOK_SECRET=use-a-long-random-secret
```

The server listens to incoming `message` events and sends this payload:

```json
{
  "event": "message.received",
  "messageId": "false_51123456789@c.us_ABC123",
  "chatId": "51123456789@c.us",
  "from": "51123456789@c.us",
  "body": "Hello",
  "timestamp": 1764633600
}
```

Every request includes:

```http
x-webhook-signature: sha256=<hex-digest>
```

The signature is an HMAC SHA-256 digest of the exact raw JSON body using `WEBHOOK_SECRET`. Verify it before processing the event. Transient network errors and webhook responses with status `500` or higher are retried twice.

## Observability And Limits

- Every response includes `X-Request-Id`. Clients may provide their own `x-request-id` value.
- `/api/v1/metrics` exposes basic `http_requests_total` counters.
- Protected requests are limited to 60 per API key per minute by default.
- Configure `RATE_LIMIT_MAX_REQUESTS` and `RATE_LIMIT_WINDOW_MS` to change the limit.
- The QR endpoint is protected and QR values expire after one minute.
- Use `/health/live` for liveness checks and `/health/ready` for traffic readiness.

## Session Persistence

### LocalAuth

When `POSTGRES_URL` is empty, `whatsapp-web.js` stores the session under `.wwebjs_auth`.

- Local development uses the local `.wwebjs_auth` directory.
- Docker mounts the `whatsapp-session` volume at `/app/.wwebjs_auth`.
- Keep the volume when recreating the container to avoid scanning the QR again.

### RemoteAuth With PostgreSQL

When `POSTGRES_URL` is set, the server uses `RemoteAuth` and stores the session archive in the `wwebjs_sessions` table. The table is created automatically on startup.

```env
POSTGRES_URL=postgresql://user:password@host:5432/database
```

## Docker Operations

```bash
# Start
API_KEY="your-secret" docker compose up -d

# Follow logs and scan the QR
docker compose logs --no-color -f app

# Check container status
docker compose ps

# Stop without deleting the session volume
docker compose down

# Stop and delete the local WhatsApp session
docker compose down --volumes
```

If Chromium reports that its profile is locked after an unclean shutdown, stop the container first and remove only the temporary `SingletonCookie`, `SingletonLock` and `SingletonSocket` files from the session volume. Do not delete the whole volume unless you intend to authenticate again.

## Verification

Run the complete local verification:

```bash
npm run verify
```

This runs the test suite, Biome and TypeScript checking.

Validate the Docker image and liveness endpoint:

```bash
npm run smoke:docker
```

The smoke test uses host port `3100` by default and cleans up its temporary containers and volume.

## Project Structure

The backend follows a Clean Architecture style:

- `src/lib/Shared`: configuration, HTTP middleware, health, metrics and OpenAPI.
- `src/lib/Whatsapp/domain`: domain models, value objects and exceptions.
- `src/lib/Whatsapp/application`: use cases.
- `src/lib/Whatsapp/infrastructure`: WhatsApp client, services, queue, controllers, routes and schemas.
- `test`: Node test runner tests for domain, HTTP, queue, retries and webhooks.

The runtime entrypoint is `src/app.ts`. The exported API app is available from `src/index.ts` for adapters and tests.

## Documentation

- Interactive docs: `GET /api/v1/docs`.
- OpenAPI document: `GET /api/v1/openapi.json`.
- Deployment guide: [DEPLOYMENT.md](./DEPLOYMENT.md).

## Current Limits

- Broadcast jobs are not durable and are not shared between replicas.
- Idempotency keys are not durable and are not shared between replicas.
- The project currently focuses on text messages; media, templates and multi-session support are not included.
- WhatsApp Web automation depends on the availability and behavior of WhatsApp Web.
