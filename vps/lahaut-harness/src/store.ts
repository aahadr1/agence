/**
 * Durable session/transcript persistence (Supabase, migration 046).
 * The Claude Agent SDK gives model continuity natively via `resume:
 * claude_session_id`; this store keeps the OpenCode-shaped transcript
 * (Message/Part) so session.messages() can replay history to lahaut-ui and
 * the Telegram bridge exactly as OpenCode itself used to.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Message, Part, Session, SessionStatus } from "./types";

let _client: SupabaseClient | null = null;
function db(): SupabaseClient {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY manquants");
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
}

const DIRECTORY = process.env.LAHAUT_WORKSPACE_DIR ?? "/opt/lahaut-workspace";

export async function createSession(agent: string, title?: string): Promise<Session> {
  const id = newId("ses");
  const now = new Date().toISOString();
  const { error } = await db().from("harness_sessions").insert({
    id,
    agent,
    directory: DIRECTORY,
    title: title ?? null,
    status: "idle",
    created_at: now,
    updated_at: now,
  });
  if (error) throw new Error(`createSession: ${error.message}`);
  return toSession({ id, agent, directory: DIRECTORY, title, created_at: now, updated_at: now });
}

export async function getSession(id: string): Promise<Session | null> {
  const { data, error } = await db().from("harness_sessions").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(`getSession: ${error.message}`);
  return data ? toSession(data) : null;
}

export async function listSessions(): Promise<Session[]> {
  const { data, error } = await db().from("harness_sessions").select("*").order("updated_at", { ascending: false }).limit(200);
  if (error) throw new Error(`listSessions: ${error.message}`);
  return (data ?? []).map(toSession);
}

export async function deleteSession(id: string): Promise<void> {
  const { error } = await db().from("harness_sessions").delete().eq("id", id);
  if (error) throw new Error(`deleteSession: ${error.message}`);
}

export async function touchSession(id: string, patch: { title?: string; claude_session_id?: string; status?: SessionStatus["type"] }): Promise<void> {
  const { error } = await db()
    .from("harness_sessions")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(`touchSession: ${error.message}`);
}

export async function getClaudeSessionId(id: string): Promise<string | null> {
  const { data, error } = await db().from("harness_sessions").select("claude_session_id").eq("id", id).maybeSingle();
  if (error) throw new Error(`getClaudeSessionId: ${error.message}`);
  return data?.claude_session_id ?? null;
}

function toSession(row: any): Session {
  return {
    id: row.id,
    title: row.title ?? "",
    agent: row.agent,
    directory: row.directory,
    time: { created: Date.parse(row.created_at), updated: Date.parse(row.updated_at) },
    version: "harness-0.1.0",
  };
}

export async function appendMessage(sessionId: string, info: Message, parts: Part[]): Promise<void> {
  const { error } = await db().from("harness_messages").insert({
    id: info.id,
    session_id: sessionId,
    role: info.role,
    info,
    parts,
    created_at: new Date().toISOString(),
  });
  if (error) throw new Error(`appendMessage: ${error.message}`);
}

export async function updateMessageParts(messageId: string, parts: Part[]): Promise<void> {
  const { error } = await db().from("harness_messages").update({ parts }).eq("id", messageId);
  if (error) throw new Error(`updateMessageParts: ${error.message}`);
}

export async function updateMessageInfo(messageId: string, info: Message): Promise<void> {
  const { error } = await db().from("harness_messages").update({ info }).eq("id", messageId);
  if (error) throw new Error(`updateMessageInfo: ${error.message}`);
}

export async function listMessages(sessionId: string): Promise<Array<{ info: Message; parts: Part[] }>> {
  const { data, error } = await db()
    .from("harness_messages")
    .select("info, parts")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(`listMessages: ${error.message}`);
  return (data ?? []).map((r) => ({ info: r.info as Message, parts: (r.parts ?? []) as Part[] }));
}
