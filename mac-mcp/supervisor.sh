#!/bin/zsh
# supervisor.sh — garde en vie le bridge Mac + le tunnel SSH reverse vers le VPS.
# Lancé par le LaunchAgent com.lahaut.bridge (via `zsh -lc` → PATH complet).
#
#   Mac 127.0.0.1:PORT  ← bridge.mjs (API outils + proxy résidentiel)
#        │
#        └── tunnel SSH reverse ──►  VPS 127.0.0.1:PORT  (l'agent LaHaut tape là)
#
# `caffeinate` empêche la veille tant que le tunnel tourne → toujours joignable.
set -u

BRIDGE_DIR="${BRIDGE_DIR:-$HOME/lahaut-bridge}"
BRIDGE_PORT="${BRIDGE_PORT:-19998}"
VPS_HOST="${VPS_HOST:-46.225.149.251}"
VPS_USER="${VPS_USER:-root}"
VPS_KEY="${VPS_KEY:-$HOME/.ssh/codex_lahaut_vps}"
LOG_DIR="$BRIDGE_DIR/logs"
TOKEN_FILE="$BRIDGE_DIR/token"

# node est souvent installé via nvm (chargé seulement dans .zshrc interactif) ;
# launchd tourne dans un env propre → on utilise le chemin absolu bake par l'install.
NODE_BIN="${NODE_BIN:-$(command -v node 2>/dev/null || echo node)}"
NODE_DIR="$(dirname "$NODE_BIN" 2>/dev/null || echo /usr/local/bin)"
export PATH="$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

mkdir -p "$LOG_DIR"

# ── Token partagé Mac↔VPS ────────────────────────────────────────────────────
if [[ ! -s "$TOKEN_FILE" ]]; then
  # openssl dispo partout sur macOS ; fallback /dev/urandom
  (openssl rand -hex 24 2>/dev/null || head -c 24 /dev/urandom | xxd -p | tr -d '\n') > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
fi
export BRIDGE_TOKEN_FILE="$TOKEN_FILE"

log() { echo "$(date '+%F %T') [supervisor] $*"; }

# ── Bridge : redémarre s'il ne répond pas au health ──────────────────────────
ensure_bridge() {
  if curl -s --max-time 4 "http://127.0.0.1:${BRIDGE_PORT}/health" >/dev/null 2>&1; then
    return 0
  fi
  log "bridge KO → (re)démarrage"
  pkill -f "bridge.mjs" 2>/dev/null
  sleep 1
  BRIDGE_PORT="$BRIDGE_PORT" BRIDGE_TOKEN_FILE="$TOKEN_FILE" \
    nohup "$NODE_BIN" "$BRIDGE_DIR/bridge.mjs" >>"$LOG_DIR/bridge.log" 2>&1 &
}

# ── Tunnel reverse : relance s'il n'y a pas de ssh -R actif vers le VPS ───────
TUNNEL_TAG="ssh -N -T .*-R ${BRIDGE_PORT}:127.0.0.1:${BRIDGE_PORT} ${VPS_USER}@${VPS_HOST}"
ensure_tunnel() {
  if pgrep -f "$TUNNEL_TAG" >/dev/null 2>&1; then
    return 0
  fi
  log "tunnel absent → ouverture reverse SSH → $VPS_USER@$VPS_HOST"
  # caffeinate -is : empêche la veille idle+système (secteur) tant que le tunnel vit.
  nohup caffeinate -is ssh -N -T \
    -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=20 \
    -o ServerAliveCountMax=3 \
    -o StrictHostKeyChecking=accept-new \
    -o BatchMode=yes \
    -i "$VPS_KEY" \
    -R "${BRIDGE_PORT}:127.0.0.1:${BRIDGE_PORT}" \
    "${VPS_USER}@${VPS_HOST}" >>"$LOG_DIR/tunnel.log" 2>&1 &
  sleep 2
}

log "supervisor démarré (port=$BRIDGE_PORT vps=$VPS_USER@$VPS_HOST)"

# ── Watchdog : surveille bridge ET tunnel indépendamment, toutes les 15s ─────
while true; do
  ensure_bridge
  ensure_tunnel
  sleep 15
done
