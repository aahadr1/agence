import { tool } from "../shim";
import { guardedExecute } from "./_shared";

const BRIDGE_URL = () => process.env.MAC_BRIDGE_URL || "http://127.0.0.1:19998";
async function callBridge(path: string, body: Record<string, unknown>, timeoutMs = 60_000): Promise<any> {
  const base = BRIDGE_URL();
  try {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-token": process.env.MAC_BRIDGE_TOKEN || "" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: `Bridge Mac injoignable (${base}). Mac allumé + tunnel actif ? ${e instanceof Error ? e.message : String(e)}` };
  }
}

export default tool({
  description:
    "MODE LOCAL — Lit un fichier SUR LE MAC d'Aaron. Chemin absolu ou ~ (ex: '~/Downloads/notes.txt', " +
    "'/Users/aaron/lahaut-workspace/leads.csv'). Max 5 Mo. Pour lister un dossier, utilise plutôt macos_exec avec 'ls'.",
  args: {
    path: tool.schema.string().describe("Chemin du fichier sur le Mac (absolu ou ~)"),
  },
  execute: guardedExecute("macos_read", 120_000, async (args: any) => {
    const r = await callBridge("/read", { path: args.path });
    if (!r.ok) return `❌ ${r.error || "lecture impossible"}`;
    return `📄 ${r.path} (${r.size} octets)\n\n${r.content}`;
  }),
});
