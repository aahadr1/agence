/**
 * HTTP+SSE entrypoint. Implements the subset of OpenCode's REST/SSE API that
 * lahaut-ui (OpenCode's own web frontend, rebranded) and the Telegram bridge
 * actually call — verified against the deployed app.js bundle and
 * telegram/bridge.ts, not guessed from the full OpenCode API surface (which
 * also includes PTY/LSP/VCS/TUI-control endpoints no business client here
 * uses). Session state and transcripts are Supabase-backed (store.ts); the
 * Claude Agent SDK subprocess supplies the actual agent loop per prompt
 * (run-query.ts).
 */
import * as store from "./store";
import { sseStream } from "./events";
import { runPrompt, abortSession } from "./run-query";
import { respondPermission, type PermissionResponse } from "./permissions";
import { newId } from "./store";
import { getProviders } from "./config";

const PORT = Number(process.env.PORT ?? 4098);
const HOSTNAME = process.env.HOSTNAME ?? "127.0.0.1";

function json(data: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
}

function notFound(message = "not found"): Response {
  return json({ message }, { status: 404 });
}

Bun.serve({
  port: PORT,
  hostname: HOSTNAME,
  idleTimeout: 0, // long-running prompts and the /event SSE stream must never be killed by an idle timeout
  async fetch(req) {
    const url = new URL(req.url);
    const { pathname } = url;
    const method = req.method;

    try {
      // ── health / discovery ──────────────────────────────────────────────
      if (method === "GET" && pathname === "/global/health") {
        return json({ ok: true, harness: "lahaut-harness", version: "0.1.0" });
      }

      if (method === "GET" && pathname === "/app/agents") {
        return json([
          { name: "lahaut", description: "Agent principal LaHaut — prospection B2B et opérations agence." },
          { name: "admin", description: "Agent admin (code, infra) — préset Claude Code officiel." },
        ]);
      }

      if (method === "GET" && (pathname === "/event" || pathname === "/global/event")) {
        return sseStream();
      }

      if (method === "GET" && pathname === "/config/providers") {
        return json(getProviders());
      }

      if (method === "GET" && pathname === "/command") {
        return json([]); // no custom slash commands defined for this harness yet
      }

      // ── sessions ─────────────────────────────────────────────────────────
      if (method === "GET" && pathname === "/session") {
        return json(await store.listSessions());
      }

      if (method === "POST" && pathname === "/session") {
        const body = await req.json().catch(() => ({}));
        const agent = typeof body?.agent === "string" ? body.agent : "lahaut";
        const session = await store.createSession(agent, body?.title);
        return json(session);
      }

      const sessionMatch = pathname.match(/^\/session\/([^/]+)(\/.*)?$/);
      if (sessionMatch) {
        const sessionID = decodeURIComponent(sessionMatch[1]);
        const rest = sessionMatch[2] ?? "";

        if (method === "GET" && rest === "") {
          const session = await store.getSession(sessionID);
          return session ? json(session) : notFound("session not found");
        }

        if (method === "DELETE" && rest === "") {
          await store.deleteSession(sessionID);
          return json(true);
        }

        if (method === "GET" && rest === "/message") {
          return json(await store.listMessages(sessionID));
        }

        if (method === "POST" && (rest === "/message" || rest === "/prompt_async")) {
          const body = await req.json().catch(() => ({}));
          const session = await store.getSession(sessionID);
          if (!session) return notFound("session not found");
          const agent = typeof body?.agent === "string" ? body.agent : session.agent;
          const parts = Array.isArray(body?.parts) ? body.parts : [];
          const text = parts
            .filter((p: any) => p?.type === "text" && typeof p.text === "string")
            .map((p: any) => p.text)
            .join("\n\n");
          if (!text.trim()) return json({ message: "empty prompt (only text parts are supported by this harness)" }, { status: 400 });
          const modelID = typeof body?.model?.modelID === "string" ? body.model.modelID : undefined;

          if (rest === "/prompt_async") {
            // Fire-and-forget: lahaut-ui's actual send path (confirmed from the
            // deployed bundle — it does NOT wait on this call, it renders
            // entirely off message.updated/message.part.updated SSE events).
            // Errors can't be returned synchronously here; runPrompt already
            // publishes an errored message.updated on failure instead of
            // throwing silently, so the UI still sees a result either way.
            void runPrompt(sessionID, agent, text, modelID).catch((e) => {
              console.error(`[lahaut-harness] prompt_async ${sessionID} failed:`, e instanceof Error ? e.message : e);
            });
            return json({ ok: true });
          }

          const result = await runPrompt(sessionID, agent, text, modelID);
          return json(result);
        }

        if (method === "POST" && rest === "/abort") {
          const ok = abortSession(sessionID);
          return json(ok);
        }

        const permMatch = rest.match(/^\/permissions\/([^/]+)$/);
        if (method === "POST" && permMatch) {
          const permissionID = decodeURIComponent(permMatch[1]);
          const body = await req.json().catch(() => ({}));
          const response = (body?.response ?? "once") as PermissionResponse;
          const ok = await respondPermission(sessionID, permissionID, response);
          return json(ok);
        }
      }

      return notFound();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error(`[lahaut-harness] ${method} ${pathname} failed:`, message);
      return json({ message }, { status: 500 });
    }
  },
});

console.log(`lahaut-harness listening on http://${HOSTNAME}:${PORT}`);
if (!process.env.ANTHROPIC_API_KEY) {
  console.warn(
    "[lahaut-harness] ANTHROPIC_API_KEY is not set — the harness will start (REST/SSE/session endpoints all work) " +
      "but query() calls will fail until a model credential is configured (ANTHROPIC_API_KEY, optionally with " +
      "ANTHROPIC_BASE_URL for a gateway — see README.md 'Model auth').",
  );
}
if (process.env.ANTHROPIC_BASE_URL) {
  console.log(`[lahaut-harness] Using ANTHROPIC_BASE_URL=${process.env.ANTHROPIC_BASE_URL} instead of the default Anthropic API endpoint.`);
}
