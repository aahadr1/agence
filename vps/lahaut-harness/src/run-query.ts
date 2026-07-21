/**
 * Orchestrates one user prompt end-to-end: builds Claude Agent SDK options
 * for the session's agent, drains the SDKMessage stream, and translates it
 * into OpenCode-shaped Message/Part records — persisted (store.ts) and
 * pushed live over SSE (events.ts) — so lahaut-ui and the Telegram bridge
 * see the exact same shape OpenCode itself used to produce.
 *
 * Tool-call parts are NOT derived from the raw Anthropic content stream:
 * they're created directly by the MCP tool wrapper (tools/mcp-adapter.ts)
 * at the actual call site via SessionRuntime.onToolStart/onToolEnd, which is
 * simpler and can't drift out of sync with what really ran.
 */
import { query, type Query } from "@anthropic-ai/claude-agent-sdk";
import * as store from "./store";
import { newId } from "./store";
import { publish } from "./events";
import { buildLahautOptions } from "./agents/lahaut";
import { buildAdminOptions } from "./agents/admin";
import type { AssistantMessage, Message, Part, TextPart, ToolPart, UserMessage } from "./types";
import type { SessionRuntime, ToolResult } from "./runtime";

const inFlight = new Map<string, Query>(); // sessionID -> live query handle, for /abort

export function abortSession(sessionID: string): boolean {
  const q = inFlight.get(sessionID);
  if (!q) return false;
  void q.interrupt();
  return true;
}

