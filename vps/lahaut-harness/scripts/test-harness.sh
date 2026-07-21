#!/usr/bin/env bash
# Functional test suite for lahaut-harness — run directly on the VPS (or
# anywhere with access to the harness's base URL) against a LIVE, already
# running instance. Exercises the REST+SSE surface end-to-end with real
# model calls (needs a funded ANTHROPIC_API_KEY already configured on the
# instance under test) — this is an integration suite, not a mock/unit one.
#
# Usage:
#   HARNESS_URL=http://127.0.0.1:4098 bash test-harness.sh
#
# Exits non-zero if any test fails.

set -uo pipefail
BASE="${HARNESS_URL:-http://127.0.0.1:4098}"
PASS=0
FAIL=0
FAILED_NAMES=()

pass() { echo "  ✅ $1"; PASS=$((PASS + 1)); }
fail() { echo "  ❌ $1"; FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); }

jget() {
  # jget '<json>' 'd["key"]["nested"]' -> prints value or nothing on error
  python3 -c "
import sys, json
try:
    d = json.loads(sys.argv[1])
    print(eval(sys.argv[2], {'d': d}))
except Exception:
    pass
" "$1" "$2" 2>/dev/null
}

new_session() {
  # $1 = title, prints session id
  curl -s -X POST "${BASE}/session" -H 'Content-Type: application/json' \
    -d "{\"agent\":\"lahaut\",\"title\":\"$1\"}" | python3 -c "import sys,json; print(json.load(sys.stdin)['id'])" 2>/dev/null
}

echo "=== lahaut-harness test suite — target: ${BASE} ==="
echo ""

echo "--- 1. health / discovery ---"
HEALTH=$(curl -s --max-time 10 "${BASE}/global/health")
[ "$(jget "$HEALTH" 'd.get("ok")')" = "True" ] && pass "GET /global/health returns ok:true" || fail "GET /global/health ($HEALTH)"

AGENTS=$(curl -s --max-time 10 "${BASE}/app/agents")
echo "$AGENTS" | python3 -c "import sys,json; d=json.load(sys.stdin); names={a['name'] for a in d}; assert {'lahaut','admin'} <= names" 2>/dev/null \
  && pass "GET /app/agents lists lahaut + admin" || fail "GET /app/agents ($AGENTS)"

echo "--- 2. session CRUD ---"
SES=$(new_session "test-crud")
[ -n "$SES" ] && pass "POST /session creates a session ($SES)" || fail "POST /session did not return an id"

GOT=$(curl -s --max-time 10 "${BASE}/session/${SES}")
[ "$(jget "$GOT" 'd.get("id")')" = "$SES" ] && pass "GET /session/:id returns the created session" || fail "GET /session/:id ($GOT)"

LIST=$(curl -s --max-time 10 "${BASE}/session")
echo "$LIST" | python3 -c "import sys,json; d=json.load(sys.stdin); assert any(s['id']=='$SES' for s in d)" 2>/dev/null \
  && pass "GET /session includes the created session" || fail "GET /session did not include $SES"

MSGS=$(curl -s --max-time 10 "${BASE}/session/${SES}/message")
[ "$MSGS" = "[]" ] && pass "GET /session/:id/message is empty for a fresh session" || fail "GET /session/:id/message not empty ($MSGS)"

DEL=$(curl -s -X DELETE --max-time 10 "${BASE}/session/${SES}")
[ "$DEL" = "true" ] && pass "DELETE /session/:id succeeds" || fail "DELETE /session/:id ($DEL)"

GONE=$(curl -s --max-time 10 "${BASE}/session/${SES}")
[ "$(jget "$GONE" 'd.get("message")')" = "session not found" ] && pass "GET /session/:id after delete returns 404" || fail "session not actually deleted ($GONE)"

echo "--- 3. plain-text prompt (real model call) ---"
SES=$(new_session "test-text")
RESP=$(curl -s --max-time 60 -X POST "${BASE}/session/${SES}/message" -H 'Content-Type: application/json' \
  -d '{"parts":[{"type":"text","text":"Reponds uniquement par le mot: PONG"}]}')
FINISH=$(jget "$RESP" 'd["info"].get("finish")')
TEXT=$(jget "$RESP" 'd["parts"][-1]["text"] if d["parts"] else ""')
[ "$FINISH" = "success" ] && pass "plain-text prompt completes with finish=success" || fail "plain-text prompt finish=$FINISH ($RESP)"
echo "$TEXT" | grep -qi pong && pass "plain-text prompt response contains expected content" || fail "unexpected response text: $TEXT"
curl -s -X DELETE "${BASE}/session/${SES}" >/dev/null

echo "--- 4. tool-calling prompt (current_datetime) ---"
SES=$(new_session "test-tool")
RESP=$(curl -s --max-time 60 -X POST "${BASE}/session/${SES}/message" -H 'Content-Type: application/json' \
  -d '{"parts":[{"type":"text","text":"Utilise l outil current_datetime puis dis-moi juste l annee."}]}')
