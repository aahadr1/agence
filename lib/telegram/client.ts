const TELEGRAM_API = "https://api.telegram.org";

export function getTelegramBotToken(): string {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  return token;
}

export function isTelegramChatAllowed(chatId: number): boolean {
  const raw = process.env.TELEGRAM_ALLOWED_CHAT_IDS?.trim();
  if (!raw) return true;
  const allowed = raw
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return allowed.includes(String(chatId));
}

export async function sendTelegramMessage(params: {
  chatId: number | string;
  text: string;
  replyToMessageId?: number;
}): Promise<void> {
  const token = getTelegramBotToken();
  const text = params.text.length > 3900
    ? `${params.text.slice(0, 3890)}...`
    : params.text;

  const res = await fetch(`${TELEGRAM_API}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: params.chatId,
      text,
      disable_web_page_preview: true,
      reply_to_message_id: params.replyToMessageId,
    }),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Telegram sendMessage failed (${res.status}): ${detail}`);
  }
}

export function verifyTelegramSecret(req: Request): boolean {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expected) return true;
  return req.headers.get("x-telegram-bot-api-secret-token") === expected;
}
