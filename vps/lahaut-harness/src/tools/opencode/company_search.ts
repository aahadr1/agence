import { tool } from "../shim";
import { frenchCompanies } from "./_enrich";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Recherche d'entreprises françaises dans le registre OFFICIEL (recherche-entreprises.api.gouv.fr). " +
    "Source fiable et gratuite : renvoie SIREN, NOM DES DIRIGEANTS, adresse du siège, code NAF, forme juridique, " +
    "tranche d'effectif et date de création. Idéal pour identifier le patron d'une boîte ou lister des entreprises " +
    "d'un secteur dans une zone. Filtrer par code postal ou département pour des résultats précis. Pagine " +
    "automatiquement jusqu'à `max_results` (jusqu'à 100). Pour une recherche par SECTEUR/ACTIVITÉ (ex " +
    "'boulangerie', 'coiffure', 'garage'), laisse `strip_generic_terms` à false (défaut) : le mot du secteur " +
    "reste dans la requête, car beaucoup de petites entreprises françaises l'ont littéralement dans leur nom — " +
    "l'activer viderait la requête et renverrait 0 résultat.",
  args: {
    query: tool.schema
      .string()
      .describe("Nom d'entreprise, dirigeant, ou activité (ex: 'Duret', 'boulangerie', 'DURAND')"),
    postal_code: tool.schema.string().nullable().optional().describe("Code postal pour filtrer (ex: '55100')"),
    department: tool.schema.string().nullable().optional().describe("N° de département (ex: '54')"),
    siren: tool.schema.string().nullable().optional().describe("SIREN exact (9 chiffres) — match parfait"),
    max_results: tool.schema.number().default(5).describe("Nombre de résultats (1-100, paginé automatiquement au-delà de 25)"),
    strip_generic_terms: tool.schema
      .boolean()
      .default(false)
      .describe(
        "Retire les mots génériques de secteur/forme juridique de la requête avant de chercher. Laisser à " +
          "false (défaut) pour une recherche par secteur/activité — true est réservé au nettoyage d'un nom " +
          "d'entreprise bruité pour un match précis.",
      ),
  },
  // Pire cas : 4 pages séquentielles × (15s + 2 retries à 2s/5s) ≈ 208s — plafond
  // avec marge. Filet de sécurité pur, la pagination est déjà bornée par ailleurs.
  execute: guardedExecute("company_search", 240_000, async (args: any) => {
    const target = Math.min(Math.max(args.max_results ?? 5, 1), 100);
    const results: any[] = [];
    let total = 0;
    let error: string | undefined;
    // Pagine sur le registre gouv jusqu'à couvrir max_results (25/page, 4 pages max = 100).
    for (let page = 1; results.length < target && page <= 4; page++) {
      const r = await frenchCompanies({
        q: args.query,
        siren: args.siren ?? undefined,
        postal: args.postal_code ?? undefined,
        dept: args.department ?? undefined,
        per_page: Math.min(25, target - results.length),
        page,
        strip: args.strip_generic_terms ?? false,
      });
      if (!r.ok) {
        error = r.error;
        break;
      }
      total = r.total;
      if (!r.results.length) break;
      results.push(...r.results);
      if (results.length >= total) break;
    }
    if (!results.length && error) return S({ error });
    return S({
      total,
      count: results.length,
      companies: results.map((c) => ({
        siren: c.siren,
        name: c.name,
        dirigeants: c.dirigeants,
        address: c.address,
        city: c.city,
        postal: c.postal,
        naf: c.naf,
        legal_form: c.legal,
        headcount: c.effectif,
        created: c.created,
        status: c.etat,
      })),
    });
  }),
});
