/**
 * Telegram → OpenCode bridge.
 *
 * Long-polls Telegram, forwards the message to OpenCode, and replies on
 * Telegram with the FINAL assistant message only — never partial chunks,
 * never placeholders, never duplicates.
 *
 * Completion detection uses OpenCode's `/event` SSE stream and waits for
 * `session.status` with `status.type === "idle"` (same signal the web UI
 * uses). This is the only reliable way to know the assistant turn is done.
 *
 * Run as: `bun run telegram/bridge.ts`
 */

import { createOpencodeClient } from "@opencode-ai/sdk";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mkdir } from "node:fs/promises";

// ─── Env ─────────────────────────────────────────────────────────────────────
const TG_TOKEN = required("TELEGRAM_BOT_TOKEN");
const ALLOWED = (process.env.TELEGRAM_ALLOWED_USER_IDS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const OC_URL = (process.env.OPENCODE_URL ?? "http://127.0.0.1:4096").replace(/\/+$/, "");
const OC_USER = process.env.OPENCODE_SERVER_USERNAME ?? "opencode";
const OC_PASS = process.env.OPENCODE_SERVER_PASSWORD;
const DATA_DIR = `${process.cwd()}/data`;
const SESSION_FILE = `${DATA_DIR}/telegram-sessions.json`;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const AGENT_USER_ID = process.env.AGENT_USER_ID;

const SUBMIT_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 10 * 60_000;
const BRIDGE_VERSION = "telegram-sse-2026-05-21-v3";

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

if (ALLOWED.length === 0) {
  console.warn("[bridge] ⚠ TELEGRAM_ALLOWED_USER_IDS vide — TOUT LE MONDE peut parler au bot.");
}

// ─── OpenCode client ────────────────────────────────────────────────────────
const ocHeaders: Record<string, string> =
  OC_PASS && OC_PASS.trim() !== ""
    ? { Authorization: `Basic ${btoa(`${OC_USER}:${OC_PASS}`)}` }
    : {};

const client = createOpencodeClient({
  baseUrl: OC_URL,
  fetch: (url, init) =>
    fetch(url as RequestInfo, {
      ...init,
      headers: { ...ocHeaders, ...(init?.headers as Record<string, string> | undefined) },
    }),
});

// ─── Supabase (optional, for web UI sync) ────────────────────────────────────
let supabase: SupabaseClient | null = null;
if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
  try {
    supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  } catch (e) {
    console.warn("[bridge] Supabase init skipped:", (e as Error).message);
  }
} else {
  console.warn("[bridge] Supabase sync disabled: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing");
}

// ─── Persisted Telegram → OpenCode session map ───────────────────────────────
type SessionMap = Record<string, string>;
async function loadSessions(): Promise<SessionMap> {
  try {
    const f = Bun.file(SESSION_FILE);
    if (!(await f.exists())) return {};
    return (await f.json()) as SessionMap;
  } catch {
    return {};
  }
}
async function saveSessions(m: SessionMap): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  await Bun.write(SESSION_FILE, JSON.stringify(m, null, 2));
}

let sessions: SessionMap = {};
const handledUpdates = new Set<number>();
const chatQueues = new Map<number, Promise<void>>();

// ─── Telegram API ───────────────────────────────────────────────────────────
const TG_API = `https://api.telegram.org/bot${TG_TOKEN}`;

