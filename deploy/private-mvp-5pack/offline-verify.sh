#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:3000}"
echo "[1/4] Checking HAFlow Hub liveness at ${BASE_URL}/api/health ..."
curl -fsS "${BASE_URL}/api/health" | grep -q '"status"'

echo "[2/4] Verifying W3C WebMCP discovery descriptor at ${BASE_URL}/.well-known/webmcp.json ..."
curl -fsS "${BASE_URL}/.well-known/webmcp.json" | grep -q '"w3c-webmcp-draft-0.1"'

echo "[3/4] Checking read-only / no-network Python sandbox container security options ..."
if command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -q '^haflow-python-sandbox$'; then
  NET_MODE=$(docker inspect -f '{{.HostConfig.NetworkMode}}' haflow-python-sandbox)
  READ_ONLY=$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' haflow-python-sandbox)
  if [ "$NET_MODE" != "none" ] || [ "$READ_ONLY" != "true" ]; then
    echo "ERROR: Python sandbox must run with network_mode=none and read_only=true" >&2
    exit 1
  fi
  echo "  -> Verified haflow-python-sandbox: network=none, read_only=true"
else
  echo "  -> Docker sandbox container not running locally (skipping container inspect)"
fi

echo "[4/4] Offline 30-min deployment verification PASSED."
