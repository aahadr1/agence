# lahaut-harness

Compatibility harness: the Claude Agent SDK behind the same REST+SSE API
surface OpenCode used to expose, so **lahaut-ui** (OpenCode's own web
frontend, rebranded — `/opt/lahaut-ui`) and the Telegram bridge
(`/opt/lahaut-workspace/telegram/bridge.ts`) keep working with zero UI
rewrite.

```
lahaut-ui / Telegram bridge ──unchanged──► lahaut-harness (this)
                                            ├─ REST+SSE compat layer  (src/server.ts)
                                            ├─ session/transcript store (src/store.ts, Supabase)
                                            ├─ Claude Agent SDK          (src/run-query.ts)
                                            └─ LaHaut MCP tools + policy (src/tools/*, src/policy.ts)
```

## Why this shape

- The REST/SSE surface implemented here is **not** OpenCode's full API (no
  PTY/LSP/VCS/TUI-control) — it's exactly what the deployed `app.js` bundle
  and `bridge.ts` actually call: session CRUD, `session.messages`,
  `session.prompt`, `/event`, permission ask/reply, `/global/health`.
  Verified by pulling both artifacts from the VPS and grepping their real
  usage, not by reading OpenCode's docs.
- **Two agents, two prompt strategies** (per the migration goal):
  - `lahaut` (business/ops) — a custom, concise system prompt
    (`src/agents/lahaut.ts`) built from the existing `AGENTS.md` +
    `.opencode/agents/lahaut.md`, with **no built-in Claude Code tools**
    (no Bash/Read/Edit) — only the migrated MCP business tools.
  - `admin` (coding/infra) — the official `claude_code` preset
    (`src/agents/admin.ts`) with LaHaut-specific ops rules appended, so it
    stays on the maintained Claude Code harness instead of a scraped prompt.
- **Tool migration is mechanical.** The ~50 files in
  `src/tools/opencode/*.ts` are copied verbatim from
  `/opt/lahaut-workspace/.opencode/tools/` on the VPS — only the
  `import { tool } from "@opencode-ai/plugin"` line was rewritten to
  `../shim` (see `src/tools/shim.ts`), a drop-in replacement backed by the
  same zod instance the Agent SDK's `tool()` expects. Business logic, args
  schemas and `execute()` bodies are untouched.
- **Policy is code, not prompt wording.** `src/policy.ts` mirrors
  `opencode.json`'s old permission table (macOS raw primitives stay
  deny-listed — never even registered as MCP tools for the business agent)
  and adds one deliberate tightening: `mac_automate` (drives the Mac
  bridge — iMessage, app control) now requires human approval via the
  permission ask/reply flow (`src/permissions.ts`) on every call, where
  OpenCode had it as blanket `allow`. `campaign_start` only persists an
  internal, resumable prospecting plan (nothing leaves the building), and
  `outbound_campaigns`'s own description already hard-codes "never sends" —
  the actual send lives in the Next.js Outbound UI/worker behind a human, so
  neither needed an extra gate here. Verified by reading both tools, not
  assumed.

## Model auth

The Agent SDK needs a genuine Anthropic-format endpoint — either
`ANTHROPIC_API_KEY` alone (talks directly to `api.anthropic.com`), or
`ANTHROPIC_BASE_URL` + `ANTHROPIC_API_KEY` together to point at a gateway
that speaks the same wire protocol.

This deployment uses the latter: `ANTHROPIC_BASE_URL=https://deepkey.top`
(a vendor Aaron has a direct, vetted relationship with — his call, not a
default recommendation). `env.example` documents both paths; don't assume
either is configured without checking `/etc/lahaut-harness.env` on the VPS.

**Per-key results (2026-07-21, via `scripts/test-deepkey-models.sh` +
manual follow-up)** — `/etc/opencode.env` has several `DEEPKEY_*` keys;
they are NOT interchangeable:

- `DEEPKEY_GPT_API_KEY` — **currently configured, production.** Verified
  clean across every test run (real responses, tool calls, exact-echo
  prompts, repeated).
