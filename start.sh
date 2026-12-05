#!/usr/bin/env bash
# Starts the karaoke server (if not running) and opens the app in a new Floorp window.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
PORT="${PORT:-8888}"
URL="http://127.0.0.1:${PORT}"

command -v node >/dev/null || { echo "Node.js is required (https://nodejs.org)."; exit 1; }

server_alive() { curl -s --max-time 1 "${URL}/api/health" >/dev/null 2>&1; }
healthy() {
  curl -fs --max-time 1 "${URL}/api/health" >/dev/null 2>&1 &&
    curl -fs --max-time 1 "${URL}/" >/dev/null 2>&1
}

if server_alive && ! healthy; then
  echo "Port $PORT already responds, but the Karaoke page is unavailable. Stop the old server and run this launcher again."
  exit 1
fi

if ! healthy; then
  mkdir -p data
  tunnel_pid=
  server_pid=
  cleanup() {
    if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; fi
    if [ -n "$tunnel_pid" ]; then kill "$tunnel_pid" 2>/dev/null || true; fi
  }
  trap cleanup EXIT

  if [ -z "${KARAOKE_GUEST_URL:-}" ] && command -v cloudflared >/dev/null; then
    guest_port="${KARAOKE_GUEST_PORT:-8889}"
    setsid nohup cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$guest_port" >data/cloudflared.log 2>&1 < /dev/null &
    tunnel_pid=$!
    for _ in $(seq 1 90); do
      KARAOKE_GUEST_URL=$(sed -nE 's#.*(https://[a-z0-9-]+[.]trycloudflare[.]com).*#\1#p' data/cloudflared.log | head -n 1)
      if [ -n "$KARAOKE_GUEST_URL" ] || ! kill -0 "$tunnel_pid" 2>/dev/null; then break; fi
      sleep 0.5
    done
    [ -n "$KARAOKE_GUEST_URL" ] || { echo "The HTTPS tunnel did not start. See data/cloudflared.log"; exit 1; }
    export KARAOKE_GUEST_URL
  fi

  if [ -n "${KARAOKE_GUEST_URL:-}" ] && [ ! -f node_modules/qrcode/package.json ]; then
    npm ci --no-audit --no-fund
  fi
  PORT="$PORT" setsid nohup node server.mjs >data/server.log 2>&1 < /dev/null &
  server_pid=$!
  for _ in $(seq 1 50); do healthy && break; sleep 0.1; done
  healthy || { echo "The server did not start. See data/server.log"; exit 1; }
  trap - EXIT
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