TOOLPART=$(jget "$RESP" 'next((p for p in d["parts"] if p["type"]=="tool"), None)')
TOOLNAME=$(jget "$RESP" 'next((p["tool"] for p in d["parts"] if p["type"]=="tool"), None)')
TOOLSTATUS=$(jget "$RESP" 'next((p["state"]["status"] for p in d["parts"] if p["type"]=="tool"), None)')
[ "$TOOLNAME" = "current_datetime" ] && pass "model actually calls current_datetime" || fail "no current_datetime tool call seen ($RESP)"
[ "$TOOLSTATUS" = "completed" ] && pass "tool call reaches status=completed" || fail "tool call status=$TOOLSTATUS"
MSGS=$(curl -s "${BASE}/session/${SES}/message")
echo "$MSGS" | python3 -c "
import sys, json
d = json.load(sys.stdin)
found = any(p['type']=='tool' for m in d for p in m.get('parts',[]))
assert found
" 2>/dev/null && pass "tool part persisted in transcript (GET /session/:id/message)" || fail "tool part missing from persisted transcript"
curl -s -X DELETE "${BASE}/session/${SES}" >/dev/null

echo "--- 5. skills scope (workspace skills only, not the generic Claude Code bundle) ---"
SES=$(new_session "test-skills")
RESP=$(curl -s --max-time 60 -X POST "${BASE}/session/${SES}/message" -H 'Content-Type: application/json' \
  -d '{"parts":[{"type":"text","text":"Liste EXACTEMENT les noms des skills que tu as a disposition, un par ligne, rien d autre."}]}')
TEXT=$(jget "$RESP" '"\n".join(p["text"] for p in d["parts"] if p["type"]=="text")')
OK=1
for expected in lead-discovery lead-enrichment lead-scoring web-navigation; do
  echo "$TEXT" | grep -qi "$expected" || { OK=0; fail "expected skill '$expected' missing from listing"; }
done
[ "$OK" = "1" ] && pass "all 4 workspace skills are visible"
echo "$TEXT" | grep -qi "security-review\|update-config\|keybindings" && fail "generic Claude Code skills leaked into scope (skills:'all' regression?)" || pass "no generic Claude Code skills leaked into scope"
curl -s -X DELETE "${BASE}/session/${SES}" >/dev/null

echo "--- 6. mac_automate permission ask-flow ---"
SES=$(new_session "test-permission")
SSE_FILE="/tmp/lahaut-test-sse-$$.txt"
# --no-buffer is load-bearing: curl's default stdio buffering when writing to
# a file (not a tty) can hold small SSE frames indefinitely, making a single
# permission.updated event invisible even on a long-lived connection.
curl --no-buffer -s --max-time 45 "${BASE}/event" > "$SSE_FILE" &
SSE_PID=$!
sleep 1

# Fire the prompt in the background — it will block on the permission ask
# (up to 15 min server-side) until approved/denied/timed out.
curl -s --max-time 60 -X POST "${BASE}/session/${SES}/message" -H 'Content-Type: application/json' \
  -d '{"parts":[{"type":"text","text":"Utilise l outil mac_automate avec action=notify, title=Test, message=ceci est un test."}]}' \
  > /tmp/perm-test-response.json &
PROMPT_PID=$!

PERM_ID=""
for i in $(seq 1 25); do
  sleep 1
  PERM_ID=$(grep -o '"id":"prm_[a-f0-9]*"' "$SSE_FILE" 2>/dev/null | head -1 | sed 's/"id":"//;s/"//')
  [ -n "$PERM_ID" ] && break
done

if [ -n "$PERM_ID" ]; then
  pass "mac_automate call raises a permission.updated event ($PERM_ID)"
  APPROVE=$(curl -s -X POST "${BASE}/session/${SES}/permissions/${PERM_ID}" -H 'Content-Type: application/json' -d '{"response":"once"}')
  [ "$APPROVE" = "true" ] && pass "POST .../permissions/:id (approve) accepted" || fail "approve response: $APPROVE"
  wait "$PROMPT_PID" 2>/dev/null
  FINAL=$(cat /tmp/perm-test-response.json)
  TOOLNAME=$(jget "$FINAL" 'next((p["tool"] for p in d["parts"] if p["type"]=="tool"), None)')
  [ "$TOOLNAME" = "mac_automate" ] && pass "after approval, mac_automate actually executes" || fail "mac_automate did not execute after approval ($FINAL)"
else
  fail "no permission.updated event observed for mac_automate within 25s (ask-gate not firing)"
  kill "$PROMPT_PID" 2>/dev/null
fi
kill "$SSE_PID" 2>/dev/null
rm -f "$SSE_FILE"
curl -s -X DELETE "${BASE}/session/${SES}" >/dev/null

echo "--- 7. abort ---"
SES=$(new_session "test-abort")
curl -s --max-time 60 -X POST "${BASE}/session/${SES}/message" -H 'Content-Type: application/json' \
  -d '{"parts":[{"type":"text","text":"Compte lentement de 1 a 100 en expliquant chaque nombre en detail."}]}' \
  > /tmp/abort-test-response.json &
ABORT_PROMPT_PID=$!
sleep 2
ABORTED=$(curl -s -X POST --max-time 10 "${BASE}/session/${SES}/abort")
[ "$ABORTED" = "true" ] && pass "POST /session/:id/abort on an in-flight turn returns true" || fail "abort returned: $ABORTED"
wait "$ABORT_PROMPT_PID" 2>/dev/null
curl -s -X DELETE "${BASE}/session/${SES}" >/dev/null

echo ""
echo "=== ${PASS} passed, ${FAIL} failed ==="
if [ "$FAIL" -gt 0 ]; then
  echo "Failed: ${FAILED_NAMES[*]}"
  exit 1
fi
exit 0
