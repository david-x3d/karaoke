#!/usr/bin/env bash
# One-click all-in-one Karaoke launcher for Linux & macOS.
# Installs missing dependencies, ensures cloudflared is available (auto-downloads
# with SHA-256 verification if missing), starts the HTTPS guest tunnel + local
# Karaoke server, verifies everything is reachable, and opens the browser.
#
# Usage:
#   ./start.sh            Start (or reuse healthy instance) and open browser
#   ./start.sh --restart  Stop any existing Karaoke server/tunnel and start fresh
#   ./start.sh --stop     Stop running Karaoke server and tunnel
set -euo pipefail

APP_DIR="$(cd "$(dirname "$(readlink -f "$0" 2>/dev/null || echo "$0")")" && pwd)"
cd "$APP_DIR"

ACTION="${1:-start}"
PORT="${PORT:-8888}"
HOST="${HOST:-127.0.0.1}"
GUEST_PORT="${KARAOKE_GUEST_PORT:-8889}"
LOCAL_URL="http://${HOST}:${PORT}"
GUEST_LISTENER="http://127.0.0.1:${GUEST_PORT}"
DATA_DIR="${APP_DIR}/data"
SERVER_PID_FILE="${DATA_DIR}/server.pid"
TUNNEL_PID_FILE="${DATA_DIR}/cloudflared.pid"

export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in /usr/local/bin/node /opt/homebrew/bin/node "$HOME"/.nvm/versions/node/*/bin/node; do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

stop_pid_file() {
  local file="$1"
  [ -f "$file" ] || return 0
  local pid
  pid="$(tr -d '[:space:]' < "$file" 2>/dev/null || true)"
  rm -f "$file"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 25); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.1
    done
    kill -9 "$pid" 2>/dev/null || true
  fi
}

stop_karaoke() {
  stop_pid_file "$SERVER_PID_FILE"
  stop_pid_file "$TUNNEL_PID_FILE"
  # Also stop any stray Karaoke server listening on PORT or cloudflared for GUEST_PORT
  if command -v ss >/dev/null 2>&1; then
    local listen_pid
    listen_pid="$(ss -ltnp "( sport = :$PORT )" 2>/dev/null | sed -n 's/.*pid=\([0-9]\+\).*/\1/p' | head -n 1 || true)"
    if [ -n "$listen_pid" ] && [ -r "/proc/$listen_pid/cmdline" ] && tr '\0' ' ' < "/proc/$listen_pid/cmdline" | grep -q 'server\.mjs'; then
      kill "$listen_pid" 2>/dev/null || true
      for _ in $(seq 1 25); do
        kill -0 "$listen_pid" 2>/dev/null || break
        sleep 0.1
      done
    fi
  elif command -v lsof >/dev/null 2>&1; then
    local listen_pid
    listen_pid="$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -n 1 || true)"
    if [ -n "$listen_pid" ] && ps -p "$listen_pid" -o command= 2>/dev/null | grep -q 'server\.mjs'; then
      kill "$listen_pid" 2>/dev/null || true
      sleep 0.5
    fi
  fi
  if command -v pkill >/dev/null 2>&1; then
    pkill -f "cloudflared.*--url ${GUEST_LISTENER}" 2>/dev/null || true
  fi
}

case "$ACTION" in
  stop|--stop)
    stop_karaoke
    echo "Karaoke stopped."
    exit 0
    ;;
  restart|--restart|start|--start)
    ;;
  *)
    echo "Usage: $0 [start|--restart|--stop]"
    exit 1
    ;;
esac

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "Node.js (>= 18) is required. Install it from https://nodejs.org and run ./start.sh again." >&2
  exit 1
fi
NPM_BIN="$(dirname "$NODE_BIN")/npm"
if [ ! -x "$NPM_BIN" ]; then
  NPM_BIN="$(command -v npm 2>/dev/null || true)"
fi

http_ok() {
  curl -fsS --max-time 3 "$@" -o /dev/null 2>/dev/null
}

get_guest_info() {
  curl -fsS --max-time 3 -H 'X-Karaoke: 1' "${LOCAL_URL}/api/guest-host" 2>/dev/null || true
}

extract_json_field() {
  "$NODE_BIN" -e 'const d = JSON.parse(process.argv[1] || "{}"); console.log(d[process.argv[2]] || "");' "$1" "$2" 2>/dev/null || true
}