async function tg(
  method: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; result?: unknown; description?: string }> {
  const res = await fetch(`${TG_API}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json() as Promise<{ ok: boolean; result?: unknown; description?: string }>;
}

async function sendMessage(chatId: number, text: string): Promise<number | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const r = await tg("sendMessage", {
    chat_id: chatId,
    text: trimmed.slice(0, 4096),
    disable_web_page_preview: true,
  });
  if (!r.ok) {
    console.error("[bridge] sendMessage:", r.description);
    return null;
  }
  return (r.result as { message_id: number }).message_id;
}

// ─── OpenCode message helpers ───────────────────────────────────────────────
type AssistantSnapshot = { id: string; text: string };

function assistantTextFromMessage(message: unknown): string {
  const item = message as {
    parts?: Array<{ type?: string; text?: string; synthetic?: boolean }>;
  } | undefined;
  const parts = item?.parts ?? [];
  let full = "";
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string" && !part.synthetic) {
      full += part.text;
    }
  }
  return full.trim();
}

async function getLatestAssistantSnapshot(sessionId: string): Promise<AssistantSnapshot | null> {
  const res = await client.session.messages({ path: { id: sessionId } });
  const list = res.data as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(list) || list.length === 0) return null;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i] as {
      info?: { id?: string; role?: string };
      parts?: Array<{ type?: string; text?: string }>;
    };
    if (m.info?.role !== "assistant") continue;
    const id = m.info?.id;
    const full = assistantTextFromMessage(m);
    if (id) return { id, text: full };
  }
  return null;
}

// ─── SSE: wait for session.status idle ──────────────────────────────────────
/**
 * Subscribes to OpenCode `/event` and resolves when the target session
 * transitions to `idle`. Rejects on timeout, abort, or stream error.
 *
 * IMPORTANT: this MUST be called BEFORE submitting the prompt, otherwise
 * a fast response could complete before we attach the listener.
 */
async function waitForSessionIdle(sessionId: string, signal: AbortSignal): Promise<void> {
  const res = await fetch(`${OC_URL}/event`, {
    headers: { Accept: "text/event-stream", ...ocHeaders },
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`SSE /event HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error("SSE closed before session.idle");
      buffer += decoder.decode(value, { stream: true });

      let nl: number;
      while ((nl = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
        if (!dataLine) continue;
        let payload: { type?: string; properties?: Record<string, unknown> };
        try {
          payload = JSON.parse(dataLine.slice(6));
        } catch {
          continue;
        }
        if (payload.type !== "session.status") continue;
        const props = payload.properties as
          | { sessionID?: string; status?: { type?: string } }
          | undefined;
        if (props?.sessionID !== sessionId) continue;
        if (props?.status?.type === "idle") return;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

function timeoutAfter(ms: number, label: string): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms));
}

async function submitPrompt(sessionId: string, text: string): Promise<void> {
  await Promise.race([
    client.session.prompt({
      path: { id: sessionId },
      body: { parts: [{ type: "text", text }] },
    }),
    timeoutAfter(SUBMIT_TIMEOUT_MS, `OpenCode prompt submit timeout (${SUBMIT_TIMEOUT_MS}ms)`),
  ]);
}

// ─── Sessions ────────────────────────────────────────────────────────────────
async function getSessionId(chatId: number): Promise<string> {
  const key = String(chatId);
  if (sessions[key]) return sessions[key];
  const s = await client.session.create({ body: { title: `tg-${chatId}` } });
  const id = s.data?.id;
  if (!id) throw new Error("session.create failed");
  sessions[key] = id;
  await saveSessions(sessions);
  console.log("[bridge] session created chat=" + chatId + " session=" + id);
  return id;
}

async function resetSession(chatId: number, title = "Nouvelle session"): Promise<string> {
  const s = await client.session.create({ body: { title: `tg-${chatId}` } });
  const id = s.data?.id;
  if (!id) throw new Error("session.create failed");
  sessions[String(chatId)] = id;
  await saveSessions(sessions);
  console.log("[bridge] reset chat=" + chatId + " session=" + id);
  await syncWebChat(id, title);
  return id;
}

async function syncWebChat(sessionId: string, prompt: string): Promise<void> {
  if (!supabase || !AGENT_USER_ID) return;

  const { data: existing, error: selectError } = await supabase
    .from("agent_chats")
    .select("id")
    .eq("user_id", AGENT_USER_ID)
    .eq("opencode_session_id", sessionId)
    .maybeSingle();

  if (selectError) {
    console.error("[bridge] agent_chats select:", selectError.message);
    return;
  }

  const now = new Date().toISOString();
  if (existing?.id) {
    const { error } = await supabase
      .from("agent_chats")
      .update({ last_message_at: now })
      .eq("id", existing.id);
    if (error) console.error("[bridge] agent_chats update:", error.message);
    return;
  }

  const title = `Telegram: ${prompt.slice(0, 50).trim() || "Nouvelle session"}`;
  const { error } = await supabase.from("agent_chats").insert({
    user_id: AGENT_USER_ID,
    opencode_session_id: sessionId,
    title,
    last_message_at: now,
  });
  if (error) console.error("[bridge] agent_chats insert:", error.message);
  else console.log("[bridge] agent_chats inserted session=" + sessionId);
}

// ─── Message handler ────────────────────────────────────────────────────────
async function handleMessage(msg: Record<string, unknown>): Promise<void> {
  const chat = msg.chat as { id: number } | undefined;
  const chatId = chat?.id;
  const from = msg.from as { id?: number } | undefined;
  const userId = String(from?.id ?? "");
  const text = ((msg.text as string | undefined) ?? "").trim();

  if (chatId == null || !text) return;
  console.log(
    "[bridge] message chat=" +
      chatId +
      " user=" +
      userId +
      " text=" +
      JSON.stringify(text.slice(0, 80)),
  );

  if (ALLOWED.length > 0 && !ALLOWED.includes(userId)) {
    await sendMessage(chatId, "⛔ Accès refusé.");
    console.log("[bridge] denied user=" + userId);
    return;
  }

  if (text === "/start") {
    await sendMessage(
      chatId,
      "Salut Aaron — je suis ton agent.\n\nEnvoie-moi une mission.\n\nCommands:\n/start — aide\n/reset — nouvelle session OpenCode\n/status — id de session",
    );
    return;
  }
  if (text === "/reset") {
    try {
      const sessionId = await resetSession(chatId);
      await sendMessage(chatId, "Nouvelle session créée.\n" + sessionId);
    } catch (e) {
      console.error("[bridge] reset error", e);
      await sendMessage(chatId, "Erreur pendant la création de la nouvelle session.");
    }
    return;
  }
  if (text === "/status") {
    const sid = sessions[String(chatId)];
    await sendMessage(chatId, sid ? "Session OpenCode:\n" + sid : "Pas de session enregistrée.");
    return;
  }

  const sessionId = await getSessionId(chatId);
  await syncWebChat(sessionId, text);

  const previousSnapshot = await getLatestAssistantSnapshot(sessionId).catch(() => null);
  const previousID = previousSnapshot?.id;

  const idleController = new AbortController();
  const idleTimeout = setTimeout(() => idleController.abort(), IDLE_TIMEOUT_MS);

  // Subscribe to SSE FIRST so we don't miss a fast idle event.
  const idlePromise = waitForSessionIdle(sessionId, idleController.signal).catch((e: Error) => {
    if (idleController.signal.aborted) throw new Error("idle_timeout");
    throw e;
  });

  // Give SSE a tick to actually connect before submitting.
  await Bun.sleep(150);

  try {
    console.log("[bridge] prompt submit session=" + sessionId + " len=" + text.length);
    await submitPrompt(sessionId, text);
    console.log("[bridge] prompt accepted session=" + sessionId);
  } catch (e) {
    idleController.abort();
    clearTimeout(idleTimeout);
    console.error("[bridge] prompt submit error", e);
    await sendMessage(chatId, "Erreur OpenCode : " + (e instanceof Error ? e.message : String(e)));
    return;
  }

  try {
    await idlePromise;
    console.log("[bridge] session idle session=" + sessionId);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error("[bridge] idle wait failed", reason);
    if (reason === "idle_timeout") {
      await sendMessage(
        chatId,
        "L'agent met plus de " +
          Math.round(IDLE_TIMEOUT_MS / 60000) +
          " min à répondre. La session reste visible dans l'interface web.",
      );
      return;
    }
    // SSE broke for another reason — try to send whatever is in the session.
  } finally {
    clearTimeout(idleTimeout);
  }

  const finalSnapshot = await getLatestAssistantSnapshot(sessionId).catch(() => null);
  if (!finalSnapshot || finalSnapshot.id === previousID || !finalSnapshot.text) {
    console.error("[bridge] no_new_assistant_message session=" + sessionId);
    await sendMessage(
      chatId,
      "L'agent n'a pas produit de réponse. Réessaie ou consulte l'interface web.",
    );
    return;
  }

  await sendMessage(chatId, finalSnapshot.text.slice(-4000));
  console.log(
    "[bridge] final sent session=" + sessionId + " textLen=" + finalSnapshot.text.length,
  );
}

// ─── Enqueue updates (serialised per chat, deduped per update_id) ───────────
function enqueueMessage(message: Record<string, unknown>, updateId: number | undefined): void {
  if (updateId !== undefined) {
    if (handledUpdates.has(updateId)) return;
    handledUpdates.add(updateId);
    while (handledUpdates.size > 1000) {
      const oldest = handledUpdates.values().next().value;
      if (oldest === undefined) break;
      handledUpdates.delete(oldest);
    }
  }

  const chat = message.chat as { id: number } | undefined;
  const chatId = chat?.id;
  if (chatId == null) return;

  const previous = chatQueues.get(chatId) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => handleMessage(message))
    .catch((e) => console.error("[bridge] handle error", e))
    .finally(() => {
      if (chatQueues.get(chatId) === next) chatQueues.delete(chatId);
    });
  chatQueues.set(chatId, next);
}