- A replacement key Aaron provided for "Sonnet V2 and Opus" — **do not
  use.** Reproducible bug: plain conversational prompts (no tool
  needed) intermittently come back as if the model received a
  placeholder string (`"执行工具任务"`, Chinese for "execute tool task")
  instead of the actual text — confirmed 4/4 on repeated simple
  prompts, while the identical harness code against `DEEPKEY_GPT_API_KEY`
  was clean 3/3. Isolated to this specific key/gateway routing, not the
  harness. Mistake made while investigating: this key was written over
  the previous `DEEPKEY_SONNET_API_KEY` / `DEEPKEY_OPUS_API_KEY` values
  in `/etc/opencode.env` without snapshotting the originals first, so
  those two entries no longer hold the values that were confirmed
  working earlier that day — only `DEEPKEY_GPT_API_KEY` is known-clean
  right now.
- `DEEPKEY_CLAUDE_API_KEY` — empty balance ($0.003), untested beyond that.
- `DEEPKEY_GROK_API_KEY` — xAI Grok, not a Claude model; expected to not
  work against an Anthropic-format request and doesn't.

Re-run `scripts/test-deepkey-models.sh` after any key change on the VPS —
it restores whatever was configured beforehand, but always verify the
restore succeeded (`curl .../global/health`) rather than trusting the
script's own echo.

## Layout

- `src/types.ts` — OpenCode wire types (Message/Part/Event/Session/Permission),
  taken from `@opencode-ai/sdk`'s generated types.
- `src/store.ts` — Supabase-backed session/message persistence (migration
  `supabase/migrations/046_lahaut_harness_sessions.sql`).
- `src/events.ts` — the `/event` SSE hub.
- `src/permissions.ts` — the ask/reply flow for gated tools.
- `src/policy.ts` — per-tool deny/ask/allow + `canUseTool`.
- `src/runtime.ts` — the small shared type connecting a turn's transcript
  bookkeeping (run-query.ts) to the tool layer (mcp-adapter.ts) and the
  policy layer (policy.ts) without a circular import.
- `src/tools/shim.ts` + `src/tools/mcp-adapter.ts` — the migration glue.
- `src/tools/opencode/*.ts` — the migrated tools (verbatim, pulled live from
  the VPS on 2026-07-21).
- `src/agents/lahaut.ts`, `src/agents/admin.ts` — per-agent SDK `Options`.
- `src/run-query.ts` — drains one `query()` call into transcript + SSE.
- `src/server.ts` — `Bun.serve` entrypoint.

## Local dev

```bash
bun install
cp env.example .env   # bun auto-loads .env; fill in real secrets
bun run dev
curl -s http://127.0.0.1:4098/global/health
```

## Deploying (staged — does not touch the live agent)

```bash
./scripts/deploy-harness-vps.sh
```

Installs/starts `lahaut-harness` on the VPS bound to `127.0.0.1:4098` only.
`lahaut-agent` (OpenCode, port 4096) and nginx are **not** touched by this
script. Once you've shadow-tested against the real port and are satisfied,
flip nginx with `scripts/switch-nginx-to-harness.sh` (reversible — keeps a
timestamped backup of the previous config and OpenCode still running for
instant rollback).

## Known v1 gaps

- `POST /session/:id/message` only reads `text` parts from the request body
  (file/agent/subtask parts in a prompt are ignored) — matches what
  lahaut-ui and the Telegram bridge send today, but a future UI feature
  using attachments would need this extended.
- No `step-start`/`step-finish` parts are emitted (cosmetic step boundaries
  OpenCode's UI can show between tool-use rounds) — text and tool parts are
  fully faithful, this is a rendering nicety, not a functional gap.
- `admin` agent sessions are not persisted through `harness_sessions`
  transcript replay in the same fidelity as `lahaut` sessions (Claude Code's
  own tool call rendering differs structurally from the OpenCode ToolPart
  shape) — treat `admin` as functional but less polished in the UI for now.
