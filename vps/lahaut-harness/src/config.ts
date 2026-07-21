/**
 * GET /config/providers — lahaut-ui's model selector calls this on load; an
 * empty/missing response is why it showed no models. This harness doesn't
 * have OpenCode's multi-provider config system (deepseek/gemini/opencode.ai
 * zen/etc) — model auth is a single Anthropic-format endpoint
 * (ANTHROPIC_API_KEY, optionally ANTHROPIC_BASE_URL for a gateway; see
 * README.md "Model auth"). This is a minimal, honest listing of the Claude
 * models that endpoint actually serves, not a reimplementation of
 * OpenCode's provider registry.
 */
/** The sole two models approved for the LaHaut UI and runtime. */
export const MODEL_IDS = ["claude-opus-4-8", "claude-sonnet-5"] as const;
export type AllowedModelID = (typeof MODEL_IDS)[number];

export function isAllowedModelID(value: string | undefined): value is AllowedModelID {
  return Boolean(value && (MODEL_IDS as readonly string[]).includes(value));
}

function model(id: string, name: string) {
  return {
    id,
    providerID: "anthropic",
    api: { id, url: process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com", npm: "@anthropic-ai/claude-agent-sdk" },
    name,
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 200000, output: 32000 },
    status: "active" as const,
    options: {},
    headers: {},
  };
}

export function getProviders() {
  return {
    providers: [
      {
        id: "anthropic",
        name: "Anthropic",
        source: "env" as const,
        env: ["ANTHROPIC_API_KEY"],
        options: {},
        models: {
          "claude-opus-4-8": model("claude-opus-4-8", "Claude Opus 4.8"),
          "claude-sonnet-5": model("claude-sonnet-5", "Claude Sonnet 5"),
        },
      },
    ],
    default: { anthropic: process.env.LAHAUT_MODEL || "claude-sonnet-5" },
  };
}

export const KNOWN_MODEL_IDS: readonly string[] = MODEL_IDS;
