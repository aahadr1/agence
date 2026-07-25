import { tool } from "@opencode-ai/plugin";
import { webSearchBridge } from "./_bridge";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Recherche Google (ou Bing) exécutée depuis l'IP RÉSIDENTIELLE du Mac → PAS de CAPTCHA, résultats réels " +
    "(impossible depuis un datacenter). Renvoie titre, URL et extrait pour chaque résultat organique. " +
    "Utiliser les opérateurs Google (site:, \"...\", intitle:) pour cibler. Ex: 'site:linkedin.com/in Jean Durand Nancy'.",
  args: {
    query: tool.schema.string().describe("Requête Google, opérateurs autorisés"),
    max_results: tool.schema.number().default(8).describe("Nombre de résultats (1-20)"),
    engine: tool.schema.enum(["google", "bing"]).default("google").describe("Moteur"),
  },
  async execute(args) {
    try {
      const r: any = await webSearchBridge(
        args.query,
        Math.min(Math.max(args.max_results ?? 8, 1), 20),
        args.engine ?? "google",
      );
      if (r.captcha) return S({ warning: "CAPTCHA rencontré (rare) — réessayer.", results: r.results ?? [] });
      return S({ engine: r.engine, count: r.count, results: r.results });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  },
});