// ─── Telegram long-polling ──────────────────────────────────────────────────
async function pollLoop(): Promise<void> {
  console.log("[bridge] long-polling Telegram…");
  let offset = 0;
  while (true) {
    try {
      const r = await fetch(`${TG_API}/getUpdates?timeout=50&offset=${offset}&allowed_updates=%5B%22message%22%5D`, {
        signal: AbortSignal.timeout(60_000),
      });
      const data = (await r.json()) as { ok: boolean; result?: unknown[] };
      if (!data.ok || !data.result?.length) {
        continue;
      }
      for (const upd of data.result) {
        const u = upd as Record<string, unknown>;
        const updateId = Number(u.update_id ?? 0);
        offset = Math.max(offset, updateId + 1);
        const mess = u.message as Record<string, unknown> | undefined;
        if (!mess) continue;
        if (mess.text) {
          enqueueMessage(mess, Number.isSafeInteger(updateId) ? updateId : undefined);
        } else if (mess.voice || mess.audio) {
          const chatID = (mess.chat as { id?: number } | undefined)?.id;
          if (chatID != null) {
            await sendMessage(
              chatID,
              "Je ne peux pas encore écouter les vocaux ici. Envoie-moi le texte et je traite la demande.",
            );
          }
        } else if (mess.document || mess.photo) {
          const chatID = (mess.chat as { id?: number } | undefined)?.id;
          if (chatID != null) {
            await sendMessage(
              chatID,
              "Je ne peux pas encore lire les fichiers/images depuis Telegram. Envoie le contenu en texte ou passe par l'interface web.",
            );
          }
        }
      }
    } catch (e) {
      console.error("[bridge] poll error:", e instanceof Error ? e.message : e);
      await Bun.sleep(3000);
    }
  }
}

