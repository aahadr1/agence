/**
 * Drop-in replacement for `@opencode-ai/plugin`'s `tool()` factory + `tool.schema`
 * namespace, backed by the exact zod instance this harness's own MCP registration
 * uses (the Agent SDK's `tool()` wants zod v4 raw-shape values — reusing
 * @opencode-ai/plugin's own bundled zod copy risks a second, un-deduped zod
 * module instance). This lets the ~50 existing `.opencode/tools/*.ts` files be
 * copied into tools/opencode/ with their `import { tool } from "@opencode-ai/plugin"`
 * line rewritten to point here — everything else (business logic, args, execute)
 * is untouched.
 */
import { z } from "zod";

export type OpencodeToolConfig<Args extends Record<string, z.ZodTypeAny> = Record<string, z.ZodTypeAny>> = {
  description: string;
  args: Args;
  execute: (args: { [K in keyof Args]: z.infer<Args[K]> }, ctx: OpencodeToolContext) => Promise<string>;
};

export type OpencodeToolContext = {
  sessionID: string;
  agent: string;
  callID?: string;
};

function toolFactory<Args extends Record<string, z.ZodTypeAny>>(config: OpencodeToolConfig<Args>): OpencodeToolConfig<Args> {
  return config;
}

export const tool = Object.assign(toolFactory, { schema: z });
