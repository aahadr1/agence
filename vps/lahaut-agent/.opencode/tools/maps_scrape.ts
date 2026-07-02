import { tool } from "@opencode-ai/plugin";
import { mapsScrapeBridge } from "./_bridge";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Scrape Google Maps depuis l'IP RÉSIDENTIELLE du Mac (vrai Chrome). Pour une recherche locale " +
    "(ex: 'salon de coiffure Nancy'), renvoie jusqu'à N établissements avec NOM, TÉLÉPHONE, SITE WEB, " +
    "ADRESSE, note et nombre d'avis. C'est LA source pour constituer une liste de leads locaux fiable. " +
    "Lent (20-60s selon le volume).",
  args: {
    query: tool.schema.string().describe("Requête Maps complète (activité + ville/zone)"),
    max_results: tool.schema.number().default(20).describe("Cible (5-40 conseillé)"),
    with_details: tool.schema
      .boolean()
      .default(true)
      .describe("Ouvrir chaque fiche pour tel/site/adresse (plus lent mais complet)"),
  },
  async execute(args) {
    try {
      const r: any = await mapsScrapeBridge(
        args.query,
        Math.min(Math.max(args.max_results ?? 20, 1), 40),
        args.with_details !== false,
      );
      return S({ found: r.found ?? 0, leads: r.leads ?? [], reason: r.reason });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  },
});
