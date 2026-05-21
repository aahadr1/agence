import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { sendTelegramMessage } from "@/lib/telegram/client";

export const runtime = "nodejs";
export const maxDuration = 60;

function isAuthorized(req: Request): boolean {
  const secret = process.env.TELEGRAM_DISPATCH_SECRET || process.env.CRON_SECRET;
  if (!secret) return true;
  const auth = req.headers.get("authorization");
  return auth === `Bearer ${secret}`;
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const service = await createServiceClient();
  const { data: bindings, error: bindError } = await service
    .from("agent_telegram_chats")
    .select("chat_id, session_id")
    .eq("is_active", true)
    .limit(50);

  if (bindError) {
    return NextResponse.json({ error: bindError.message }, { status: 500 });
  }

  let sent = 0;
  for (const binding of bindings || []) {
    const { data: messages, error: msgError } = await service
      .from("agent_messages")
      .select("id, role, content, created_at")
      .eq("session_id", binding.session_id)
      .in("role", ["assistant", "error", "approval_request"])
      .order("created_at", { ascending: true })
      .limit(20);

    if (msgError) {
      console.error("[telegram] dispatch select messages", msgError);
      continue;
    }

    for (const message of messages || []) {
      const { error: reserveError } = await service
        .from("agent_telegram_dispatches")
        .insert({
          chat_id: binding.chat_id,
          session_id: binding.session_id,
          message_id: message.id,
        });

      if (reserveError) continue;

      const prefix =
        message.role === "approval_request"
          ? "Validation requise:\n\n"
          : message.role === "error"
            ? "Erreur agent:\n\n"
            : "";

      try {
        await sendTelegramMessage({
          chatId: binding.chat_id,
          text: `${prefix}${message.content}`,
        });
        await service
          .from("agent_telegram_dispatches")
          .update({ sent_at: new Date().toISOString() })
          .eq("message_id", message.id);
        sent += 1;
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Unknown error";
        console.error("[telegram] dispatch send", detail);
        await service
          .from("agent_telegram_dispatches")
          .update({ error: detail })
          .eq("message_id", message.id);
      }
    }
  }

  return NextResponse.json({ ok: true, sent });
}
