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
    "MODE LOCAL — Écrit un fichier SUR LE MAC d'Aaron (crée les dossiers parents au besoin). " +
    "Chemin absolu ou ~ (ex: '~/lahaut-workspace/export.csv'). Utilise append=true pour ajouter à la fin.",
  args: {
    path: tool.schema.string().describe("Chemin du fichier à écrire sur le Mac (absolu ou ~)"),
    content: tool.schema.string().describe("Contenu à écrire"),
    append: tool.schema.boolean().optional().describe("true = ajoute à la fin au lieu d'écraser"),
  },
  execute: guardedExecute("macos_write", 120_000, async (args: any) => {
    const r = await callBridge("/write", { path: args.path, content: args.content, append: args.append });
    if (!r.ok) return `❌ ${r.error || "écriture impossible"}`;
    return `✅ ${r.appended ? "Ajouté à" : "Écrit"} ${r.path} (${r.size} octets)`;
  }),
});
