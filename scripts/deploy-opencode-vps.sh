#!/usr/bin/env bash
# Déploie LaHaut Agent sur le VPS Hostman.
#
# Usage:
#   ./scripts/deploy-opencode-vps.sh
#
# VPS : 132.243.242.99 — UI : https://lahautagent.lahautagency.fr
# Workspace : /opt/lahaut-workspace

set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${VPS_HOST:-132.243.242.99}"
SSH_USER="${VPS_USER:-root}"
SSH_TARGET="${SSH_USER}@${HOST}"
WORKSPACE="/opt/lahaut-workspace"
SSH_KEY="${VPS_SSH_KEY:-$HOME/.ssh/codex_lahaut_vps}"

RSYNC_SSH="ssh -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new"
if [[ -f "$SSH_KEY" ]]; then
  RSYNC_SSH="ssh -i ${SSH_KEY} -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes"
fi

echo "→ VPS ${SSH_TARGET} (workspace ${WORKSPACE})"

echo "→ Sync workspace agent..."
rsync -avz -e "$RSYNC_SSH" \
  --exclude node_modules --exclude data --exclude config --exclude cache --exclude .env \
  --exclude 'codex_lahaut_vps*' \
  "${ROOT}/vps/lahaut-agent/" "${SSH_TARGET}:${WORKSPACE}/"

echo "→ Sync setup..."
rsync -avz -e "$RSYNC_SSH" \
  "${ROOT}/vps/setup/" "${SSH_TARGET}:/opt/setup/"

echo "→ Logo"
rsync -avz -e "$RSYNC_SSH" \
  "${ROOT}/public/lahaut-agent-logo.png" "${SSH_TARGET}:/opt/setup/lahaut-agent-logo.png"

echo "→ Install / update"
ssh -i "$SSH_KEY" -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes \
  "$SSH_TARGET" "bash /opt/setup/install-lahaut-agent.sh update"

echo ""
echo "✅ Déployé — https://lahautagent.lahautagency.fr"
echo ""
echo "SSH (clé, pas mot de passe) :"
echo "  ssh -i ~/.ssh/codex_lahaut_vps root@132.243.242.99"
echo ""
echo "Dans l'UI : projet /opt/lahaut-workspace — agent lahaut"
