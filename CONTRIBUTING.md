# Contributing

## Set up and verify

Use Node.js 22 or newer, then run the setup and verification commands.

```sh
npm ci
npm run verify
```

The checks run the test suite, Biome and TypeScript. To include PostgreSQL integration tests, set `TEST_DATABASE_URL` to a disposable database where the user can create schemas. For changes to Docker or deployment, also run `npm run smoke:docker` with Docker and Compose available.

To run the gateway locally, copy `.env.example` to `.env`, set a local `API_KEY` and run `npm run dev`. Use a dedicated test WhatsApp account for manual messaging checks. See [local development in the README](README.md#local-development).

## Open an issue or pull request

For ordinary bugs, include the version or commit, your setup, the smallest steps to reproduce, and the expected and actual results. Use synthetic examples and redact logs and requests. Keep credentials, QR codes, session files, phone numbers and real message content private. [Open a GitHub issue](https://github.com/nicolasdelrosario/whatsapp-n8n-server/issues/new).

Keep pull requests focused and describe the change and the checks you ran. Report suspected vulnerabilities through the [security policy](SECURITY.md).
