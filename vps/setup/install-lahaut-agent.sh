#!/usr/bin/env bash
#
# Installation / mise à jour LaHaut Agent sur le VPS Ubuntu.
#
# Usage (root) :
#   sudo bash /opt/setup/install-lahaut-agent.sh          # install complète
#   sudo bash /opt/setup/install-lahaut-agent.sh update   # sync deps + restart
#
set -euo pipefail

LAHAUT_DIR="/opt/lahaut-agent"
SETUP_DIR="/opt/setup"
MODE="${1:-install}"

log() { echo "▶ $*"; }
die() { echo "❌ $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Lance en root (sudo)."

# ── Env file ──────────────────────────────────────────────────────────────────
if [[ ! -f /etc/lahaut-agent.env && ! -f /etc/opencode.env ]]; then
  if [[ -f "${LAHAUT_DIR}/env.example" ]]; then
    log "Création /etc/lahaut-agent.env depuis env.example — ÉDITE LES CLÉS API."
    cp "${LAHAUT_DIR}/env.example" /etc/lahaut-agent.env
    chmod 600 /etc/lahaut-agent.env
  else
    die "/etc/lahaut-agent.env manquant. Copie vps/lahaut-agent/env.example puis remplis les clés."
  fi
fi

# ── User opencode ─────────────────────────────────────────────────────────────
if ! id -u opencode >/dev/null 2>&1; then
  log "Création user opencode..."
  adduser --disabled-password --gecos "" --home /home/opencode opencode
fi

# ── Paquets système (install only) ────────────────────────────────────────────
if [[ "$MODE" == "install" ]]; then
  log "Paquets système..."
  apt-get update -qq
  apt-get install -y -qq \
    ripgrep git ca-certificates curl unzip nginx \
    chromium-browser \
    libnss3 libatk-bridge2.0-0 libxss1 libasound2t64 libgbm1 libxshmfence1 \
    fonts-liberation \
    >/dev/null 2>&1 || apt-get install -y -qq ripgrep git curl unzip nginx chromium \
    libnss3 libgbm1 fonts-liberation >/dev/null 2>&1 || true
fi

# ── Bun ───────────────────────────────────────────────────────────────────────
if [[ ! -x /usr/local/bin/bun ]]; then
  if [[ ! -x /home/opencode/.bun/bin/bun ]]; then
    log "Installation Bun..."
    sudo -u opencode bash -c 'curl -fsSL https://bun.sh/install | bash'
  fi
  ln -sf /home/opencode/.bun/bin/bun /usr/local/bin/bun
fi

# ── OpenCode binaire ─────────────────────────────────────────────────────────
if [[ ! -x /usr/local/bin/opencode ]]; then
  log "Installation OpenCode..."
  sudo -u opencode bash -c 'curl -fsSL https://opencode.ai/install | bash'
  if [[ -x /home/opencode/.opencode/bin/opencode ]]; then
    ln -sf /home/opencode/.opencode/bin/opencode /usr/local/bin/opencode
  elif [[ -x /home/opencode/.local/bin/opencode ]]; then
    ln -sf /home/opencode/.local/bin/opencode /usr/local/bin/opencode
  fi
fi
log "opencode $(opencode --version 2>/dev/null || echo '?')"

# ── Workspace ─────────────────────────────────────────────────────────────────
[[ -d "$LAHAUT_DIR" ]] || die "${LAHAUT_DIR} absent — rsync vps/lahaut-agent d'abord."

mkdir -p "${LAHAUT_DIR}/data" "${LAHAUT_DIR}/config" "${LAHAUT_DIR}/cache"
chown -R opencode:opencode "$LAHAUT_DIR"

log "Dépendances Bun..."
sudo -u opencode -H bash -c "cd '${LAHAUT_DIR}' && /usr/local/bin/bun install"

log "Playwright Chromium..."
sudo -u opencode -H bash -c "cd '${LAHAUT_DIR}' && /usr/local/bin/bun x playwright install chromium" || true

# Fallback binaire système si Playwright échoue
if ! grep -q PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH /etc/lahaut-agent.env 2>/dev/null; then
  for chrome in /usr/bin/chromium-browser /usr/bin/chromium /snap/bin/chromium; do
    if [[ -x "$chrome" ]]; then
      echo "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=${chrome}" >> /etc/lahaut-agent.env
      break
    fi
  done
fi

# ── nginx (lahautagency.fr) ───────────────────────────────────────────────────
if [[ -f "${SETUP_DIR}/nginx-lahautagent.conf" ]]; then
  log "nginx lahautagency.fr..."
  cp "${SETUP_DIR}/nginx-lahautagent.conf" /etc/nginx/sites-available/lahautagency.fr
  ln -sf /etc/nginx/sites-available/lahautagency.fr /etc/nginx/sites-enabled/lahautagency.fr
  nginx -t
  systemctl reload nginx || systemctl restart nginx
fi

# ── systemd ───────────────────────────────────────────────────────────────────
log "Service systemd lahaut-agent..."
cp "${SETUP_DIR}/lahaut-agent.service" /etc/systemd/system/lahaut-agent.service

# Désactiver l'ancien service leadagent si présent
systemctl stop opencode.service opencode-telegram.service 2>/dev/null || true
systemctl disable opencode.service opencode-telegram.service 2>/dev/null || true

systemctl daemon-reload
systemctl enable lahaut-agent.service
systemctl restart lahaut-agent.service

sleep 2
if systemctl is-active --quiet lahaut-agent.service; then
  log "✅ lahaut-agent actif sur :4096"
  curl -sf http://127.0.0.1:4096/global/health && echo " — health OK" || echo " — health check pending"
else
  journalctl -u lahaut-agent.service -n 30 --no-pager
  die "Service lahaut-agent n'a pas démarré."
fi

log "Terminé. UI : https://lahautagency.fr — projet : ${LAHAUT_DIR} — agent : lahaut"
