#!/usr/bin/env bash
# Cycles through every DEEPKEY_* key found in /etc/opencode.env, swaps it into
# lahaut-harness's ANTHROPIC_API_KEY, restarts, and fires one real
# tool-calling prompt through it — reporting which keys are actually funded
# and working end-to-end (not just "has a balance"). Restores the original
# configured key afterward. Run this ON THE VPS (needs systemctl + the real
# env files).
#
# Usage: bash test-deepkey-models.sh

set -uo pipefail
ENV_FILE=/etc/lahaut-harness.env
BACKUP=/tmp/lahaut-harness.env.bak-modeltest
cp "$ENV_FILE" "$BACKUP"

RESULTS=()

for KEYNAME in DEEPKEY_CLAUDE_API_KEY DEEPKEY_OPUS_API_KEY DEEPKEY_SONNET_API_KEY DEEPKEY_GPT_API_KEY DEEPKEY_GROK_API_KEY; do
  VALUE=$(grep -m1 "^${KEYNAME}=" /etc/opencode.env | cut -d= -f2-)
  if [ -z "$VALUE" ]; then
    RESULTS+=("${KEYNAME}: SKIP (absent/empty in /etc/opencode.env)")
    continue
  fi

  sed -i "s#^ANTHROPIC_API_KEY=.*#ANTHROPIC_API_KEY=${VALUE}#" "$ENV_FILE"
  systemctl restart lahaut-harness
  sleep 3

  if ! curl -sf --max-time 10 http://127.0.0.1:4098/global/health >/dev/null; then
    RESULTS+=("${KEYNAME}: FAIL (harness did not come up)")
    continue
  fi

  SES=$(curl -s -X POST http://127.0.0.1:4098/session -H 'Content-Type: application/json' \
    -d '{"agent":"lahaut","title":"model-test"}' | python3 -c "import sys,json; print(json.load(sys.stdin)['id'])" 2>/dev/null)

  RESP=$(curl -s --max-time 45 -X POST "http://127.0.0.1:4098/session/${SES}/message" -H 'Content-Type: application/json' \
    -d '{"parts":[{"type":"text","text":"Utilise l outil current_datetime puis dis-moi juste l annee en un mot."}]}')

  FINISH=$(echo "$RESP" | python3 -c "import sys,json; print(json.load(sys.stdin)['info'].get('finish'))" 2>/dev/null)
  TOOLNAME=$(echo "$RESP" | python3 -c "
import sys, json
d = json.load(sys.stdin)
print(next((p['tool'] for p in d.get('parts',[]) if p.get('type')=='tool'), 'none'))
" 2>/dev/null)

  if [ "$FINISH" = "success" ] && [ "$TOOLNAME" = "current_datetime" ]; then
    COST=$(echo "$RESP" | python3 -c "import sys,json; print(json.load(sys.stdin)['info'].get('cost'))" 2>/dev/null)
    RESULTS+=("${KEYNAME}: OK — real response + tool call executed (cost \$${COST})")
  elif [ "$FINISH" = "error" ]; then
    ERR=$(echo "$RESP" | python3 -c "import sys,json; print(json.load(sys.stdin)['info']['error']['data']['message'][:150])" 2>/dev/null)
    RESULTS+=("${KEYNAME}: FAIL — ${ERR}")
  else
    RESULTS+=("${KEYNAME}: FAIL — unexpected response: ${RESP:0:200}")
  fi

  curl -s -X DELETE "http://127.0.0.1:4098/session/${SES}" >/dev/null 2>&1
done

echo "--- restoring original ANTHROPIC_API_KEY ---"
cp "$BACKUP" "$ENV_FILE"
systemctl restart lahaut-harness
sleep 3
curl -sf http://127.0.0.1:4098/global/health >/dev/null && echo "harness restored + healthy" || echo "⚠️  harness did NOT come back healthy after restore — check manually"

echo ""
echo "=== DeepKey model results ==="
for r in "${RESULTS[@]}"; do echo "  $r"; done
