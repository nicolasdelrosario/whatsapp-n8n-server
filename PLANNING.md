# Planning

## Goal

Keep this backend focused on one responsibility: expose a stable HTTP API for WhatsApp automation while remaining easy to deploy, inspect and extend.

## Current architecture

### Runtime entrypoints

- `src/index.ts` loads the runtime and exports its Hono app. Tests construct their own app with `createApp`.
- `src/app.ts` bootstraps the HTTP server and starts the WhatsApp client.

### Shared layer

- `src/lib/Shared/infrastructure/config/env.ts` loads and validates environment variables.
- `src/lib/Shared/infrastructure/hono/createApp.ts` creates the Hono instance and registers global middleware.
- `src/lib/Shared/infrastructure/routes/*` groups route registration by concern.
- `src/lib/Shared/infrastructure/openapi/openapi.ts` owns the OpenAPI document and Scalar UI HTML.

### WhatsApp feature layer

- `src/lib/Whatsapp/domain` holds the core model, value objects and exceptions.
- `src/lib/Whatsapp/application` holds the use cases.
- `src/lib/Whatsapp/infrastructure` adapts WhatsApp Web, HTTP controllers, route definitions and request schemas.

## API reference

The API uses the `/api/v1` base path. The [README](./README.md#api) points to the live OpenAPI contract and includes examples for curl and n8n. Update the OpenAPI document with changes to HTTP routes, request schemas, or responses.

## Implementation notes

- Request bodies should be validated at the controller boundary.
- Domain value objects should own their own invariants.
- Controllers should map domain errors to HTTP status codes and avoid leaking transport logic into the service layer.
- The Docker image should preserve the WhatsApp session directory so authenticated sessions survive restarts.
- With `POSTGRES_URL`, instance metadata, idempotency responses and outbound jobs are durable; without it they use local in-memory fallbacks.
- Incoming messages can be delivered through a signed outbound webhook when `WEBHOOK_URL` and `WEBHOOK_SECRET` are configured.
- The gateway runs with one replica per set of WhatsApp profiles and database tables. It stores received media on the filesystem. See the [deployment guide](./DEPLOYMENT.md#postgresql-and-persistent-data) for volume backups and retention.

## Recommended follow-up work

1. Add durable webhook attempt processing if webhook delivery volume requires it.
2. Decide whether the Scalar UI should remain public or be protected behind the API key in production.
3. Consider replacing the manual OpenAPI document with generated schemas if the API surface grows.
