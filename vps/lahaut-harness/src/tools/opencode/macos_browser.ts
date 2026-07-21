import { tool } from "../shim";
import { guardedExecute } from "./_shared";

const BRIDGE_URL = () => process.env.MAC_BRIDGE_URL || "http://127.0.0.1:19998";
async function callBridge(path: string, body: Record<string, unknown>, timeoutMs = 90_000): Promise<any> {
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

function shq(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

export default tool({
  description:
    "MODE LOCAL — Récupère une page web DEPUIS LE MAC (donc via IP RÉSIDENTIELLE, non bloquée). " +
    "action='fetch' : télécharge l'URL avec curl et renvoie le HTML/texte (par défaut). " +
    "action='open' : ouvre l'URL dans le navigateur du Mac (utile pour une session visuelle/login). " +
    "Pour un vrai pilotage de navigateur (clics, JS), utilise plutôt le MCP playwright avec SCRAPE_PROXY_URL.",
  args: {
    url: tool.schema.string().describe("URL à charger (https://...)"),
    action: tool.schema.string().optional().describe("'fetch' (défaut) ou 'open'"),
  },
  execute: guardedExecute("macos_browser", 150_000, async (args: any) => {
    const url = args.url;
    if (!/^https?:\/\//i.test(url)) return "❌ URL invalide (doit commencer par http:// ou https://)";
    const action = args.action === "open" ? "open" : "fetch";

    if (action === "open") {
      const r = await callBridge("/exec", { command: `open ${shq(url)}` }, 30_000);
      if (!r.ok) return `❌ ${r.error}`;
      return `✅ Ouvert dans le navigateur du Mac : ${url}`;
    }

    // fetch : curl depuis le Mac → sortie IP résidentielle
    const cmd =
      `curl -sL --max-time 45 -A ` +
      shq("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36") +
      ` ${shq(url)}`;
    const r = await callBridge("/exec", { command: cmd, timeout: 60_000 }, 75_000);
    if (!r.ok) return `❌ ${r.error}`;
    const html = (r.stdout || "").slice(0, 100_000);
    return `🌐 ${url} (via IP résidentielle du Mac, exit=${r.exitCode})\n\n${html || "(vide)"}`;
  }),
});
