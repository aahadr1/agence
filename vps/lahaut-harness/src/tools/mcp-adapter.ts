/**
 * Loads every migrated `.opencode/tools/*.ts` file (copied verbatim from the
 * VPS workspace, only their `@opencode-ai/plugin` import rewritten to
 * ./shim.ts) and registers each one as an in-process MCP tool via the Claude
 * Agent SDK's `tool()` + `createSdkMcpServer()`. This is the mechanical part
 * of the migration: business logic, args schema and execute() are untouched.
 */
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tool as sdkTool, createSdkMcpServer, type McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import type { OpencodeToolConfig } from "./shim";
import { DENIED_TOOLS } from "../policy";
import type { SessionRuntime } from "../runtime";

const TOOLS_DIR = fileURLToPath(new URL("./opencode/", import.meta.url));

export type LoadedTool = { name: string; config: OpencodeToolConfig };

export async function loadOpencodeTools(): Promise<LoadedTool[]> {
  const files = readdirSync(TOOLS_DIR).filter((f) => f.endsWith(".ts") && !f.startsWith("_"));
  const tools: LoadedTool[] = [];
  for (const file of files) {
    const name = file.replace(/\.ts$/, "");
    if (DENIED_TOOLS.has(name)) continue; // never even loaded for the business agent
    const mod = (await import(`./opencode/${file}`)) as { default?: OpencodeToolConfig };
    if (!mod?.default?.execute) continue;
    tools.push({ name, config: mod.default });
  }
  return tools;
}

/**
 * Builds a fresh MCP server bound to one session's runtime. Cheap enough to
 * construct per query() call. Each call is wrapped so a `tool` Part
 * (pending → completed/error, with input/output) is persisted and pushed
 * over SSE exactly like the OpenCode server used to — the ToolPart state is
 * derived here, at the actual call site, instead of being reverse-engineered
 * from the raw Anthropic message stream.
 */
export function buildLahautMcpServer(runtime: SessionRuntime, tools: LoadedTool[]): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: "lahaut",
    version: "1.0.0",
    tools: tools.map(({ name, config }) =>
      sdkTool(name, config.description, config.args, async (args) => {
        const partID = await runtime.onToolStart(name, args as Record<string, unknown>);
        try {
          const text = await config.execute(args as any, { sessionID: runtime.sessionID, agent: runtime.agent, callID: partID });
          await runtime.onToolEnd(partID, { ok: true, output: text });
          return { content: [{ type: "text", text }] };
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          await runtime.onToolEnd(partID, { ok: false, error: message });
          return { content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true };
        }
      }),
    ),
  });
}
