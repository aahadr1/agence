/**
 * Human-approval ("ask") flow for irreversible tool calls — reuses OpenCode's
 * own permission wire shape so lahaut-ui's existing approval widget (and any
 * Telegram-side relay) keeps working unchanged: a `permission.updated` SSE
 * event is emitted, the human answers via
 * `POST /session/:id/permissions/:permissionId`, and the pending `canUseTool`
 * call in policy.ts resolves.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publish } from "./events";
import { newId } from "./store";
import type { Permission } from "./types";

let _client: SupabaseClient | null = null;
function db(): SupabaseClient {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY manquants");
  _client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

export type PermissionResponse = "once" | "always" | "reject";

const pending = new Map<string, (response: PermissionResponse) => void>();
// tools the human has already blanket-approved ("always") for a given session,
// so a burst of calls to the same irreversible tool doesn't re-prompt every time
const alwaysApproved = new Map<string, Set<string>>(); // sessionId -> toolNames

export function isAlwaysApproved(sessionId: string, toolName: string): boolean {
  return alwaysApproved.get(sessionId)?.has(toolName) ?? false;
}

/**
 * Raises a permission request and waits (up to `timeoutMs`) for a human
 * response. Times out to `reject` — an irreversible action must never hang
 * open indefinitely and never fail open.
 */
export async function requestPermission(args: {
  sessionID: string;
  messageID: string;
  callID?: string;
  toolName: string;
  title: string;
  input: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<PermissionResponse> {
  const id = newId("prm");
  const permission: Permission = {
    id,
    type: args.toolName,
    sessionID: args.sessionID,
    messageID: args.messageID,
    callID: args.callID,
    title: args.title,
    metadata: { input: args.input },
    time: { created: Date.now() },
  };

  await db().from("harness_permissions").insert({
    id,
    session_id: args.sessionID,
    message_id: args.messageID,
    call_id: args.callID ?? null,
    tool_name: args.toolName,
    title: args.title,
    input: args.input,
    status: "pending",
    created_at: new Date().toISOString(),
  });

  publish({ type: "permission.updated", properties: permission });

  const timeoutMs = args.timeoutMs ?? 15 * 60_000; // 15 min — a human may be away, but never forever
  return new Promise<PermissionResponse>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve("reject");
    }, timeoutMs);
    pending.set(id, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

export async function respondPermission(sessionId: string, permissionId: string, response: PermissionResponse): Promise<boolean> {
  const resolver = pending.get(permissionId);
  if (!resolver) return false;
  pending.delete(permissionId);

  await db()
    .from("harness_permissions")
    .update({ status: response, resolved_at: new Date().toISOString() })
    .eq("id", permissionId);

  if (response === "always") {
    const { data } = await db().from("harness_permissions").select("tool_name").eq("id", permissionId).maybeSingle();
    const toolName = data?.tool_name as string | undefined;
    if (toolName) {
      const set = alwaysApproved.get(sessionId) ?? new Set<string>();
      set.add(toolName);
      alwaysApproved.set(sessionId, set);
    }
  }

  publish({ type: "permission.replied", properties: { sessionID: sessionId, permissionID: permissionId, response } });
  resolver(response);
  return true;
}
