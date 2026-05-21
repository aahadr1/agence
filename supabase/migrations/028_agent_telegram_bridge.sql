-- Agent Telegram bridge: maps Telegram chats to agent sessions and tracks
-- dispatched assistant messages so Telegram does not receive duplicates.

CREATE TABLE IF NOT EXISTS public.agent_telegram_chats (
  chat_id TEXT PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES public.agent_sessions(id) ON DELETE CASCADE,
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  telegram_user_id TEXT,
  telegram_username TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_telegram_chats_session
  ON public.agent_telegram_chats(session_id);

CREATE TABLE IF NOT EXISTS public.agent_telegram_dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id TEXT NOT NULL REFERENCES public.agent_telegram_chats(chat_id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES public.agent_sessions(id) ON DELETE CASCADE,
  message_id UUID NOT NULL REFERENCES public.agent_messages(id) ON DELETE CASCADE,
  sent_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_telegram_dispatches_chat
  ON public.agent_telegram_dispatches(chat_id, created_at DESC);

ALTER TABLE public.agent_telegram_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_telegram_dispatches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agent_telegram_chats_org ON public.agent_telegram_chats;
CREATE POLICY agent_telegram_chats_org ON public.agent_telegram_chats
  FOR ALL TO authenticated USING (public.is_org_member(org_id));

DROP POLICY IF EXISTS agent_telegram_dispatches_org ON public.agent_telegram_dispatches;
CREATE POLICY agent_telegram_dispatches_org ON public.agent_telegram_dispatches
  FOR ALL TO authenticated USING (EXISTS (
    SELECT 1 FROM public.agent_telegram_chats c
    WHERE c.chat_id = agent_telegram_dispatches.chat_id
      AND public.is_org_member(c.org_id)
  ));

GRANT ALL ON public.agent_telegram_chats, public.agent_telegram_dispatches TO service_role;
