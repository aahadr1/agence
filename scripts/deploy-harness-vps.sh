#!/usr/bin/env bash
# Déploie lahaut-harness sur le VPS Hetzner, en PARALLÈLE de lahaut-agent
# (OpenCode) — nouveau port 4098, service systemd séparé, AUCUNE modification
# de nginx ni du service lahaut-agent existant (127.0.0.1:4096) ici. La
# bascule nginx est un script séparé volontairement manuel
# (switch-nginx-to-harness.sh), à ne lancer qu'après acceptation en shadow.
#
# Usage:
#   ./scripts/deploy-harness-vps.sh

set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${VPS_HOST:-46.225.149.251}"
SSH_USER="${VPS_USER:-root}"
SSH_TARGET="${SSH_USER}@${HOST}"
REMOTE_DIR="/opt/lahaut-harness"
SSH_KEY="${VPS_SSH_KEY:-$HOME/.ssh/codex_lahaut_vps}"

RSYNC_SSH="ssh -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new"
if [[ -f "$SSH_KEY" ]]; then
  RSYNC_SSH="ssh -i ${SSH_KEY} -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes"
fi

ssh_remote() {
  if [[ -f "$SSH_KEY" ]]; then
    ssh -i "$SSH_KEY" -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new -o IdentitiesOnly=yes "$SSH_TARGET" "$@"
    return
  fi
  ssh -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new "$SSH_TARGET" "$@"
}

echo "→ VPS ${SSH_TARGET} (${REMOTE_DIR}, port 4098 — lahaut-agent/4096 non touché)"

ssh_remote "mkdir -p '${REMOTE_DIR}'"

echo "→ Sync harness source..."
rsync -avz -e "$RSYNC_SSH" \
  --exclude node_modules --exclude .env \
  "${ROOT}/vps/lahaut-harness/" "${SSH_TARGET}:${REMOTE_DIR}/"

echo "→ Install deps (bun) sur le VPS..."
ssh_remote "cd '${REMOTE_DIR}' && bun install --production"

echo "→ Install systemd unit..."
ssh_remote "cp '${REMOTE_DIR}/systemd/lahaut-harness.service' /etc/systemd/system/lahaut-harness.service && systemctl daemon-reload"

if ssh_remote "test -f /etc/lahaut-harness.env"; then
  echo "→ /etc/lahaut-harness.env déjà présent : import des accès d'infrastructure manquants."
  # The harness is now the live agent, but the original OpenCode service still
  # owns the established browser-worker/Mac bridge configuration.  A harness
  # env file created before that migration can therefore be valid enough to
  # start while silently losing access to both remote capabilities.  Only fill
  # blank values: explicit harness configuration remains authoritative.
  ssh_remote "python3 - <<'PY'
from pathlib import Path

legacy = Path('/etc/lahaut-agent.env')
target = Path('/etc/lahaut-harness.env')
keys = ('BROWSER_WORKER_URL', 'BROWSER_WORKER_TOKEN', 'MAC_BRIDGE_URL', 'MAC_BRIDGE_TOKEN')

def parse(path):
    values = {}
    if path.exists():
        for line in path.read_text().splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                key, value = line.split('=', 1)
                values[key] = value
    return values

source = parse(legacy)
current = parse(target)
changed = []
lines = target.read_text().splitlines()
for key in keys:
    if current.get(key, '').strip() or not source.get(key, '').strip():
        continue
    for index, line in enumerate(lines):
        if line.startswith(key + '='):
            lines[index] = key + '=' + source[key]
            break
    else:
        lines.append(key + '=' + source[key])
    changed.append(key)

if changed:
    target.write_text('\n'.join(lines) + '\n')
    print('imported ' + ', '.join(changed))
else:
    print('infrastructure configuration already complete')
PY"
else
  echo "→ /etc/lahaut-harness.env absent : copie de env.example (à compléter, notamment ANTHROPIC_API_KEY)."
  ssh_remote "cp '${REMOTE_DIR}/env.example' /etc/lahaut-harness.env && chmod 600 /etc/lahaut-harness.env"
fi

echo "→ (Re)start lahaut-harness (127.0.0.1:4098 uniquement, pas exposé publiquement)..."
ssh_remote "systemctl enable lahaut-harness >/dev/null 2>&1 || true; systemctl restart lahaut-harness"

sleep 2
echo "→ Health check..."
ssh_remote "curl -sf http://127.0.0.1:4098/global/health && echo" || echo "⚠️  health check a échoué — voir: journalctl -u lahaut-harness -n 100 --no-pager"

echo ""
echo "✅ lahaut-harness déployé sur ${HOST}:4098 (interne, lahaut-agent/4096 inchangé)"
echo ""
echo "Prochaines étapes :"
echo "  1. Vérifier /etc/lahaut-harness.env sur le VPS (ANTHROPIC_API_KEY [+ ANTHROPIC_BASE_URL si gateway] renseigné et crédité)."
echo "  2. Tester en direct : curl -X POST http://127.0.0.1:4098/session -d '{\"agent\":\"lahaut\"}' puis POST .../message"
echo "  3. Une fois satisfait : ./scripts/switch-nginx-to-harness.sh (réversible, garde lahaut-agent en secours)"
