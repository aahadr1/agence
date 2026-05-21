import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { scheduleNextTick } from "@/lib/agent/runtime/schedule";
import {
  isTelegramChatAllowed,
  sendTelegramMessage,
  verifyTelegramSecret,
} from "@/lib/telegram/client";
import { FALLBACK_ORG_ID } from "@/lib/org/resolve-org";

export const runtime = "nodejs";
export const maxDuration = 30;

type TelegramUpdate = {
  message?: {
    message_id: number;
    text?: string;
    chat: { id: number; type: string };
    from?: { id: number; username?: string; first_name?: string };
  };
};

function getAgentOwner() {
  const userId = process.env.TELEGRAM_AGENT_USER_ID;
  if (!userId) {
    throw new Error("TELEGRAM_AGENT_USER_ID is not set");
  }
  return {
    userId,
    orgId: process.env.TELEGRAM_AGENT_ORG_ID || FALLBACK_ORG_ID,
  };
}

function cleanTitle(text: string): string {
  return text.replace(/^\/\w+(?:@\w+)?\s*/, "").trim().slice(0, 100) || "Telegram";
}

export async function POST(req: Request) {
  if (!verifyTelegramSecret(req)) {
    return NextResponse.json({ error: "Invalid Telegram secret" }, { status: 401 });
  }

  const update = (await req.json()) as TelegramUpdate;
  const message = update.message;
  const text = message?.text?.trim();
  const chatId = message?.chat.id;

  if (!message || !text || chatId === undefined) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  if (!isTelegramChatAllowed(chatId)) {
    console.warn("[telegram] rejected chat", chatId);
    return NextResponse.json({ ok: true, rejected: true });
  }

  try {
    const { userId, orgId } = getAgentOwner();
    const service = await createServiceClient();

    if (/^\/(?:start|help)(?:@\w+)?\b/i.test(text)) {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        text:
          "Agent connecté. Envoie une demande pour lancer ou continuer une session. Utilise /new pour repartir sur une nouvelle session.",
      });
      return NextResponse.json({ ok: true });
    }

    const forceNew = /^\/new(?:@\w+)?\b/i.test(text);
    const prompt = text.replace(/^\/new(?:@\w+)?\s*/i, "").trim();
    if (!prompt) {
      await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        text: "Envoie ta demande après /new.",
      });
      return NextResponse.json({ ok: true });
    }

    let sessionId: string | null = null;
    if (!forceNew) {
      const { data: binding } = await service
        .from("agent_telegram_chats")
        .select("session_id")
        .eq("chat_id", String(chatId))
        .eq("is_active", true)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      sessionId = binding?.session_id ?? null;
    }

    if (!sessionId) {
      const { data: session, error } = await service
        .from("agent_sessions")
        .insert({
          org_id: orgId,
          user_id: userId,
          title: cleanTitle(prompt),
          model: process.env.TELEGRAM_AGENT_MODEL || "gemini-2.5-pro",
          capability_packs: ["web-research"],
          domain_instructions:
            "Conversation déclenchée depuis Telegram. Réponds de façon concise, actionnable, et demande confirmation avant toute action externe visible.",
          status: "pending",
        })
        .select("id")
        .single();

      if (error) throw new Error(error.message);
      sessionId = session.id;

      await service
        .from("agent_telegram_chats")
        .upsert(
          {
            chat_id: String(chatId),
            session_id: sessionId,
            org_id: orgId,
            user_id: userId,
            telegram_user_id: message.from?.id ? String(message.from.id) : null,
            telegram_username: message.from?.username ?? null,
            is_active: true,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "chat_id" },
        );
    }

    const activeSessionId = sessionId;
    if (!activeSessionId) {
      throw new Error("No active agent session for Telegram chat");
    }

    const { error: msgError } = await service.from("agent_messages").insert({
      session_id: activeSessionId,
      role: "user",
      content: prompt,
      metadata: {
        source: "telegram",
        telegram_chat_id: String(chatId),
        telegram_message_id: message.message_id,
      },
    });
    if (msgError) throw new Error(msgError.message);

    await service
      .from("agent_sessions")
      .update({ status: "running", updated_at: new Date().toISOString() })
      .eq("id", activeSessionId)
      .in("status", ["completed", "paused", "awaiting_approval", "failed", "cancelled"]);

    await service
      .from("agent_telegram_chats")
      .update({ updated_at: new Date().toISOString(), is_active: true })
      .eq("chat_id", String(chatId));

    await scheduleNextTick(activeSessionId, { delayMs: 0 });

    return NextResponse.json({ ok: true, sessionId: activeSessionId });
  } catch (error) {
    console.error("[telegram] webhook error", error);
    await sendTelegramMessage({
      chatId,
      replyToMessageId: message.message_id,
      text: `Erreur agent Telegram: ${error instanceof Error ? error.message : "erreur inconnue"}`,
    }).catch(() => {});
    return NextResponse.json({ error: "Telegram webhook failed" }, { status: 500 });
  }
}
