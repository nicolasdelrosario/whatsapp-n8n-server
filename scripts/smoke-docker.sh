#!/usr/bin/env sh
set -eu

root=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
project="whatsapp-n8n-server-smoke-$$"
export API_KEY=smoke-test-key HOST_PORT=127.0.0.1:0 POSTGRES_URL='' WEBHOOK_URL='' WEBHOOK_SECRET=''

compose() {
  docker compose --file "$root/docker-compose.yml" --env-file /dev/null --project-name "$project" "$@"
}

trap 'compose down --volumes --remove-orphans --rmi local >/dev/null 2>&1 || true' EXIT
trap 'exit 1' INT TERM

compose up -d --build

attempt=1
while [ "$attempt" -le 30 ]; do
  if smoke_output=$(compose exec -T app node --input-type=module -e '
    import assert from "node:assert/strict";
    import { constants } from "node:fs";
    import { access } from "node:fs/promises";
    const url = "http://127.0.0.1:3000";
    const get = (path, options) => fetch(url + path, { signal: AbortSignal.timeout(3000), ...options });
    await access("/app/LICENSE", constants.R_OK);
    await access("/app/.wwebjs_auth", constants.W_OK);
    await access("/app/data/media", constants.W_OK);
    assert.equal((await get("/api/v1/health/live")).status, 200);
    assert.equal((await get("/api/v1/health/ready")).status, 503);
    assert.equal((await get("/api/v1/status")).status, 401);
    const status = await get("/api/v1/status", { headers: { "x-api-key": "smoke-test-key" } });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).service, "whatsapp");
    assert.equal((await get("/", { redirect: "manual" })).headers.get("location"), "/api/v1/docs");
  ' 2>&1); then
    container=$(compose ps -q app)
    compose stop -t 10 app
    exit_code=$(docker inspect --format '{{.State.ExitCode}}' "$container")
    if [ "$exit_code" -ne 0 ]; then
      echo "Gateway did not shut down cleanly (exit $exit_code)." >&2
      compose logs app
      exit 1
    fi
    echo "Docker smoke test passed."
    exit 0
  fi
  attempt=$((attempt + 1))
  sleep 2
done

compose logs app
printf '%s\n' "$smoke_output" >&2
echo "Docker smoke test failed." >&2
exit 1