ensure_cloudflared() {
  if command -v cloudflared >/dev/null 2>&1; then
    command -v cloudflared
    return 0
  fi
  local bin_dir="${XDG_DATA_HOME:-$HOME/.local/share}/karaoke/bin"
  local bin_path="${bin_dir}/cloudflared"
  if [ -x "$bin_path" ]; then
    echo "$bin_path"
    return 0
  fi

  local os arch asset
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  arch="$(uname -m)"
  case "$os" in
    linux)
      case "$arch" in
        x86_64|amd64) asset="cloudflared-linux-amd64" ;;
        aarch64|arm64) asset="cloudflared-linux-arm64" ;;
        armv7l|armhf) asset="cloudflared-linux-armhf" ;;
        i386|i686) asset="cloudflared-linux-386" ;;
        *) echo "Unsupported Linux architecture: $arch" >&2; return 1 ;;
      esac
      ;;
    darwin)
      case "$arch" in
        arm64) asset="cloudflared-darwin-arm64.tgz" ;;
        x86_64) asset="cloudflared-darwin-amd64.tgz" ;;
        *) echo "Unsupported macOS architecture: $arch" >&2; return 1 ;;
      esac
      ;;
    *)
      echo "Unsupported OS: $os" >&2
      return 1
      ;;
  esac

  echo "Downloading cloudflared (${asset}) from Cloudflare..." >&2
  mkdir -p "$bin_dir"
  "$NODE_BIN" --input-type=module - "$asset" "$bin_path" "$os" <<'JS'
import { createHash } from 'node:crypto';
import { writeFile, rename, chmod, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const [assetName, targetPath, os] = process.argv.slice(2);
const relRes = await fetch('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', {
  headers: { 'User-Agent': 'karaoke-launcher' },
});
if (!relRes.ok) throw new Error(`GitHub release lookup failed (${relRes.status})`);
const release = await relRes.json();
const asset = (release.assets || []).find((a) => a.name === assetName);
const digestMatch = asset?.digest?.match(/^sha256:([a-f0-9]{64})$/i);
if (!asset || !digestMatch) throw new Error(`No verified SHA-256 release found for ${assetName}`);

const binRes = await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'karaoke-launcher' } });
if (!binRes.ok) throw new Error(`Download failed (${binRes.status})`);
const bytes = Buffer.from(await binRes.arrayBuffer());
const actualHash = createHash('sha256').update(bytes).digest('hex');
if (actualHash !== digestMatch[1].toLowerCase()) {
  throw new Error('cloudflared SHA-256 checksum mismatch');
}

const tmp = `${targetPath}.${process.pid}.tmp`;
try {
  await writeFile(tmp, bytes);
  if (os === 'darwin') {
    execFileSync('tar', ['-xzf', tmp, '-C', targetPath.slice(0, targetPath.lastIndexOf('/'))]);
    await rm(tmp, { force: true });
  } else {
    await chmod(tmp, 0o755);
    await rename(tmp, targetPath);
  }
  await chmod(targetPath, 0o755);
} catch (err) {
  await rm(tmp, { force: true });
  throw err;
}
JS
  echo "$bin_path"
}

is_fully_healthy() {
  http_ok "${LOCAL_URL}/api/health" || return 1
  http_ok "${LOCAL_URL}/" || return 1
  local info direct_url
  info="$(get_guest_info)"
  direct_url="$(extract_json_field "$info" directUrl)"
  [ -n "$direct_url" ] || return 1
  http_ok "$direct_url" || return 1
  return 0
}

if [ "$ACTION" = "restart" ] || [ "$ACTION" = "--restart" ]; then
  echo "Restarting Karaoke..."
  stop_karaoke
fi

