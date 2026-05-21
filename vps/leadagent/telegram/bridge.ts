/**
 * Telegram → OpenCode bridge.
 *
 * Long-polls Telegram → envoie le texte au serveur local OpenCode → renvoie
 * uniquement la réponse finale.
 *
 * Run as: `bun run telegram/bridge.ts`
 *
 * Important : on ne renvoie jamais les placeholders de statut comme "⏳".
 */

import { createOpencodeClient } from "@opencode-ai/sdk";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mkdir } from "node:fs/promises";

const TG_TOKEN = required("TELEGRAM_BOT_TOKEN");
const ALLOWED = (process.env.TELEGRAM_ALLOWED_USER_IDS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const OC_URL = process.env.OPENCODE_URL ?? "http://127.0.0.1:4096";
const OC_USER = process.env.OPENCODE_SERVER_USERNAME ?? "opencode";
const OC_PASS = process.env.OPENCODE_SERVER_PASSWORD;
const DATA_DIR = `${process.cwd()}/data`;
const SESSION_FILE = `${DATA_DIR}/telegram-sessions.json`;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const AGENT_USER_ID = process.env.AGENT_USER_ID;
const SUBMIT_TIMEOUT_MS = 20_000;
const RESPONSE_TIMEOUT_MS = 10 * 60_000;
const BRIDGE_VERSION = "telegram-final-only-2026-05-21.5";

if (ALLOWED.length === 0) {
  console.warn("[bridge] ⚠ TELEGRAM_ALLOWED_USER_IDS vide — TOUT LE MONDE peut parler au bot.");
}

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

const headers: HeadersInit =
  OC_PASS && OC_PASS.trim() !== ""
    ? { Authorization: `Basic ${btoa(`${OC_USER}:${OC_PASS}`)}` }
    : {};

const client = createOpencodeClient({
  baseUrl: OC_URL,
  fetch: (url, init) => fetch(url as RequestInfo, { ...init, headers: { ...headers, ...(init?.headers as object) } }),
});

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

// ─── Sessions persistées ─────────────────────────────────────────────────────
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

// ─── Telegram (sans Markdown : évite 400Bad Request sur editMessageText) ───
const TG_API = `https://api.telegram.org/bot${TG_TOKEN}`;

async function tg(method: string, body: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; description?: string }> {
  const res = await fetch(`${TG_API}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json() as Promise<{ ok: boolean; result?: unknown; description?: string }>;
}

async function sendMessage(chatId: number, text: string): Promise<number | null> {
  const r = await tg("sendMessage", {
    chat_id: chatId,
    text: text.slice(0, 4096),
    disable_web_page_preview: true,
  });
  if (!r.ok) {
    console.error("[bridge] sendMessage:", r.description);
    return null;
  }
  return (r.result as { message_id: number }).message_id;
}

function assistantTextFromMessage(message: unknown): string {
  const item = message as { parts?: Array<{ type?: string; text?: string; synthetic?: boolean }> } | undefined;
  const parts = item?.parts ?? [];
  let full = "";
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string" && !part.synthetic) full += part.text;
  }
  return full.trim();
}

function isPlaceholderResponse(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return true;
  return (
    /^[\s⏳⌛.…]+$/u.test(normalized) ||
    /^réflexion\s*\.{0,3}$/i.test(normalized) ||
    /^thinking\s*\.{0,3}$/i.test(normalized)
  );
}

function timeoutAfter(ms: number, message: string): Promise<never> {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error(message)), ms);
  });
}

type AssistantSnapshot = {
  id: string;
  text: string;
};

async function getLatestAssistantSnapshot(sessionId: string): Promise<AssistantSnapshot | null> {
  const res = await client.session.messages({ path: { id: sessionId } });
  const list = res.data as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(list) || list.length === 0) return null;

  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i] as { info?: { id?: string; role?: string }; parts?: Array<{ type?: string; text?: string }> };
    const role = m.info?.role;
    if (role !== "assistant") continue;
    const full = assistantTextFromMessage(m);
    const id = m.info?.id;
    if (id && full.trim()) return { id, text: full };
  }
  return null;
}

async function submitPromptAsync(sessionId: string, text: string): Promise<void> {
  const sessionAPI = client.session as typeof client.session & {
    promptAsync?: (input: {
      path: { id: string };
      body: { parts: Array<{ type: "text"; text: string }> };
    }) => Promise<unknown>;
  };

  const body = { parts: [{ type: "text" as const, text }] };
  if (typeof sessionAPI.promptAsync === "function") {
    await Promise.race([
      sessionAPI.promptAsync({ path: { id: sessionId }, body }),
      timeoutAfter(SUBMIT_TIMEOUT_MS, "OpenCode prompt_async submit timed out after " + SUBMIT_TIMEOUT_MS + "ms"),
    ]);
    return;
  }

  const response = await fetch(`${OC_URL}/session/${encodeURIComponent(sessionId)}/prompt_async`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("OpenCode prompt_async failed: HTTP " + response.status + " " + (await response.text()));
}

async function waitForNewAssistantText(sessionId: string, previousID?: string): Promise<string> {
  const pollMs = 2500;
  const started = Date.now();
  let lastSeenID = previousID;

  while (Date.now() - started < RESPONSE_TIMEOUT_MS) {
    await Bun.sleep(pollMs);
    const next = await getLatestAssistantSnapshot(sessionId).catch((e) => {
      console.error("[bridge] messages poll error", e);
      return null;
    });
    if (!next) continue;
    if (next.id === lastSeenID) continue;
    lastSeenID = next.id;
    if (!isPlaceholderResponse(next.text)) return next.text;
  }

  return "";
}

// ─── Get-or-create OpenCode session ──────────────────────────────────────────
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
  if (!supabase || !AGENT_USER_ID) {
    console.warn(
      "[bridge] agent_chats sync skipped session=" +
        sessionId +
        " supabase=" +
        Boolean(supabase) +
        " agentUser=" +
        Boolean(AGENT_USER_ID),
    );
    return;
  }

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
    else console.log("[bridge] agent_chats updated id=" + existing.id + " session=" + sessionId);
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

// ─── Message utilisateur ─────────────────────────────────────────────────────
async function handleMessage(msg: Record<string, unknown>): Promise<void> {
  const chat = msg.chat as { id: number } | undefined;
  const chatId = chat?.id;
  const from = msg.from as { id?: number } | undefined;
  const userId = String(from?.id ?? "");
  const text = ((msg.text as string | undefined) ?? "").trim();

  if (chatId == null || !text) return;
  console.log("[bridge] message chat=" + chatId + " user=" + userId + " text=" + JSON.stringify(text.slice(0, 80)));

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

  let finalText = "";
  const previousAssistant = await getLatestAssistantSnapshot(sessionId).catch(() => null);
  try {
    console.log("[bridge] prompt_async submit session=" + sessionId + " len=" + text.length);
    await submitPromptAsync(sessionId, text);
    console.log("[bridge] prompt_async accepted session=" + sessionId);
  } catch (e) {
    console.error("[bridge] prompt_async submit error", e);
    await sendMessage(chatId, "Erreur OpenCode : " + (e instanceof Error ? e.message : String(e)));
    return;
  }

  finalText = await waitForNewAssistantText(sessionId, previousAssistant?.id);
  if (!finalText || isPlaceholderResponse(finalText)) {
    console.error("[bridge] empty_or_placeholder_response session=" + sessionId);
    await sendMessage(
      chatId,
      "Je n'ai pas reçu de réponse finale de l'agent après 10 minutes. La session reste visible dans l'interface web.",
    );
    return;
  }

  await sendMessage(chatId, finalText.slice(-4000));
  console.log("[bridge] final sent session=" + sessionId + " textLen=" + finalText.length);
}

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

// ─── Long-polling Telegram ───────────────────────────────────────────────────
async function pollLoop(): Promise<void> {
  console.log("[bridge] long-polling Telegram…");
  let offset = 0;
  while (true) {
    try {
      const r = await fetch(`${TG_API}/getUpdates?timeout=50&offset=${offset}`, {
        signal: AbortSignal.timeout(60_000),
      });
      const data = (await r.json()) as { ok: boolean; result?: unknown[] };
      if (!data.ok || !data.result?.length) {
        await Bun.sleep(2000);
        continue;
      }
      for (const upd of data.result) {
        const u = upd as Record<string, unknown>;
        offset = Math.max(offset, Number(u.update_id ?? 0) + 1);
        const mess = u.message as Record<string, unknown> | undefined;
        if (mess?.text) {
          enqueueMessage(mess, Number.isSafeInteger(u.update_id) ? Number(u.update_id) : undefined);
        } else if (mess?.voice || mess?.audio) {
          const chatID = (mess.chat as { id?: number } | undefined)?.id;
          if (chatID != null) {
            await sendMessage(
              chatID,
              "Je ne peux pas encore écouter les vocaux ici. Envoie-moi le texte et je traite la demande.",
            );
          }
        } else if (mess?.document || mess?.photo) {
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

sessions = await loadSessions();
console.log("[bridge] version:", BRIDGE_VERSION, "pid:", process.pid);
console.log("[bridge] sessions chargées:", Object.keys(sessions).length);
console.log("[bridge] allowlist:", ALLOWED.length ? ALLOWED.join(",") : "OUVERT À TOUS");
console.log("[bridge] OPENCODE_URL:", OC_URL);

try {
  const h = await fetch(`${OC_URL}/global/health`, { headers, signal: AbortSignal.timeout(5000) });
  if (!h.ok) throw new Error("HTTP " + h.status);
  console.log("[bridge] ✓ OpenCode health OK");
} catch (e) {
  console.error("[bridge] ✗ OpenCode health:", e instanceof Error ? e.message : e);
  console.error("[bridge] attente 10s puis Telegram quand même…");
  await Bun.sleep(10_000);
}

await pollLoop();
