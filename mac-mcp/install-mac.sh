#!/bin/zsh
# install-mac.sh — installe le bridge LaHaut sur CE Mac + le LaunchAgent qui le
# garde en vie et maintient le tunnel reverse vers le VPS.
#
#   ./install-mac.sh            # install / réinstall (idempotent)
#   ./install-mac.sh uninstall  # retire le LaunchAgent
set -eu

LABEL="com.lahaut.bridge"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
DEST_DIR="$HOME/lahaut-bridge"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
TOKEN_FILE="$DEST_DIR/token"
BRIDGE_PORT="${BRIDGE_PORT:-19998}"
VPS_HOST="${VPS_HOST:-46.225.149.251}"
VPS_USER="${VPS_USER:-root}"
VPS_KEY="${VPS_KEY:-$HOME/.ssh/codex_lahaut_vps}"

uninstall() {
  launchctl unload "$PLIST" 2>/dev/null || true
  launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
  rm -f "$PLIST"
  pkill -f "bridge.mjs" 2>/dev/null || true
  pkill -f "supervisor.sh" 2>/dev/null || true
  echo "✅ désinstallé (le token est conservé dans $TOKEN_FILE)"
  exit 0
}
[[ "${1:-}" == "uninstall" ]] && uninstall

NODE_BIN="$(command -v node || true)"
[[ -z "$NODE_BIN" ]] && { echo "❌ node introuvable dans le PATH"; exit 1; }

echo "→ installation dans $DEST_DIR"
mkdir -p "$DEST_DIR/logs"
cp "$SRC_DIR/bridge.mjs" "$DEST_DIR/bridge.mjs"
cp "$SRC_DIR/supervisor.sh" "$DEST_DIR/supervisor.sh"
[[ -f "$SRC_DIR/scraper.mjs" ]] && cp "$SRC_DIR/scraper.mjs" "$DEST_DIR/scraper.mjs"
chmod +x "$DEST_DIR/supervisor.sh"

# Moteur de scraping résidentiel : playwright-core (pilote le Google Chrome installé).
if [[ ! -d "$DEST_DIR/node_modules/playwright-core" ]]; then
  echo "→ installation de playwright-core (scraper résidentiel)…"
  ( cd "$DEST_DIR" && npm i playwright-core@1.58.2 --no-audit --no-fund >/dev/null 2>&1 ) \
    && echo "  ✓ playwright-core installé" \
    || echo "  ⚠ échec npm i playwright-core (le /scrape ne marchera pas tant que ce n'est pas installé)"
fi
[[ -d "/Applications/Google Chrome.app" ]] || echo "  ⚠ Google Chrome non détecté — requis en repli si CloakBrowser est absent"

# CloakBrowser : Chromium stealth (patches C++ canvas/WebGL/WebDriver/fingerprint)
# — passe les tests anti-bot (validé contre bot.sannysoft.com + Instagram réel).
# Moteur PRIORITAIRE pour les sites à forte protection (réseaux sociaux, Malt,
# LeBonCoin, Doctolib…) ; le scraper retombe sur le vrai Chrome si absent.
if [[ ! -d "$DEST_DIR/node_modules/cloakbrowser" ]]; then
  echo "→ installation de cloakbrowser (Chromium stealth)…"
  ( cd "$DEST_DIR" && npm i cloakbrowser@latest --no-audit --no-fund >/dev/null 2>&1 ) \
    && echo "  ✓ cloakbrowser installé (binaire stealth téléchargé au 1er lancement, ~200Mo, cache ~/.cloakbrowser/)" \
    || echo "  ⚠ échec npm i cloakbrowser (repli automatique sur le vrai Chrome, moins furtif)"
fi

# Token partagé Mac↔VPS
if [[ ! -s "$TOKEN_FILE" ]]; then
  (openssl rand -hex 24 2>/dev/null || head -c 24 /dev/urandom | xxd -p | tr -d '\n') > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
  echo "→ token généré"
fi

# Le token du bridge est généré et conservé sur le Mac : c'est donc cette
# machine qui doit mettre à jour les runtimes agent. Sans cette synchronisation,
# un token régénéré (ou un nouveau harness) laisse le tunnel bien connecté mais
# toutes les requêtes rejetées en 401, ce qui ressemble à un "Mac injoignable".
sync_token_to_vps() {
  local remote_script
  remote_script='import sys
from pathlib import Path

token = sys.stdin.read().strip()
if not token:
    raise SystemExit("empty bridge token")

for filename in ("/etc/lahaut-agent.env", "/etc/lahaut-harness.env"):
    path = Path(filename)
    if not path.exists():
        continue
    lines = path.read_text().splitlines()
    for i, line in enumerate(lines):
        if line.startswith("MAC_BRIDGE_TOKEN="):
            lines[i] = "MAC_BRIDGE_TOKEN=" + token
            break
    else:
        lines.append("MAC_BRIDGE_TOKEN=" + token)
    path.write_text("\n".join(lines) + "\n")
    path.chmod(0o600)
'

  if cat "$TOKEN_FILE" | ssh -i "$VPS_KEY" -o BatchMode=yes -o ConnectTimeout=15 \
      -o StrictHostKeyChecking=accept-new "$VPS_USER@$VPS_HOST" \
      "python3 -c '$remote_script'"; then
    echo "→ token bridge synchronisé sur le VPS (${VPS_HOST})"
    ssh -i "$VPS_KEY" -o BatchMode=yes -o ConnectTimeout=15 \
      -o StrictHostKeyChecking=accept-new "$VPS_USER@$VPS_HOST" \
      "systemctl try-restart lahaut-harness.service" \
      || echo "  ⚠ token synchronisé, mais redémarrage des runtimes à vérifier"
  else
    echo "  ⚠ impossible de synchroniser le token sur le VPS ; copie-le manuellement dans MAC_BRIDGE_TOKEN"
  fi
}

sync_token_to_vps

# LaunchAgent : lance supervisor.sh via un login shell (PATH complet).
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-lc</string>
    <string>exec "$DEST_DIR/supervisor.sh"</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>BRIDGE_DIR</key><string>${DEST_DIR}</string>
    <key>BRIDGE_PORT</key><string>${BRIDGE_PORT}</string>
    <key>VPS_HOST</key><string>${VPS_HOST}</string>
    <key>VPS_USER</key><string>${VPS_USER}</string>
    <key>VPS_KEY</key><string>${VPS_KEY}</string>
    <key>NODE_BIN</key><string>${NODE_BIN}</string>
    <key>PATH</key><string>$(dirname "$NODE_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${DEST_DIR}/logs/launchd.out.log</string>
  <key>StandardErrorPath</key><string>${DEST_DIR}/logs/launchd.err.log</string>
</dict>
</plist>
PLIST_EOF

# (Re)charge le LaunchAgent
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"

echo
echo "✅ Bridge installé et lancé."
echo "   Port local     : 127.0.0.1:${BRIDGE_PORT}"
echo "   Tunnel         : ${VPS_USER}@${VPS_HOST} (VPS:127.0.0.1:${BRIDGE_PORT} → ce Mac)"
echo "   Logs           : $DEST_DIR/logs/"
echo
echo "   TOKEN (à mettre dans /etc/lahaut-agent.env du VPS, MAC_BRIDGE_TOKEN=) :"
echo "   $(cat "$TOKEN_FILE")"
