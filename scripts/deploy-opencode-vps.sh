#!/usr/bin/env bash
# Déploie LaHaut Agent sur le VPS Hetzner.
#
# Usage:
#   ./scripts/deploy-opencode-vps.sh
#
# VPS : 46.225.149.251 — UI : https://lahautagent.lahautagency.fr
# Workspace : /opt/lahaut-workspace

set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${VPS_HOST:-46.225.149.251}"
SSH_USER="${VPS_USER:-root}"
SSH_TARGET="${SSH_USER}@${HOST}"
WORKSPACE="/opt/lahaut-workspace"
SSH_KEY="${VPS_SSH_KEY:-$HOME/.ssh/codex_lahaut_vps}"
DEPLOY_STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OPENCODE_BACKUP_DIR="${WORKSPACE}/data/deploy-backups/${DEPLOY_STAMP}/opencode"

RSYNC_SSH="ssh -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new"
if [[ -f "$SSH_KEY" ]]; then
  RSYNC_SSH="ssh -i ${SSH_KEY} -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes"
fi

ssh_remote() {
  if [[ -f "$SSH_KEY" ]]; then
    ssh -i "$SSH_KEY" -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes \
      "$SSH_TARGET" "$@"
    return
  fi
  ssh -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new "$SSH_TARGET" "$@"
}

echo "→ VPS ${SSH_TARGET} (workspace ${WORKSPACE})"

echo "→ Sync workspace agent..."
rsync -avz -e "$RSYNC_SSH" \
  --exclude node_modules --exclude data --exclude config --exclude cache --exclude .env \
  --exclude .opencode \
  --exclude 'codex_lahaut_vps*' \
  "${ROOT}/vps/lahaut-agent/" "${SSH_TARGET}:${WORKSPACE}/"

# `.opencode` est du code exécutable, pas de la donnée mutable : le VPS doit en
# être un miroir EXACT du dépôt. Avant ce sync ciblé, rsync sans --delete
# laissait des tools supprimés chargés en production (prospect_run, rotate_ip,
# web_research...), parfois pendant des mois. Les suppressions restent
# récupérables dans data/deploy-backups, un dossier volontairement exclu du
# déploiement général.
echo "→ Sync runtime OpenCode exact (backup ${OPENCODE_BACKUP_DIR})..."
ssh_remote "mkdir -p '${OPENCODE_BACKUP_DIR}' '${WORKSPACE}/.opencode'"
rsync -avz -e "$RSYNC_SSH" \
  --delete-after --backup --backup-dir="$OPENCODE_BACKUP_DIR" \
  --exclude node_modules \
  "${ROOT}/vps/lahaut-agent/.opencode/" "${SSH_TARGET}:${WORKSPACE}/.opencode/"

# lahaut-harness (Claude Agent SDK) discovers skills from .claude/skills/ —
# a fixed convention path, not configurable — while the durable source of
# truth stays .opencode/skills/ (same content OpenCode itself reads). Kept
# in sync here so a skill edit only has to happen in one place.
echo "→ Sync skills (.opencode/skills → .claude/skills, pour lahaut-harness)..."
ssh_remote "mkdir -p '${WORKSPACE}/.claude/skills'"
rsync -avz --delete -e "$RSYNC_SSH" \
  "${ROOT}/vps/lahaut-agent/.opencode/skills/" "${SSH_TARGET}:${WORKSPACE}/.claude/skills/"

echo "→ Sync setup..."
# pm2-openleads.ecosystem.json excluded: the live VPS copy carries
# TELEGRAM_BOT_TOKEN/TELEGRAM_ALLOWED_USER_IDS baked directly into its env
# block (the openleads-telegram app has no EnvironmentFile= like the
# systemd services do, so pm2's own autorestart needs them right there —
# relying on shell-inherited env at `pm2 start` time silently breaks on the
# next crash/autorestart). The repo copy intentionally has empty
# placeholders; syncing it here would blindly overwrite a working secret
# and crash-loop the bot (this exact incident happened 2026-07-21).
rsync -avz -e "$RSYNC_SSH" \
  --exclude pm2-openleads.ecosystem.json \
  "${ROOT}/vps/setup/" "${SSH_TARGET}:/opt/setup/"

echo "→ Stage browser worker..."
rsync -avz -e "$RSYNC_SSH" \
  "${ROOT}/vps/browser-worker/" "${SSH_TARGET}:/opt/setup/browser-worker/"

echo "→ Logo"
rsync -avz -e "$RSYNC_SSH" \
  "${ROOT}/public/lahaut-agent-logo.png" "${SSH_TARGET}:/opt/setup/lahaut-agent-logo.png"

echo "→ Install / update"
ssh_remote "bash /opt/setup/install-lahaut-agent.sh update"

# Le worker Chrome/mobile vit sur un second VPS. Sa source est synchronisée
# d'abord dans le workspace LaHaut ci-dessus, puis relayée avec la clé privée
# déjà présente sur le VPS LaHaut. Cela évite une copie de production non
# versionnée et garantit que `_browser.ts`, `_bridge.ts` et le worker avancent
# toujours ensemble.
echo "→ Deploy browser worker mobile..."
ssh_remote "bash /opt/setup/browser-worker/deploy-from-lahaut.sh"

echo ""
echo "✅ Déployé — https://lahautagent.lahautagency.fr"
echo ""
echo "SSH (clé, pas mot de passe) :"
echo "  ssh -i ~/.ssh/codex_lahaut_vps root@46.225.149.251"
echo ""
echo "Dans l'UI : projet /opt/lahaut-workspace — agent lahaut"
