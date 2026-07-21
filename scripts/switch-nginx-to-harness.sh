#!/usr/bin/env bash
# Bascule nginx (lahautagent.lahautagency.fr) de lahaut-agent (OpenCode,
# 127.0.0.1:4096) vers lahaut-harness (127.0.0.1:4098) — RÉVERSIBLE :
#   - sauvegarde horodatée du fichier nginx AVANT modification
#   - lahaut-agent (systemd) n'est ni arrêté ni désactivé : rollback instantané
#     en ré-exécutant switch-nginx-to-harness.sh --rollback
#   - seule la ligne `proxy_pass http://127.0.0.1:4096/;` du bloc `location ^~
#     /api/` est modifiée ; le reste du vhost (webhook Telegram, agent-tasks,
#     agent-memory, mac/status, mobile/status, artifacts...) est inchangé.
#
# NE PAS exécuter avant d'avoir confirmé :
#   1. /etc/lahaut-harness.env a un ANTHROPIC_API_KEY réel (pas le proxy DEEPKEY)
#   2. Un vrai prompt via curl (POST /session puis /session/:id/message) répond
#      normalement (pas de "ANTHROPIC_API_KEY manquant", pas de timeout)
#   3. Un appel outil (ex: save_lead) fonctionne de bout en bout
#
# Usage:
#   ./scripts/switch-nginx-to-harness.sh              # bascule vers 4098
#   ./scripts/switch-nginx-to-harness.sh --rollback    # revient à 4096

set -euo pipefail
HOST="${VPS_HOST:-46.225.149.251}"
SSH_USER="${VPS_USER:-root}"
SSH_TARGET="${SSH_USER}@${HOST}"
SSH_KEY="${VPS_SSH_KEY:-$HOME/.ssh/codex_lahaut_vps}"
REMOTE_CONF="/etc/nginx/sites-available/lahautagent.lahautagency.fr"

ssh_remote() {
  if [[ -f "$SSH_KEY" ]]; then
    ssh -i "$SSH_KEY" -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes "$SSH_TARGET" "$@"
    return
  fi
  ssh -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new "$SSH_TARGET" "$@"
}

MODE="switch"
if [[ "${1:-}" == "--rollback" ]]; then MODE="rollback"; fi

if [[ "$MODE" == "rollback" ]]; then
  echo "→ Rollback : ${REMOTE_CONF} → 127.0.0.1:4096 (lahaut-agent)"
  ssh_remote "sed -i 's#proxy_pass http://127.0.0.1:4098/;#proxy_pass http://127.0.0.1:4096/;#' '${REMOTE_CONF}' && nginx -t && systemctl reload nginx"
  echo "✅ Rollback effectué — lahautagent.lahautagency.fr sert à nouveau via lahaut-agent (OpenCode, 4096)."
  exit 0
fi

echo "→ Vérifications pré-bascule..."
KEY_SET=$(ssh_remote "grep -c '^ANTHROPIC_API_KEY=.\\+' /etc/lahaut-harness.env || true")
if [[ "${KEY_SET:-0}" -eq 0 ]]; then
  echo "❌ ANTHROPIC_API_KEY absent/vide dans /etc/lahaut-harness.env sur le VPS — bascule annulée."
  echo "   Complète-le d'abord (clé Anthropic réelle, pas le proxy DEEPKEY), puis relance ce script."
  exit 1
fi

if ! ssh_remote "curl -sf http://127.0.0.1:4098/global/health >/dev/null"; then
  echo "❌ lahaut-harness (127.0.0.1:4098) ne répond pas — bascule annulée."
  exit 1
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
echo "→ Backup ${REMOTE_CONF} → ${REMOTE_CONF}.bak-harness-switch-${STAMP}"
ssh_remote "cp '${REMOTE_CONF}' '${REMOTE_CONF}.bak-harness-switch-${STAMP}'"

echo "→ Bascule /api/ → 127.0.0.1:4098 (lahaut-harness)..."
ssh_remote "sed -i 's#proxy_pass http://127.0.0.1:4096/;#proxy_pass http://127.0.0.1:4098/;#' '${REMOTE_CONF}' && nginx -t && systemctl reload nginx"

echo ""
echo "✅ lahautagent.lahautagency.fr sert désormais /api/ via lahaut-harness (127.0.0.1:4098)."
echo "   lahaut-agent (OpenCode, 4096) reste actif en secours — rollback immédiat :"
echo "   ./scripts/switch-nginx-to-harness.sh --rollback"
