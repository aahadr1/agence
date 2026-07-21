/**
 * Per-turn callbacks shared between run-query.ts (which owns the transcript
 * and the SSE stream) and the tool/policy layer (which needs to attach tool
 * calls to the right assistant message and gate irreversible ones). Kept in
 * its own module to avoid a circular import between agents/*.ts,
 * tools/mcp-adapter.ts and policy.ts.
 */
export type ToolResult = { ok: true; output: string } | { ok: false; error: string };

export type SessionRuntime = {
  sessionID: string;
  agent: string;
  getCurrentMessageId: () => string;
  onToolStart: (name: string, input: Record<string, unknown>) => Promise<string>; // returns partID
  onToolEnd: (partID: string, result: ToolResult) => Promise<void>;
};
