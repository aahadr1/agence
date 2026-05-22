#!/usr/bin/env bash
# Déploie LaHaut Agent sur le VPS (config + setup + install).
#
# Usage:
#   export VPS_HOST=root@46.225.149.251   # ou deploy@… si clé configurée
#   ./scripts/deploy-opencode-vps.sh
#
# Alternative sans SSH local : push sur main → GitHub Action deploy-lahaut-agent.

set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${VPS_HOST:-root@46.225.149.251}"
LAHAUT_DIR="/opt/lahaut-agent"
SSH_KEY="${VPS_SSH_KEY:-$HOME/.ssh/codex_lahaut_vps}"
SSH_OPTS=(-o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new)
if [[ -f "$SSH_KEY" ]]; then
  SSH_OPTS+=(-i "$SSH_KEY")
fi

echo "→ Sync workspace → ${HOST}:${LAHAUT_DIR}/"
rsync -avz "${SSH_OPTS[@]}" \
  --exclude node_modules --exclude data --exclude config --exclude cache --exclude .env \
  "${ROOT}/vps/lahaut-agent/" "${HOST}:${LAHAUT_DIR}/"

echo "→ Sync setup → ${HOST}:/opt/setup/"
rsync -avz "${SSH_OPTS[@]}" --delete \
  "${ROOT}/vps/setup/" "${HOST}:/opt/setup/"

echo "→ Logo"
rsync -avz "${SSH_OPTS[@]}" \
  "${ROOT}/public/lahaut-agent-logo.png" "${HOST}:/opt/setup/lahaut-agent-logo.png"

echo "→ Install / update on VPS"
ssh "${SSH_OPTS[@]}" "$HOST" "sudo bash /opt/setup/install-lahaut-agent.sh update"

echo ""
echo "✅ LaHaut Agent déployé — https://lahautagency.fr — agent: lahaut"