export async function runPrompt(sessionID: string, agent: string, text: string, modelID?: string): Promise<{ info: Message; parts: Part[] }> {
  const now = Date.now();
  const effectiveModel = modelID || process.env.LAHAUT_MODEL || "claude-sonnet-5";
  const userMessage: UserMessage = {
    id: newId("msg"),
    sessionID,
    role: "user",
    time: { created: now },
    agent,
    model: { providerID: "anthropic", modelID: effectiveModel },
  };
  const userTextPart: TextPart = { id: newId("prt"), sessionID, messageID: userMessage.id, type: "text", text, time: { start: now, end: now } };
  await store.appendMessage(sessionID, userMessage, [userTextPart]);
  publish({ type: "message.updated", properties: { info: userMessage } });
  publish({ type: "message.part.updated", properties: { part: userTextPart } });

  const assistantMessage: AssistantMessage = {
    id: newId("msg"),
    sessionID,
    role: "assistant",
    time: { created: Date.now() },
    parentID: userMessage.id,
    modelID: effectiveModel,
    providerID: "anthropic",
    mode: agent,
    path: { cwd: process.env.LAHAUT_WORKSPACE_DIR ?? "/opt/lahaut-workspace", root: process.env.LAHAUT_WORKSPACE_DIR ?? "/opt/lahaut-workspace" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  };
  const parts: Part[] = [];
  await store.appendMessage(sessionID, assistantMessage, []);
  publish({ type: "message.updated", properties: { info: assistantMessage } });
  await store.touchSession(sessionID, { status: "busy" });
  publish({ type: "session.status", properties: { sessionID, status: { type: "busy" } } });

  let currentTextPart: TextPart | null = null;

  const runtime: SessionRuntime = {
    sessionID,
    agent,
    getCurrentMessageId: () => assistantMessage.id,
    onToolStart: async (name, input) => {
      const part: ToolPart = {
        id: newId("prt"),
        sessionID,
        messageID: assistantMessage.id,
        type: "tool",
        callID: newId("call"),
        tool: name,
        state: { status: "running", input, time: { start: Date.now() } },
      };
      parts.push(part);
      await store.updateMessageParts(assistantMessage.id, parts);
      publish({ type: "message.part.updated", properties: { part } });
      return part.id;
    },
    onToolEnd: async (partID, result: ToolResult) => {
      const idx = parts.findIndex((p) => p.id === partID);
      if (idx === -1) return;
      const prior = parts[idx] as ToolPart;
      const end = Date.now();
      const start = prior.state.status === "running" ? prior.state.time.start : end;
      const updated: ToolPart = {
        ...prior,
        state:
          result.ok
            ? { status: "completed", input: prior.state.input, output: result.output, title: prior.tool, metadata: {}, time: { start, end } }
            : { status: "error", input: prior.state.input, error: result.error, time: { start, end } },
      };
      parts[idx] = updated;
      await store.updateMessageParts(assistantMessage.id, parts);
      publish({ type: "message.part.updated", properties: { part: updated } });
    },
  };

  const claudeResume = await store.getClaudeSessionId(sessionID);
  const options = agent === "admin" ? buildAdminOptions(claudeResume ?? undefined) : await buildLahautOptions(runtime, claudeResume ?? undefined);
  if (modelID) options.model = modelID; // explicit per-request override (e.g. lahaut-ui's model selector)

  const q = query({ prompt: text, options });
  inFlight.set(sessionID, q);

  // A turn can legitimately run long (multi-step tool use), but it must
  // never hang forever: a subprocess stuck on auth (e.g. missing/invalid
  // ANTHROPIC_API_KEY — verified locally: without one, the CLI subprocess
  // sits alive at ~0% CPU indefinitely instead of failing fast, and its own
  // interrupt() control message did not unstick it either) would otherwise
  // wedge the session "busy" forever. Same "coupe-circuit" philosophy as
  // guardedExecute() in the migrated tools (_shared.ts) — a hard ceiling,
  // not a best-effort one.
  const HARD_TIMEOUT_MS = Number(process.env.LAHAUT_TURN_TIMEOUT_MS ?? 10 * 60_000);
  let timedOut = false;

  const drain = (async () => {
    for await (const msg of q) {
      if ((msg as any).session_id) {
        await store.touchSession(sessionID, { claude_session_id: (msg as any).session_id });
      }

      if (msg.type === "assistant") {
        const content = (msg.message as any)?.content ?? [];
        for (const block of content) {
          if (block?.type !== "text" || !block.text) continue;
          if (!currentTextPart) {
            currentTextPart = { id: newId("prt"), sessionID, messageID: assistantMessage.id, type: "text", text: block.text, time: { start: Date.now() } };
            parts.push(currentTextPart);
          } else {
            currentTextPart.text += block.text;
          }
          await store.updateMessageParts(assistantMessage.id, parts);
          publish({ type: "message.part.updated", properties: { part: currentTextPart } });
        }
      }

      if (msg.type === "result") {
        assistantMessage.time.completed = Date.now();
        assistantMessage.cost = (msg as any).total_cost_usd ?? 0;
        const usage = (msg as any).usage ?? {};
        assistantMessage.tokens = {
          input: usage.input_tokens ?? 0,
          output: usage.output_tokens ?? 0,
          reasoning: 0,
          cache: { read: usage.cache_read_input_tokens ?? 0, write: usage.cache_creation_input_tokens ?? 0 },
        };
        assistantMessage.finish = (msg as any).subtype ?? "success";
        if ((msg as any).is_error) {
          assistantMessage.error = { name: "UnknownError", data: { message: (msg as any).result ?? "error" } };
        }
      }
    }
  })();

  drain.catch(() => {}); // a rejection surfacing after the race below (post-timeout) must not become an unhandled rejection

  const timeout = new Promise<void>((resolve) => {
    setTimeout(() => {
      timedOut = true;
      resolve();
    }, HARD_TIMEOUT_MS);
  });

  try {
    await Promise.race([drain, timeout]);
    if (timedOut) {
      void q.interrupt().catch(() => {}); // best-effort; do not wait on it
      assistantMessage.time.completed = Date.now();
      assistantMessage.error = { name: "UnknownError", data: { message: `Turn exceeded ${Math.round(HARD_TIMEOUT_MS / 1000)}s — aborted.` } };
      assistantMessage.finish = "timeout";
    }
  } catch (e) {
    // A thrown query() (missing/invalid ANTHROPIC_API_KEY, subprocess spawn
    // failure, etc.) must never leave the session stuck "busy" forever with
    // a dangling assistant message — surface it as a normal error result.
    const message = e instanceof Error ? e.message : String(e);
    assistantMessage.time.completed = Date.now();
    assistantMessage.error = { name: "UnknownError", data: { message } };
    assistantMessage.finish = "error";
  } finally {
    inFlight.delete(sessionID);
  }

  if (currentTextPart) (currentTextPart as TextPart).time!.end = Date.now();
  await store.updateMessageInfo(assistantMessage.id, assistantMessage);
  publish({ type: "message.updated", properties: { info: assistantMessage } });
  await store.touchSession(sessionID, { status: "idle" });
  publish({ type: "session.status", properties: { sessionID, status: { type: "idle" } } });
  publish({ type: "session.idle", properties: { sessionID } });

  return { info: assistantMessage, parts };
}
