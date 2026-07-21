/**
 * Code-level tool policy for the lahaut business agent — replaces
 * opencode.json's `permission` block with an actual enforcement point
 * (Claude Agent SDK's `canUseTool`), per agent. Three tiers:
 *
 *  - deny:  never registered as an MCP tool for this agent at all (safest
 *           possible deny — nothing to bypass at runtime). Mirrors
 *           opencode.json: bash/external_directory/macos_read/write/exec/
 *           info/browser were "deny" for the lahaut agent.
 *  - ask:   registered, but every call blocks on a human approval via the
 *           permission.updated/reply flow (permissions.ts) before running.
 *           This is the one place this migration is *stricter* than the
 *           OpenCode config it replaces: mac_automate (drives the Mac
 *           bridge — iMessage, app control, arbitrary local automation) was
 *           blanket "allow" in opencode.json. The goal explicitly calls for
 *           irreversible actions to sit behind code-level approval, not
 *           prompt wording, so it moved to "ask" here.
 *  - allow: everything else — read/write against our own Supabase-backed
 *           business data (leads, CRM, calendar, offers…), which is
 *           reversible internal state, not an external side effect.
 *
 * campaign_start only persists an internal, resumable prospecting plan
 * (no message leaves the building); outbound_campaigns' own tool
 * description already hard-codes "tu ne lances JAMAIS d'envoi" — the actual
 * send lives in the Next.js Outbound UI/worker, behind a human, outside the
 * agent entirely. So neither needs an extra ask-gate here — verified by
 * reading both tool implementations rather than assumed.
 */
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { requestPermission, isAlwaysApproved } from "./permissions";
import type { SessionRuntime } from "./runtime";

export const DENIED_TOOLS = new Set([
  "macos_exec",
  "macos_read",
  "macos_write",
  "macos_info",
  "macos_browser",
]);

export const ASK_TOOLS = new Set(["mac_automate"]);

export function toolTitle(toolName: string, input: Record<string, unknown>): string {
  switch (toolName) {
    case "mac_automate":
      return `Exécuter une automatisation Mac (${String(input.action ?? input.task ?? "action")})`;
    default:
      return `Exécuter ${toolName}`;
  }
}

/**
 * Builds the `canUseTool` handler for a given harness session. Deny-listed
 * tools are also excluded from mcpServers registration (see
 * tools/mcp-adapter.ts) — this is a second, redundant layer, not the only
 * one, matching this codebase's existing "coupe-circuit" philosophy of
 * never relying on a single guard for something that can't be undone.
 */
export function makeCanUseTool(runtime: SessionRuntime): CanUseTool {
  const { sessionID } = runtime;
  return async (toolName, input) => {
    const bareName = toolName.replace(/^mcp__lahaut__/, "");

    if (DENIED_TOOLS.has(bareName)) {
      return { behavior: "deny", message: `${bareName} est désactivé pour l'agent business (accès Mac brut réservé à l'agent local).` };
    }

    if (ASK_TOOLS.has(bareName) && !isAlwaysApproved(sessionID, bareName)) {
      const response = await requestPermission({
        sessionID,
        messageID: runtime.getCurrentMessageId(),
        toolName: bareName,
        title: toolTitle(bareName, input),
        input,
      });
      if (response === "reject") {
        return { behavior: "deny", message: "Refusé par l'utilisateur (ou délai d'approbation dépassé)." };
      }
      return { behavior: "allow", updatedInput: input };
    }

    return { behavior: "allow", updatedInput: input };
  };
}
