/**
 * LaHaut business/ops agent — custom system prompt (NOT the claude_code
 * preset). This agent has a different identity, UI, permission model and
 * job from a coding CLI, so it gets its own concise prompt built from the
 * existing workspace docs (AGENTS.md + this agent's own frontmatter'd
 * lahaut.md) rather than a scraped/merged Claude Code prompt. Those files
 * stay the durable source of truth — this module just loads and wires them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { loadOpencodeTools, buildLahautMcpServer, type LoadedTool } from "../tools/mcp-adapter";
import { makeCanUseTool } from "../policy";
import type { SessionRuntime } from "../runtime";

const WORKSPACE_DIR = process.env.LAHAUT_WORKSPACE_DIR ?? "/opt/lahaut-workspace";

function stripFrontmatter(md: string): string {
  return md.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

function readSafe(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

let _cachedTools: LoadedTool[] | null = null;
async function tools(): Promise<LoadedTool[]> {
  if (!_cachedTools) _cachedTools = await loadOpencodeTools();
  return _cachedTools;
}

export function buildLahautSystemPrompt(): string {
  const agentsMd = readSafe(join(WORKSPACE_DIR, "AGENTS.md"));
  const lahautMd = stripFrontmatter(readSafe(join(WORKSPACE_DIR, ".opencode/agents/lahaut.md")));
  const parts = [
    "Tu es l'agent LaHaut — prospection B2B et opérations pour l'agence LaHaut. " +
      "Tu n'es pas un CLI de code : tu n'as accès à aucun outil shell/fichier système. " +
      "Ton seul accès au monde passe par les outils métier listés ci-dessous (Supabase, CRM, recherche, bridge Mac/mobile).",
    agentsMd,
    lahautMd,
  ].filter(Boolean);
  return parts.join("\n\n---\n\n");
}

export async function buildLahautOptions(runtime: SessionRuntime, resume?: string): Promise<Options> {
  const loadedTools = await tools();
  const mcpServer = buildLahautMcpServer(runtime, loadedTools);

  return {
    cwd: WORKSPACE_DIR,
    systemPrompt: buildLahautSystemPrompt(),
    // Only the built-in Skill tool — no Bash/Read/Edit/Grep/etc for the
    // business agent. Skill itself is needed to invoke the workspace's own
    // skills (web-navigation, lead-scoring, lead-enrichment, lead-discovery),
    // which live in .claude/skills/ (mirrored from .opencode/skills/ — see
    // scripts/sync-workspace-skills.sh) since that's the fixed convention
    // path the SDK discovers skills from; there's no configurable directory.
    tools: ["Skill"],
    // NOT 'all': that also enables every generic Claude-Code-bundled skill
    // (security-review, simplify, update-config, keybindings-help, init,
    // review, claude-api, run, loop, dataviz, deep-research,
    // fewer-permission-prompts — confirmed via a live test) — none relevant
    // to a business/prospection agent, several actively invite off-task
    // behavior (e.g. "update-config" implies touching permission settings).
    // Named list keeps only this workspace's own skills.
    skills: ["lead-discovery", "lead-enrichment", "lead-scoring", "web-navigation"],
    // Needed for skill discovery from .claude/skills/ under cwd. There's no
    // .claude/settings.json or CLAUDE.md in the workspace (verified), so
    // this doesn't pull in anything beyond the skills themselves.
    settingSources: ["project"],
    mcpServers: { lahaut: mcpServer },
    // Deliberately NOT setting allowedTools here: the SDK auto-approves any
    // bare-listed tool name before canUseTool is ever consulted (confirmed
    // locally — it logs CLAUDE_SDK_CAN_USE_TOOL_SHADOWED and silently skips
    // the callback), which would make the mac_automate ask-gate in
    // policy.ts a no-op. Leaving allowedTools unset means every MCP tool
    // call falls through to canUseTool, which is where deny/ask/allow is
    // actually decided.
    canUseTool: makeCanUseTool(runtime),
    permissionMode: "default",
    resume,
    // NEVER leave this undefined: with ANTHROPIC_BASE_URL=deepkey.top, the
    // SDK's built-in "default" model id is not one deepkey maps for our key,
    // and it silently mis-routes to a Chinese fallback model that returns
    // garbage ("执行工具任务"). Always send an explicit, deepkey-recognized
    // Claude id. Per-turn UI/Telegram model selection still overrides this
    // in run-query.ts.
    model: process.env.LAHAUT_MODEL || "claude-sonnet-5",
    fallbackModel: process.env.LAHAUT_FALLBACK_MODEL || undefined,
  };
}

/** The model actually used when no per-turn override is supplied. Kept in one
 *  place so run-query's transcript records match what the SDK is sent. */
export const DEFAULT_LAHAUT_MODEL = process.env.LAHAUT_MODEL || "claude-sonnet-5";
