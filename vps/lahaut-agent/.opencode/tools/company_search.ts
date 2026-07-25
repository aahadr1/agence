import { tool } from "@opencode-ai/plugin";
import { frenchCompanies } from "./_enrich";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Recherche d'entreprises françaises dans le registre OFFICIEL (recherche-entreprises.api.gouv.fr). " +
    "Source fiable et gratuite : renvoie SIREN, NOM DES DIRIGEANTS, adresse du siège, code NAF, forme juridique, " +
    "tranche d'effectif et date de création. Idéal pour identifier le patron d'une boîte ou lister des entreprises " +
    "d'un secteur dans une zone. Filtrer par code postal ou département pour des résultats précis.",
  args: {
    query: tool.schema
      .string()
      .describe("Nom d'entreprise, dirigeant, ou activité (ex: 'Duret', 'boulangerie', 'DURAND')"),
    postal_code: tool.schema.string().nullable().optional().describe("Code postal pour filtrer (ex: '55100')"),
    department: tool.schema.string().nullable().optional().describe("N° de département (ex: '54')"),
    siren: tool.schema.string().nullable().optional().describe("SIREN exact (9 chiffres) — match parfait"),
    max_results: tool.schema.number().default(5).describe("Nombre de résultats (1-20)"),
  },
  async execute(args) {
    const r = await frenchCompanies({
      q: args.query,
      siren: args.siren ?? undefined,
      postal: args.postal_code ?? undefined,
      dept: args.department ?? undefined,
      per_page: Math.min(Math.max(args.max_results ?? 5, 1), 20),
    });
    if (!r.ok) return S({ error: r.error });
    return S({
      total: r.total,
      count: r.results.length,
      companies: r.results.map((c) => ({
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
  },
});