// ─── Boot ────────────────────────────────────────────────────────────────────
sessions = await loadSessions();
console.log("[bridge] version:", BRIDGE_VERSION, "pid:", process.pid);
console.log("[bridge] sessions chargées:", Object.keys(sessions).length);
console.log("[bridge] allowlist:", ALLOWED.length ? ALLOWED.join(",") : "OUVERT À TOUS");
console.log("[bridge] OPENCODE_URL:", OC_URL);

// Make sure no Telegram webhook is still active (it would steal updates).
try {
  const wi = (await (
    await fetch(`${TG_API}/getWebhookInfo`)
  ).json()) as { result?: { url?: string } };
  const currentUrl = wi.result?.url ?? "";
  if (currentUrl) {
    console.warn("[bridge] active webhook detected, removing:", currentUrl);
    await fetch(`${TG_API}/deleteWebhook?drop_pending_updates=true`, { method: "POST" });
  } else {
    console.log("[bridge] no Telegram webhook active ✓");
  }
} catch (e) {
  console.warn("[bridge] webhook check failed:", (e as Error).message);
}

try {
  const h = await fetch(`${OC_URL}/global/health`, {
    headers: ocHeaders,
    signal: AbortSignal.timeout(5000),
  });
  if (!h.ok) throw new Error("HTTP " + h.status);
  console.log("[bridge] ✓ OpenCode health OK");
} catch (e) {
  console.error("[bridge] ✗ OpenCode health:", e instanceof Error ? e.message : e);
  console.error("[bridge] attente 10s puis Telegram quand même…");
  await Bun.sleep(10_000);
}

await pollLoop();
