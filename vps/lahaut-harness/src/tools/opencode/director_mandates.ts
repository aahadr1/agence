import { tool } from "../shim";
import { personMandates } from "./_enrich";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

/**
 * director_mandates — tous les mandats (entreprises) d'un dirigeant via le registre
 * OFFICIEL (recherche-entreprises.api.gouv.fr, param nom_personne/prenoms_personne).
 * Chaque entité = une surface de contact supplémentaire (autre site, autre téléphone,
 * autre adresse). L'année de naissance permet de dédoublonner les homonymes.
 */
export default tool({
  description:
    "Liste TOUS les mandats (entreprises dirigées) d'une personne via le registre officiel. " +
    "Essentiel en OSINT dirigeant : chaque société où il/elle figure est une nouvelle piste de contact " +
    "(autre fiche Google Maps → autre téléphone/mobile, autre domaine email). Combiner avec maps_scrape " +
    "sur chaque mandat pour trouver un numéro alternatif. Utiliser l'année de naissance pour ne garder " +
    "que le BON individu (homonymes fréquents).",
  args: {
    nom: tool.schema.string().describe("Nom de famille du dirigeant"),
    prenom: tool.schema.string().describe("Prénom du dirigeant"),
    birth_year: tool.schema
      .number()
      .nullable()
      .optional()
      .describe("Année de naissance pour filtrer les homonymes (si connue)"),
    max_results: tool.schema.number().default(15).describe("Nombre de mandats (1-25)"),
  },
  execute: guardedExecute("director_mandates", 30_000, async (args: any) => {
    try {
      const r = await personMandates(args.nom, args.prenom, {
        birthYear: args.birth_year ?? undefined,
        per_page: Math.min(Math.max(args.max_results ?? 15, 1), 25),
      });
      return S({
        person: `${args.prenom} ${args.nom}`,
        total: r.total,
        birth_years_seen: r.birth_years_seen,
        count: r.mandates.length,
        mandates: r.mandates,
      });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  }),
});
