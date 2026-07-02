#!/usr/bin/env bash
##
## Déploie l'UI v2 LaHaut Agent sur le VPS Hetzner.
##   ./deploy.sh
## Prérequis : clé SSH ~/.ssh/codex_lahaut_vps autorisée sur root@46.225.149.251
##
set -euo pipefail

VPS="root@46.225.149.251"
KEY="$HOME/.ssh/codex_lahaut_vps"
SRC="$(cd "$(dirname "$0")" && pwd)"
SSH=(ssh -i "$KEY" -o BatchMode=yes "$VPS")

echo "── Upload des fichiers UI…"
scp -i "$KEY" -o BatchMode=yes "$SRC/index.html" "$SRC/app.css" "$SRC/app.js" "$VPS:/tmp/lahaut-ui-staging/" 2>/dev/null || {
  "${SSH[@]}" 'mkdir -p /tmp/lahaut-ui-staging'
  scp -i "$KEY" -o BatchMode=yes "$SRC/index.html" "$SRC/app.css" "$SRC/app.js" "$VPS:/tmp/lahaut-ui-staging/"
}
scp -i "$KEY" -o BatchMode=yes "$SRC/nginx-lahautagent.conf.tpl" "$VPS:/tmp/lahaut-ui-staging/"

echo "── Installation côté serveur…"
"${SSH[@]}" 'bash -s' <<'REMOTE'
set -euo pipefail
TS=$(date +%Y%m%d-%H%M%S)
BK="/root/lahaut-backups/$TS"
mkdir -p "$BK"

# 1. backup config nginx + ancienne UI
SITE=$(grep -rl "lahautagent.lahautagency.fr" /etc/nginx/sites-available | head -1)
[ -n "$SITE" ] || { echo "site nginx introuvable" >&2; exit 1; }
cp "$SITE" "$BK/nginx-site.conf"
[ -d /opt/lahaut-ui ] && cp -r /opt/lahaut-ui "$BK/lahaut-ui" || true

# 2. fichiers UI
mkdir -p /opt/lahaut-ui
cp /tmp/lahaut-ui-staging/index.html /tmp/lahaut-ui-staging/app.css /tmp/lahaut-ui-staging/app.js /opt/lahaut-ui/
chmod 644 /opt/lahaut-ui/*

# 3. htpasswd (mêmes identifiants que l'auth OpenCode actuelle)
source /etc/opencode.env
HASH=$(openssl passwd -apr1 "$OPENCODE_SERVER_PASSWORD")
printf '%s:%s\n' "$OPENCODE_SERVER_USERNAME" "$HASH" > /etc/nginx/.htpasswd-lahaut-ui
chmod 640 /etc/nginx/.htpasswd-lahaut-ui
chown root:www-data /etc/nginx/.htpasswd-lahaut-ui 2>/dev/null || true

# 4. config nginx (injecte l'auth backend + token bridge Mac)
AUTHB64=$(printf '%s:%s' "$OPENCODE_SERVER_USERNAME" "$OPENCODE_SERVER_PASSWORD" | base64 -w0)
MACTOKEN=$(grep -oE '^MAC_BRIDGE_TOKEN=.*' /etc/lahaut-agent.env 2>/dev/null | head -1 | cut -d= -f2-)
sed -e "s|__AUTHB64__|$AUTHB64|" -e "s|__MACTOKEN__|${MACTOKEN}|" \
  /tmp/lahaut-ui-staging/nginx-lahautagent.conf.tpl > "$SITE"

nginx -t
systemctl reload nginx
echo "OK — backup dans $BK"
REMOTE

echo "── Déployé. https://lahautagent.lahautagency.fr"
