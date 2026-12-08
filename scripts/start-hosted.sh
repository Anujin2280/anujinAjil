#!/usr/bin/env bash
set -euo pipefail

export INKWELL_PRIVATE_MODE=1
export INKWELL_DATA_DIR="${INKWELL_DATA_DIR:-/var/data/inkwell}"

if [[ "$(id -u)" == 0 ]]; then
  install -d -m 0700 -o node -g node "$INKWELL_DATA_DIR"
  exec setpriv --reuid node --regid node --init-groups "$0" "$@"
fi

/opt/inkwell-python/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8011 &
engine=$!
node node_modules/next/dist/bin/next start --hostname 0.0.0.0 --port "${PORT:-3000}" &
editor=$!

stop() {
  kill "$engine" "$editor" 2>/dev/null || true
  wait "$engine" "$editor" 2>/dev/null || true
}
trap stop EXIT
trap 'exit 0' INT TERM
wait -n "$engine" "$editor"
