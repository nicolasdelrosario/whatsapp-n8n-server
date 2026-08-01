# Deployment

## Recommended approach

Deploy this project with Docker on a VPS. The server needs a stable runtime, persistent storage for the WhatsApp session, and a reverse proxy if you want HTTPS.

## Build artifacts

- Application image: Node.js 22 LTS runtime with the project installed
- System Chromium installed in the image for `whatsapp-web.js` and Puppeteer
- Persistent volume: stores `.wwebjs_auth` for local session persistence and `whatsapp-web.js` working files
- Optional reverse proxy: Nginx, Caddy or Traefik

## Files included

- `Dockerfile`
- `docker-compose.yml`
- `.dockerignore`

## Environment variables

Use the same variables as `.env.example`:

```env
PORT=3000
NODE_ENV=production
API_KEY=generate-a-long-random-secret
BROADCAST_DELAY_MS=1500
RATE_LIMIT_MAX_REQUESTS=60
RATE_LIMIT_WINDOW_MS=60000
POSTGRES_URL=
WEBHOOK_URL=
WEBHOOK_SECRET=
```

`POSTGRES_URL` is optional. When it is empty, the container uses local filesystem session storage in `.wwebjs_auth`. When it is set, the container uses PostgreSQL-backed `RemoteAuth` and creates the `wwebjs_sessions` table automatically.

Set both `WEBHOOK_URL` and `WEBHOOK_SECRET` to deliver incoming WhatsApp messages to n8n. Requests include an HMAC SHA-256 `x-webhook-signature` header.

## Docker Compose workflow

1. Run the application checks.

```bash
npm run verify
```

2. Build the image.

```bash
docker compose build
```

3. Start the service.

```bash
docker compose up -d
```

4. Check the logs and scan the QR code on first start.

```bash
docker compose logs -f app
```

5. Verify the health endpoint.

```bash
curl http://YOUR_VPS_IP:3000/api/v1/health/live
curl http://YOUR_VPS_IP:3000/api/v1/health/ready
```

For a local Docker smoke test that builds the image, starts Compose, checks health, and tears it down:

```bash
npm run smoke:docker
```

## Production notes

- Keep `API_KEY` out of the repository and use a secret manager if possible.
- Persist the `whatsapp-session` volume when `POSTGRES_URL` is not set so the QR login is not required after every restart.
- Use an external PostgreSQL database and set `POSTGRES_URL` if the container filesystem is ephemeral or you deploy across hosts.
- Use `GET /api/v1/status` with `x-api-key` to inspect the WhatsApp connection state without requesting the QR payload.
- Put the service behind HTTPS before exposing it to the internet.
- Rotate the API key if it is ever exposed.
- Broadcasts are limited to 100 recipients, process sequentially and return a job ID; query `GET /api/v1/broadcasts/:id` for completion.
- Broadcast jobs are stored in memory and do not survive container restarts.
- `Idempotency-Key` prevents duplicate processing during client retries within the same process; it is not persisted across restarts.

## Operational checklist

- Confirm the container starts cleanly after a reboot.
- Confirm the session folder is mounted and writable, or confirm `POSTGRES_URL` points to a reachable PostgreSQL database.
- Confirm the QR code only appears on first authentication or when the session is invalidated.
- Confirm `docker compose ps` reports the app as healthy after startup.
- Confirm your reverse proxy forwards `x-api-key` unchanged.
