#!/usr/bin/env bash
#
# LaHaut Agent — install / update on VPS Hostman (132.243.242.99)
#
# Architecture :
#   /opt/lahaut-agent     → clone OpenCode (binaire, NE PAS écraser)
#   /opt/lahaut-workspace → workspace agent (AGENTS.md, tools, skills)
#   /opt/setup            → nginx, UI inject, ce script
#
# Usage (root) :
#   sudo bash /opt/setup/install-lahaut-agent.sh
#   sudo bash /opt/setup/install-lahaut-agent.sh update
#
set -euo pipefail

OPENCODE_ROOT="/opt/lahaut-agent"
WORKSPACE="/opt/lahaut-workspace"
SETUP_DIR="/opt/setup"
OPENCODE_BIN="${OPENCODE_ROOT}/packages/opencode/dist/opencode-linux-x64/bin/opencode"
MODE="${1:-install}"

log() { echo "▶ $*"; }
die() { echo "❌ $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Lance en root (sudo)."
[[ -x "$OPENCODE_BIN" ]] || die "OpenCode introuvable : ${OPENCODE_BIN}"
[[ -d "$WORKSPACE" ]] || die "${WORKSPACE} absent — rsync vps/lahaut-agent d'abord."

# ── Env ───────────────────────────────────────────────────────────────────────
if [[ ! -f /etc/lahaut-agent.env && ! -f /etc/opencode.env ]]; then
  if [[ -f "${WORKSPACE}/env.example" ]]; then
    log "Création /etc/lahaut-agent.env depuis env.example"
    cp "${WORKSPACE}/env.example" /etc/lahaut-agent.env
    chmod 600 /etc/lahaut-agent.env
  else
    die "Aucun fichier env. Crée /etc/opencode.env ou /etc/lahaut-agent.env"
  fi
fi

# Complète lahaut-agent.env depuis opencode.env si besoin
if [[ -f /etc/opencode.env && -f /etc/lahaut-agent.env ]]; then
  grep -q DEEPSEEK_API_KEY /etc/lahaut-agent.env 2>/dev/null || \
    grep DEEPSEEK_API_KEY /etc/opencode.env >> /etc/lahaut-agent.env 2>/dev/null || true
  grep -q PAPPERS_API_KEY /etc/lahaut-agent.env 2>/dev/null || \
    grep PAPPERS_API_KEY /etc/opencode.env >> /etc/lahaut-agent.env 2>/dev/null || true
fi

# ── Paquets (install only) ────────────────────────────────────────────────────
if [[ "$MODE" == "install" ]]; then
  log "Paquets système..."
  apt-get update -qq
  apt-get install -y -qq ripgrep git curl unzip nginx \
    chromium-browser libnss3 libgbm1 fonts-liberation \
    >/dev/null 2>&1 || apt-get install -y -qq ripgrep git curl nginx chromium libgbm1 >/dev/null 2>&1 || true
fi

# ── Bun ───────────────────────────────────────────────────────────────────────
if [[ ! -x /usr/local/bin/bun ]]; then
  log "Installation Bun..."
  curl -fsSL https://bun.sh/install | bash
  ln -sf /root/.bun/bin/bun /usr/local/bin/bun 2>/dev/null || true
fi

# ── Workspace deps (tools custom) ─────────────────────────────────────────────
mkdir -p "${WORKSPACE}/data" "${WORKSPACE}/config" "${WORKSPACE}/cache"

log "Dépendances workspace (bun install)..."
cd "$WORKSPACE"
/usr/local/bin/bun install

log "Playwright Chromium..."
/usr/local/bin/bun x playwright install chromium || true

# Chromium système en fallback
ENV_FILE="/etc/lahaut-agent.env"
[[ -f "$ENV_FILE" ]] || ENV_FILE="/etc/opencode.env"
if [[ -f "$ENV_FILE" ]] && ! grep -q PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH "$ENV_FILE" 2>/dev/null; then
  for chrome in /usr/bin/chromium-browser /usr/bin/chromium /snap/bin/chromium; do
    if [[ -x "$chrome" ]]; then
      echo "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=${chrome}" >> "$ENV_FILE"
      break
    fi
  done
fi

# ── nginx (lahautagent.lahautagency.fr) ───────────────────────────────────────
if [[ -f "${SETUP_DIR}/nginx-lahautagent.conf" ]]; then
  log "nginx lahautagent.lahautagency.fr..."
  cp "${SETUP_DIR}/nginx-lahautagent.conf" /etc/nginx/sites-available/lahautagent.lahautagency.fr
  ln -sf /etc/nginx/sites-available/lahautagent.lahautagency.fr /etc/nginx/sites-enabled/lahautagent.lahautagency.fr
  nginx -t
  systemctl reload nginx || systemctl restart nginx
fi

# ── systemd ───────────────────────────────────────────────────────────────────
log "Service systemd lahaut-agent..."
cp "${SETUP_DIR}/lahaut-agent.service" /etc/systemd/system/lahaut-agent.service

# Stop manual opencode if running outside systemd
pkill -f "opencode web --hostname 127.0.0.1 --port 4096" 2>/dev/null || true
pkill -f "opencode serve --hostname 127.0.0.1 --port 4096" 2>/dev/null || true
sleep 1

systemctl daemon-reload
systemctl enable lahaut-agent.service
systemctl restart lahaut-agent.service

sleep 3
if systemctl is-active --quiet lahaut-agent.service; then
  log "✅ lahaut-agent actif"
  systemctl status lahaut-agent.service --no-pager -l | head -12
else
  journalctl -u lahaut-agent.service -n 40 --no-pager
  die "Service lahaut-agent n'a pas démarré."
fi

log "Terminé."
log "  UI      : https://lahautagent.lahautagency.fr"
log "  Projet  : ${WORKSPACE}"
log "  Agent   : lahaut"
