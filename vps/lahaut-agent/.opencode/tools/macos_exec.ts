import { tool } from "@opencode-ai/plugin";

// Bridge = petit serveur sur le Mac d'Aaron, joignable via un tunnel SSH reverse
// sur 127.0.0.1:19998 (voir mac-mcp/). Donne un accès LOCAL au Mac + IP résidentielle.
const BRIDGE_URL = () => process.env.MAC_BRIDGE_URL || "http://127.0.0.1:19998";
const BRIDGE_TOKEN = () => process.env.MAC_BRIDGE_TOKEN || "";

export async function callBridge(
  path: string,
  body: Record<string, unknown>,
  timeoutMs = 120_000,
): Promise<any> {
  const base = BRIDGE_URL();
  try {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-token": BRIDGE_TOKEN() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return await res.json();
  } catch (e) {
    return {
      ok: false,
      error:
        `Bridge Mac injoignable (${base}). Vérifie que le Mac est allumé, connecté au wifi, ` +
        `et que le tunnel tourne (LaunchAgent com.lahaut.bridge). Détail: ${
          e instanceof Error ? e.message : String(e)
        }`,
    };
  }
}

export default tool({
  description:
    "MODE LOCAL — Exécute une commande shell SUR LE MAC d'Aaron (pas sur le VPS). " +
    "Le Mac est toujours allumé, connecté en wifi → sortie réseau via IP RÉSIDENTIELLE " +
    "(idéal pour scraper sans être bloqué). Accès complet SAUF blocklist destructive " +
    "(sudo, rm -rf /, dd, mkfs, shutdown, fork bomb). Ex: 'curl -s https://api.ipify.org', " +
    "'ls ~/Downloads', 'osascript -e ...', 'python3 script.py'. Timeout 60s par défaut.",
  args: {
    command: tool.schema.string().describe("Commande shell à lancer sur le Mac"),
    timeout: tool.schema
      .number()
      .optional()
      .describe("Timeout en ms (défaut 60000, max 300000)"),
  },
  async execute(args) {
    const r = await callBridge(
      "/exec",
      { command: args.command, timeout: args.timeout },
      Math.min((args.timeout ?? 60_000) + 30_000, 320_000),
    );
    if (!r.ok) {
      return `❌ ${r.blocked ? "Bloqué (garde-fou) : " : ""}${r.error || "échec inconnu"}`;
    }
    let out = `exit=${r.exitCode}${r.timedOut ? " (TIMEOUT)" : ""}\n`;
    if (r.stdout) out += r.stdout;
    if (r.stderr) out += `\n[stderr]\n${r.stderr}`;
    return out.trim() || "(aucune sortie)";
  },
});