if ! is_fully_healthy; then
  # Clean up any stale or broken previous Karaoke instance before starting fresh
  if http_ok "${LOCAL_URL}/api/health" || [ -f "$SERVER_PID_FILE" ] || [ -f "$TUNNEL_PID_FILE" ]; then
    echo "Stopping stale Karaoke instance..."
    stop_karaoke
  fi

  if [ ! -f "${APP_DIR}/node_modules/qrcode/package.json" ]; then
    if [ -z "$NPM_BIN" ]; then
      echo "npm is required to install dependencies." >&2
      exit 1
    fi
    echo "Installing Karaoke dependencies..."
    "$NPM_BIN" ci --no-audit --no-fund || "$NPM_BIN" install --no-audit --no-fund
  fi

  mkdir -p "$DATA_DIR"
  tunnel_pid=""
  server_pid=""
  cleanup() {
    if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; rm -f "$SERVER_PID_FILE"; fi
    if [ -n "$tunnel_pid" ]; then kill "$tunnel_pid" 2>/dev/null || true; rm -f "$TUNNEL_PID_FILE"; fi
  }
  trap cleanup EXIT

  if [ -z "${KARAOKE_GUEST_URL:-}" ]; then
    CLOUDFLARED_BIN="$(ensure_cloudflared)"
    echo "Starting guest HTTPS tunnel..."
    : > "${DATA_DIR}/cloudflared.log"
    setsid nohup "$CLOUDFLARED_BIN" tunnel --no-autoupdate --url "$GUEST_LISTENER" >"${DATA_DIR}/cloudflared.log" 2>&1 < /dev/null &
    tunnel_pid=$!
    echo "$tunnel_pid" > "$TUNNEL_PID_FILE"

    for _ in $(seq 1 90); do
      KARAOKE_GUEST_URL="$(sed -nE 's#.*(https://[a-z0-9-]+\.trycloudflare\.com).*#\1#p' "${DATA_DIR}/cloudflared.log" | head -n 1 || true)"
      if [ -n "$KARAOKE_GUEST_URL" ] || ! kill -0 "$tunnel_pid" 2>/dev/null; then
        break
      fi
      sleep 0.5
    done
    if [ -z "${KARAOKE_GUEST_URL:-}" ]; then
      echo "The HTTPS tunnel did not start. See ${DATA_DIR}/cloudflared.log" >&2
      exit 1
    fi
    export KARAOKE_GUEST_URL
  fi

  echo "Starting Karaoke server (${KARAOKE_GUEST_URL})..."
  PORT="$PORT" HOST="$HOST" KARAOKE_GUEST_PORT="$GUEST_PORT" KARAOKE_GUEST_URL="$KARAOKE_GUEST_URL" \
    setsid nohup "$NODE_BIN" server.mjs >"${DATA_DIR}/server.log" 2>&1 < /dev/null &
  server_pid=$!
  echo "$server_pid" > "$SERVER_PID_FILE"

  online=0
  for _ in $(seq 1 90); do
    if ! kill -0 "$server_pid" 2>/dev/null; then break; fi
    if [ -n "$tunnel_pid" ] && ! kill -0 "$tunnel_pid" 2>/dev/null; then break; fi
    if is_fully_healthy; then
      online=1
      break
    fi
    sleep 0.5
  done
  if [ "$online" -ne 1 ]; then
    echo "Karaoke did not come online. See ${DATA_DIR}/server.log and ${DATA_DIR}/cloudflared.log" >&2
    exit 1
  fi
  trap - EXIT
fi

open_browser() {
  if [ "$(uname -s)" = "Darwin" ]; then
    open "$LOCAL_URL" >/dev/null 2>&1 &
    return 0
  fi
  for browser in google-chrome google-chrome-stable chromium chromium-browser floorp; do
    if command -v "$browser" >/dev/null 2>&1; then
      setsid nohup "$browser" --new-window "$LOCAL_URL" >/dev/null 2>&1 < /dev/null &
      return 0
    fi
  done
  if command -v flatpak >/dev/null 2>&1 && flatpak info one.ablaze.floorp >/dev/null 2>&1; then
    setsid nohup flatpak run one.ablaze.floorp --new-window "$LOCAL_URL" >/dev/null 2>&1 < /dev/null &
    return 0
  fi
  if command -v xdg-open >/dev/null 2>&1; then
    setsid nohup xdg-open "$LOCAL_URL" >/dev/null 2>&1 < /dev/null &
    return 0
  fi
  return 0
}

GUEST_URL="$(extract_json_field "$(get_guest_info)" url)"
open_browser
echo "Karaoke is running at: ${LOCAL_URL}"
if [ -n "$GUEST_URL" ]; then
  echo "Guest request page:    ${GUEST_URL}"
fi
echo "Restart: ./start.sh --restart  |  Stop: ./start.sh --stop"
