import { tool } from "../shim";
import { bridgeErrorPayload, mapsScrapeBridge } from "./_bridge";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Scrape Google Maps via le worker Chrome et l'IP MOBILE 4G. Pour une recherche locale " +
    "(ex: 'salon de coiffure Nancy'), renvoie jusqu'à N établissements avec NOM, TÉLÉPHONE, SITE WEB, " +
    "ADRESSE, note et nombre d'avis. C'est LA source pour constituer une liste de leads locaux fiable. " +
    "Passe `queries` (jusqu'à 3 variantes : synonymes, \"meilleur ...\", découpage par arrondissement/quartier) " +
    "plutôt qu'un seul `query` pour maximiser le recall en un seul appel — fusion et dédoublonnage automatiques " +
    "(par URL Maps). Recommandé par défaut pour toute découverte de volume. Lent (20-90s selon volume/variantes).",
  args: {
    query: tool.schema.string().nullable().optional().describe("Requête Maps unique (activité + ville/zone)"),
    queries: tool.schema
      .array(tool.schema.string())
      .nullable()
      .optional()
      .describe("Jusqu'à 3 variantes de requête à essayer et fusionner — préférer à `query` seul"),
    max_results: tool.schema.number().default(20).describe("Cible totale après fusion (5-40 conseillé)"),
    with_details: tool.schema
      .boolean()
      .default(true)
      .describe("Ouvrir chaque fiche pour tel/site/adresse (plus lent mais complet)"),
  },
  // Plafond au-dessus du timeout fixe de mapsScrapeBridge (115s) : filet de
  // sécurité pur, ne devrait jamais se déclencher en usage normal.
  execute: guardedExecute("maps_scrape", 140_000, async (args: any) => {
    const qList = (args.queries && args.queries.length ? args.queries : args.query ? [args.query] : []).slice(0, 3);
    if (!qList.length) return S({ error: "`query` ou `queries` requis" });
    try {
      const r: any = await mapsScrapeBridge(
        qList.length > 1 ? qList : qList[0],
        Math.min(Math.max(args.max_results ?? 20, 1), 40),
        args.with_details !== false,
      );
      return S({
        found: r.found ?? 0,
        queries_tried: r.queries_tried ?? qList,
        leads: r.leads ?? [],
        reason: r.reason,
      });
    } catch (e) {
      return S(bridgeErrorPayload(e));
    }
  }),
});
