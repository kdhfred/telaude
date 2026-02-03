#!/usr/bin/env bash
set -uo pipefail

# telaude runner — auto-restarts on exit code 42 (deploy)
# Usage: ./run.sh

RESTART_CODE=42
MAX_FAST_CRASHES=3
FAST_CRASH_WINDOW=10  # seconds

fast_crash_count=0
last_start=0

while true; do
  last_start=$(date +%s)
  echo "[runner] starting telaude..."

  node dist/index.js
  code=$?

  now=$(date +%s)
  uptime=$((now - last_start))

  if [ "$code" -eq "$RESTART_CODE" ]; then
    echo "[runner] deploy restart requested (exit 42)"
    fast_crash_count=0
    sleep 1
    continue
  fi

  if [ "$code" -eq 0 ]; then
    echo "[runner] clean shutdown (exit 0)"
    break
  fi

  # Unexpected crash
  if [ "$uptime" -lt "$FAST_CRASH_WINDOW" ]; then
    fast_crash_count=$((fast_crash_count + 1))
    echo "[runner] crash after ${uptime}s (exit $code) — fast crash $fast_crash_count/$MAX_FAST_CRASHES"
    if [ "$fast_crash_count" -ge "$MAX_FAST_CRASHES" ]; then
      echo "[runner] too many fast crashes, stopping"
      break
    fi
  else
    fast_crash_count=0
    echo "[runner] crash after ${uptime}s (exit $code) — restarting"
  fi

  sleep 2
done
