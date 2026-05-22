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

rebuild_opencode_if_needed() {
  [[ -d "$OPENCODE_ROOT/.git" ]] || return 0
  cd "$OPENCODE_ROOT"
  local head_bin="packages/opencode/dist/opencode-linux-x64/bin/opencode"
  local need=0
  if [[ ! -x "$head_bin" ]]; then
    need=1
  else
    local commit_ts bin_ts
    commit_ts="$(git log -1 --format=%ct HEAD)"
    bin_ts="$(stat -c %Y "$head_bin" 2>/dev/null || echo 0)"
    (( commit_ts > bin_ts )) && need=1
  fi
  if (( need == 0 )); then
    log "Binaire OpenCode à jour — skip build"
    return 0
  fi
  log "Build OpenCode depuis source (UI LaHaut native)..."
  export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}"
  cd "$OPENCODE_ROOT/packages/opencode"
  /usr/local/bin/bun run build
  [[ -x "$OPENCODE_BIN" ]] || die "Build OpenCode échoué"
}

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

# ── Config OpenCode globale (agent lahaut par défaut) ─────────────────────────
log "Config globale OpenCode..."
mkdir -p /root/.config/opencode/agents
cp -f "${WORKSPACE}/opencode.json" /root/.config/opencode/opencode.json
cp -f "${WORKSPACE}/.opencode/agents/"*.md /root/.config/opencode/agents/
cp -f "${WORKSPACE}/AGENTS.md" /root/.config/opencode/AGENTS.md 2>/dev/null || true

# ── Rebuild OpenCode source (home LaHaut native) ─────────────────────────────
rebuild_opencode_if_needed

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

# ── PM2 openleads (OpenCode — seul gestionnaire de process) ───────────────────
log "PM2 openleads (OpenCode serve)..."
systemctl stop lahaut-agent.service 2>/dev/null || true
systemctl disable lahaut-agent.service 2>/dev/null || true

if command -v pm2 >/dev/null; then
  pm2 delete openleads 2>/dev/null || true
  sleep 2
  set -a
  [[ -f /etc/opencode.env ]] && source /etc/opencode.env
  [[ -f /etc/lahaut-agent.env ]] && source /etc/lahaut-agent.env
  set +a
  pm2 start "${SETUP_DIR}/pm2-openleads.ecosystem.json" --update-env
  pm2 save
  sleep 3
  pm2 list | grep openleads || die "PM2 openleads absent"
else
  die "PM2 requis — apt install -g pm2 ou npm i -g pm2"
fi

sleep 3
HTTP_CODE="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4096/ 2>/dev/null || echo 000)"
if [[ "$HTTP_CODE" == "200" || "$HTTP_CODE" == "302" || "$HTTP_CODE" == "401" ]]; then
  log "✅ OpenCode répond sur :4096 (HTTP ${HTTP_CODE})"
elif curl -sf -o /dev/null http://127.0.0.1:4096/global/health 2>/dev/null; then
  log "✅ OpenCode health OK"
else
  pm2 logs openleads --lines 20 --nostream
  die "OpenCode ne répond pas sur :4096 (dernier code: ${HTTP_CODE})"
fi

log "Terminé."
log "  UI      : https://lahautagent.lahautagency.fr"
log "  Projet  : ${WORKSPACE}"
log "  Agent   : lahaut"
