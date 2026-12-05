#!/usr/bin/env bash
# Run from the repository root. Doesn't deploy or use an external account.
set -euo pipefail

suffix=$(openssl rand -hex 8)
image="aitask-ci-smoke:${suffix}"
container="aitask-ci-smoke-${suffix}"
volume="aitask-ci-data-${suffix}"
tmpdir=$(mktemp -d)
cleanup() {
  local result=$?
  trap - EXIT
  if (( result != 0 )); then
    docker logs --tail 200 "$container" >&2 || true
  fi
  docker rm -f "$container" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf -- "$tmpdir"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export ADMIN_INITIAL_PASSWORD="Smoke!$(openssl rand -hex 24)"
export SESSION_SECRET="$(openssl rand -hex 32)"
docker build --tag "$image" .
docker volume create "$volume" >/dev/null
docker run -d --name "$container" --publish 127.0.0.1::8080 \
  --mount "type=volume,source=${volume},target=/app/data" \
  --env NODE_ENV=production --env PORT=8080 --env DB_PATH=/app/data/ci-smoke.sqlite \
  --env ADMIN_INITIAL_PASSWORD --env SESSION_SECRET --env GEMINI_API_KEY= --env LLM_API_KEY= \
  --env DEMO_USER_PASSWORD= "$image" >/dev/null

base_url="http://$(docker port "$container" 8080/tcp)"
local_curl() {
  curl --noproxy 127.0.0.1 --silent --show-error --fail "$@"
}
ready=false
for ((attempt = 1; attempt <= 45; attempt++)); do
  if local_curl --max-time 2 "$base_url/api/health/ready" -o "$tmpdir/ready.json"; then
    ready=true
    break
  fi
  if [[ $(docker inspect --format '{{.State.Running}}' "$container") != true ]]; then
    echo "Production container exited before becoming ready." >&2
    exit 1
  fi
  sleep 1
done
if [[ $ready != true ]]; then
  echo "Production container did not become ready in time." >&2
  exit 1
fi

local_curl --max-time 5 "$base_url/api/health" -o "$tmpdir/health.json"
local_curl --max-time 5 "$base_url/" -o "$tmpdir/index.html"
asset_path=$(python3 - "$tmpdir" <<'PY'
from pathlib import Path
import json
import re
import sys

folder = Path(sys.argv[1])
ready = json.loads((folder / "ready.json").read_text())
health = json.loads((folder / "health.json").read_text())
assert ready["ok"] is True and ready["status"] == "ready", ready
assert ready["staticAssetsOk"] is True, ready
assert ready["db"]["ok"] is True and ready["db"]["persistenceMode"] == "sqlite_file", ready
assert health["ok"] is True and health["env"] == "production", health
assert health["dbPath"] == "ci-smoke.sqlite", "Unexpected database or full database path in health output"
html = (folder / "index.html").read_text()
asset = re.search(r'<script\b[^>]*\bsrc="(/assets/[a-zA-Z0-9_.-]+\.js)"', html)
assert asset, "SPA HTML must link to a built JavaScript asset"
print(asset[1])
PY
)
asset_type=$(local_curl --max-time 5 "$base_url$asset_path" -o "$tmpdir/bundle.js" -w '%{content_type}')
if [[ ! $asset_type =~ ^(application|text)/(javascript|ecmascript)(\;|$) ]]; then
  echo "Built JavaScript asset had unexpected content type: $asset_type" >&2
  exit 1
fi
test -s "$tmpdir/bundle.js"
docker exec "$container" test -s /app/data/ci-smoke.sqlite
echo 'Production image served readiness, health, SPA HTML, and a built JavaScript asset.'
