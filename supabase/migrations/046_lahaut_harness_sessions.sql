-- Migration 046 — lahaut-harness session/transcript persistence.
--
-- The harness (vps/lahaut-harness) exposes an OpenCode-compatible REST+SSE
-- API in front of the Claude Agent SDK. Unlike the old agent_chats mapping
-- (031, where OpenCode itself owned message state), the harness owns
-- conversation state directly: the Claude Agent SDK's own on-disk resume
-- mechanism gives model continuity, but the harness still needs its own
-- durable, OpenCode-shaped transcript to serve session.messages() to
-- lahaut-ui and the Telegram bridge across process restarts.
--
-- Accessed exclusively by the harness process via the service_role key
-- (no browser/authenticated-user access — same trust model as the existing
-- agent tools in _supabase.ts), so no per-user RLS policy is defined.

BEGIN;

CREATE TABLE IF NOT EXISTS public.harness_sessions (
  id TEXT PRIMARY KEY,                    -- opencode-shaped id, e.g. "ses_xxx"
  agent TEXT NOT NULL,                    -- "lahaut" | "admin" | ...
  directory TEXT NOT NULL DEFAULT '/opt/lahaut-workspace',
  title TEXT,
  claude_session_id TEXT,                 -- Claude Agent SDK resume UUID (native continuity)
  status TEXT NOT NULL DEFAULT 'idle',    -- "idle" | "busy" | "retry"
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_harness_sessions_updated
  ON public.harness_sessions (updated_at DESC);

CREATE TABLE IF NOT EXISTS public.harness_messages (
  id TEXT PRIMARY KEY,                    -- opencode-shaped id, e.g. "msg_xxx"
  session_id TEXT NOT NULL REFERENCES public.harness_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                     -- "user" | "assistant"
  info JSONB NOT NULL,                    -- full Message (UserMessage | AssistantMessage)
  parts JSONB NOT NULL DEFAULT '[]'::jsonb, -- Part[] (text/tool/step-start/step-finish)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_harness_messages_session
  ON public.harness_messages (session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS public.harness_permissions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES public.harness_sessions(id) ON DELETE CASCADE,
  message_id TEXT,
  call_id TEXT,
  tool_name TEXT NOT NULL,
  title TEXT NOT NULL,
  input JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending', -- "pending" | "once" | "always" | "reject"
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_harness_permissions_pending
  ON public.harness_permissions (session_id, status) WHERE status = 'pending';

ALTER TABLE public.harness_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.harness_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.harness_permissions ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.harness_sessions TO service_role;
GRANT ALL ON public.harness_messages TO service_role;
GRANT ALL ON public.harness_permissions TO service_role;

COMMIT;
