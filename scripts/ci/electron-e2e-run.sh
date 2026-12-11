#!/usr/bin/env bash
# Runs one shard of the Electron E2E suite against an existing apps/desktop/out build.
#
# usage: scripts/ci/electron-e2e-run.sh SHARD/TOTAL [extra playwright arguments...]
#
# Expects installed Node dependencies, apps/api/.venv and, on Linux, Xvfb, dbus and
# gnome-keyring. Starts the Python sidecar the specs share and stops it on exit.
set -euo pipefail

if [ "$#" -lt 1 ] || [[ ! $1 =~ ^[0-9]+/[0-9]+$ ]]; then
  echo "usage: $0 SHARD/TOTAL [playwright arguments...]" >&2
  exit 2
fi
shard="$1"
shift

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

sidecar_port=8099
bridge_port=19114
capabilities=apps/desktop/src/main/sidecar-capabilities.json

export CI=true
export NODE_ENV=test
DNAFORGE_E2E_SUITE="$(node -e '
  const command = require("playwright/lib/program").program.commands.find((item) => item.name() === "test");
  const { operands } = command.parseOptions(process.argv.slice(1));
  const selected = operands.length || command.opts().testList;
  process.stdout.write(selected ? (process.env.DNAFORGE_E2E_SUITE ?? "") : "1");
' -- "$@")"
export DNAFORGE_E2E_SUITE
export PLAYWRIGHT_BLOB_OUTPUT_DIR="$root/blob-report"
export DNAFORGE_E2E_EXTERNAL_SIDECAR=1
export ELECTRON_E2E_API_PORT="$sidecar_port"
export WAYPOINT_ENVIRONMENT=test
export WAYPOINT_E2E_ALLOW_INCOMPLETE_GENOME_RUNTIME=1
export EXTERNAL_REPLAY_DIR="$root/apps/api/tests/fixtures/external/replay"
export DNAFORGE_MCP_SESSION_TOKEN=e2e-shared-test-token
DNAFORGE_HUMAN_OPERATION_TOKEN="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))")"
export DNAFORGE_HUMAN_OPERATION_TOKEN
export DNAFORGE_SIDECAR_ENVIRONMENT_ID="ci-electron-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}-${shard%/*}"
export DNAFORGE_GRANT_ENVIRONMENT_ID="$DNAFORGE_SIDECAR_ENVIRONMENT_ID"
export DNAFORGE_RENDERER_BRIDGE_PORT="$bridge_port"
export DNAFORGE_RENDERER_BRIDGE_URL="http://127.0.0.1:$bridge_port"
export DNAFORGE_RENDERER_BRIDGE_TOKEN=test
DNAFORGE_MCP_AGENT_IDENTITY="$(node -p "require('./$capabilities').defaultMcpGrantIdentity")"
DNAFORGE_MCP_GRANT_CAPABILITIES="$(node -p "require('./$capabilities').defaultMcpGrantCapabilities.join(',')")"
export DNAFORGE_MCP_AGENT_IDENTITY DNAFORGE_MCP_GRANT_CAPABILITIES

mkdir -p test-results
(
  cd apps/api
  exec .venv/bin/uvicorn src.main:app --port "$sidecar_port" --host 127.0.0.1
) >test-results/sidecar.log 2>&1 &
sidecar=$!
stop_sidecar() {
  kill "$sidecar" >/dev/null 2>&1 || true
  wait "$sidecar" >/dev/null 2>&1 || true
}
trap stop_sidecar EXIT

for _ in $(seq 1 90); do
  if curl -sf "http://127.0.0.1:$sidecar_port/health" >/dev/null; then break; fi
  if ! kill -0 "$sidecar" 2>/dev/null; then
    tail -50 test-results/sidecar.log >&2
    echo "The sidecar exited before it became healthy." >&2
    exit 1
  fi
  sleep 1
done
curl -sf "http://127.0.0.1:$sidecar_port/health" >/dev/null

run=(pnpm exec playwright test --config e2e/electron/playwright.config.ts --shard "$shard" "$@")
echo "Electron E2E shard $shard on $(uname -s)"
if [ "$(uname -s)" = Linux ]; then
  xvfb-run --auto-servernum \
    --server-args="-screen 0 1280x720x24 -ac +extension GLX +render -noreset" \
    dbus-run-session -- node scripts/ci/electron-e2e-secret-service.mjs "${run[@]}"
else
  "${run[@]}"
fi
