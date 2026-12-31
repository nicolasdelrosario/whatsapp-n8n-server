# Deployment

## Start on the VPS

Use a VPS with Git, Docker Engine and the Docker Compose plugin. The image includes Node.js 22 and Chromium. The commands below use OpenSSL to generate the API key and curl to check health.

```bash
git clone https://github.com/nicolasdelrosario/whatsapp-n8n-server.git
cd whatsapp-n8n-server
```

Create a private `.env` with a generated API key and a loopback-only host port. If `.env` already exists, edit it so it contains those settings. If port 3000 is occupied, choose another host port and use it in the local curls and in the reverse proxy's upstream URL.

```bash
umask 077
if [ ! -e .env ]; then
  (
    set -e
    gateway_key=$(openssl rand -hex 32)
    printf 'HOST_PORT=127.0.0.1:3000\nAPI_KEY=%s\n' "$gateway_key" > .env
  )
fi
```

Compose runs the app in production mode on container port 3000. `HOST_PORT` controls the address and port published on the VPS. Keep `.env` and the API key out of the repository and rotate the key if it is exposed. See the [configuration reference](./README.md#configuration) for optional settings.

```bash
docker compose up -d --build
curl --retry 10 --retry-delay 1 --retry-connrefused -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/api/v1/health/live
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/api/v1/health/ready
```

Once the HTTP server starts, liveness returns `200` and readiness returns `503` until the default WhatsApp session is ready. On the first run, follow the app logs and open **Linked Devices → Link a Device** in WhatsApp on your phone to scan the QR code. Keep the QR and logs private.

```bash
docker compose logs --no-color -f app
```

Press Ctrl+C to stop following the logs. Run the readiness check again and wait for `200`. `docker compose ps` then reports the app as healthy after its next successful check. To inspect the connection without retrieving a QR code, call `GET /api/v1/status` with the `x-api-key` header.

## HTTPS and n8n

For access outside the VPS, configure a TLS reverse proxy on the host to forward your gateway domain to `http://127.0.0.1:3000`. Keep port 3000 on loopback and forward `x-api-key` unchanged. If only n8n and operators use the gateway, restrict proxy access to those clients. Once the proxy and WhatsApp session are ready, check the canonical HTTPS endpoint from an allowed client. Replace the example domain with yours.

```bash
curl -fsS https://gateway.example.com/api/v1/health/ready
```

Use a gateway URL reachable from n8n. On the same Docker host, you can attach both containers to a shared private network and call `http://app:3000/api/v1/send-message` from n8n. Separate Compose projects have separate default networks, and `localhost` inside n8n refers to the n8n container. If the services run on different hosts, use a reachable HTTPS URL. [Docker Compose networking](https://docs.docker.com/compose/how-tos/networking/)

To deliver incoming events, set `WEBHOOK_URL` to the published n8n workflow's production webhook URL as seen from the gateway container. On a shared Docker network, use the receiver's service name and port. Set `WEBHOOK_SECRET` on both ends and verify the gateway's HMAC SHA-256 `x-webhook-signature` over the raw body before acting on the event. See [incoming webhooks](./README.md#incoming-webhooks).

## PostgreSQL and persistent data

Use a single gateway replica for a given set of WhatsApp profiles and database tables. Without `POSTGRES_URL`, the gateway keeps the WhatsApp login in the `whatsapp-session` volume. Without PostgreSQL, named instance metadata, broadcast jobs and idempotency records are stored in memory and lost on restart.

For durable gateway state and PostgreSQL-backed WhatsApp sessions, set `POSTGRES_URL` to an external database reachable from the gateway container. Use a dedicated database and a non-superuser role with `CONNECT` on the database and `USAGE` and `CREATE` on the target schema. The app creates its session and gateway tables and indexes there. Use TLS with server certificate and hostname verification for a remote database. URL-encode any special characters in the database credentials.

```env
POSTGRES_URL=postgresql://gateway:ENCODED_PASSWORD@db.example.com:5432/whatsapp?sslmode=verify-full
```

If the database uses a private CA, mount the CA certificate into the gateway container and add `sslrootcert` with its container path to the connection string. [node-postgres TLS configuration](https://node-postgres.com/features/ssl)

Back up the PostgreSQL database. Queued broadcasts survive a restart. A clean shutdown saves the partial result of a running broadcast. Broadcasts interrupted by a crash are marked failed and require review before resending because some recipients may already have received the message.

The gateway deletes expired idempotency records on its own. It keeps finished broadcasts and webhook deliveries, which contain phone numbers and message content, until you remove them. Schedule a cleanup that matches your retention policy, for example:

```sql
DELETE FROM gateway_webhook_attempts WHERE created_at < NOW() - INTERVAL '30 days';
DELETE FROM gateway_outbound_jobs WHERE completed_at < NOW() - INTERVAL '30 days';
```

Keep the Compose project name stable so the app reuses its volumes. Back up the `whatsapp-session` volume if you use local session storage, and back up the `whatsapp-media` volume if your workflows need inbound attachments. Stop the gateway before copying or restoring volume contents. Restrict access to backups and define how long to retain media and backup copies.

`docker compose down` stops the deployment and keeps its volumes. **`docker compose down --volumes` permanently deletes both `whatsapp-session` and `whatsapp-media`**, including the local WhatsApp login or RemoteAuth working files and all stored inbound attachments. Manage PostgreSQL backups and deletion separately.

## Local verification

Run these checks from a checkout on a development machine with Node.js 22 or newer and Docker installed. The Docker smoke test builds the image, checks the mounted directories and HTTP endpoints, and verifies a clean shutdown without linking a WhatsApp account.

```bash
npm ci
npm run verify
npm run smoke:docker
```

## Live acceptance check

Use a dedicated WhatsApp test account, a separate Compose project with its own host port, a disposable PostgreSQL database configured in `POSTGRES_URL`, and an authorized recipient. Use test credentials and a test webhook receiver throughout.

1. Confirm liveness is `200` and readiness is `503`. Link the test account with the QR and wait for readiness to become `200`.
2. Run the [n8n example](./examples/n8n/send-whatsapp.json) twice with the same body and idempotency key. Confirm the response status and body match and the recipient receives exactly one message. Check the signed inbound webhook by sending a reply from the test recipient.
3. Before restarting, check for the default session in the test database with `SELECT EXISTS (SELECT 1 FROM wwebjs_sessions WHERE session_id = 'RemoteAuth-whatsapp-n8n-server');`. The gateway waits about one minute after first authentication before attempting this backup. Wait for the query to return `true` even if readiness is already `200`.
4. Restart only the app in the test project and keep its database and volumes. Confirm readiness returns to `200` with the existing session. Run the same n8n request within the 24-hour idempotency window and verify the recipient still has exactly one message from the test.
5. Unlink the test device from the test account and tear down the disposable project. Keep QR codes, archives, API keys and message contents out of test reports.
