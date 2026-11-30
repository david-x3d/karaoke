#!/usr/bin/env bash
# Starts the karaoke server (if not running) and opens the app in a new Floorp window.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
PORT="${PORT:-8888}"
URL="http://127.0.0.1:${PORT}"

command -v node >/dev/null || { echo "Node.js is required (https://nodejs.org)."; exit 1; }

healthy() { curl -fs --max-time 1 "${URL}/api/health" >/dev/null 2>&1; }

if ! healthy; then
  mkdir -p data
  PORT="$PORT" setsid nohup node server.mjs >data/server.log 2>&1 < /dev/null &
  for _ in $(seq 1 50); do healthy && break; sleep 0.1; done
  healthy || { echo "The server did not start. See data/server.log"; exit 1; }
fi

open_url() { setsid nohup "$@" >/dev/null 2>&1 < /dev/null & }
if command -v floorp >/dev/null; then
  open_url floorp --new-window "$URL"
elif command -v flatpak >/dev/null && flatpak info one.ablaze.floorp >/dev/null 2>&1; then
  open_url flatpak run one.ablaze.floorp --new-window "$URL"
else
  echo "Floorp not found - opening your default browser instead."
  open_url xdg-open "$URL"
fi
echo "Karaoke is running at ${URL}  (stop it with: pkill -f 'node server.mjs')"
