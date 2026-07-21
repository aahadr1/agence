import { tool } from "../shim";
import { sbInsert, requireUserId } from "./_supabase";
import { defaultGuard } from "./_campaign";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Démarre une campagne de prospection volumineuse (100-500 leads) : persiste dans Supabase une liste de " +
    "sous-zones/requêtes à couvrir systématiquement. TOUJOURS appeler ceci EN PREMIER pour tout objectif de " +
    "volume — c'est ce qui rend la mission reprenable (nouvelle session, compaction de contexte, reprise le " +
    "lendemain) via `campaign_status`, au lieu de tout reconstruire de mémoire. Découpe la zone cible AVANT " +
    "d'appeler ceci : codes postaux/arrondissements pour une ville, communes pour un département — dimensionne " +
    "chaque sous-zone pour ~20-40 résultats attendus (une requête `maps_scrape`/`company_search` ne remonte " +
    "réalistement pas plus que ça par appel). " +
    "IMPORTANT — `required_fields` : dès que la demande cite un ou plusieurs champs de contact obligatoires " +
    "(ex. « avec numéro et mail », « au moins un email »), renseigne `required_fields` avec les colonnes " +
    "correspondantes (`owner_phone`, `owner_email`). C'est ce qui active le vrai recompte de complétude dans " +
    "`campaign_status` (et le garde-fou serveur qui empêche de clore la mission trop tôt) — sans ça, la " +
    "campagne ne compte que des lignes sauvées, pas des leads réellement complets.",
  args: {
    name: tool.schema.string().describe("Nom court de la campagne (ex: 'Boulangeries Meurthe-et-Moselle')"),
    niche: tool.schema.string().describe("Secteur/activité ciblé"),
    location: tool.schema.string().nullable().optional().describe("Zone globale (ville, département)"),
    target_volume: tool.schema.number().describe("Objectif de nombre de leads"),
    criteria: tool.schema.string().nullable().optional().describe("Critères additionnels (ex: 'sans site web')"),
    required_fields: tool.schema
      .array(tool.schema.enum(["owner_phone", "owner_email"]))
      .nullable()
      .optional()
      .describe(
        "Champs obligatoires pour qu'un lead compte dans l'objectif (ex: ['owner_phone','owner_email'] si " +
          "Aaron a demandé numéro ET mail du dirigeant). Vide = n'importe quelle ligne sauvée compte.",
      ),
    zones: tool.schema
      .array(
        tool.schema.object({
          label: tool.schema.string().describe("Nom court de la sous-zone (ex: 'Nancy 54000')"),
          query: tool.schema.string().describe("Requête à utiliser pour cette sous-zone"),
        }),
      )
      .describe("Liste des sous-zones à couvrir systématiquement, une par une, jusqu'à épuisement"),
  },
  async execute(args, context) {
    let userId: string;
    try {
      userId = requireUserId();
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
    try {
      const zones = args.zones.map((z) => ({ ...z, status: "pending", leads_found: 0 }));
      const rows = await sbInsert("prospection_campaigns", {
        user_id: userId,
        session_id: context.sessionID ?? null,
        name: args.name,
        niche: args.niche,
        location: args.location ?? null,
        target_volume: args.target_volume,
        criteria: args.criteria ?? null,
        required_fields: args.required_fields ?? [],
        zones,
        guard: defaultGuard(),
        status: "active",
      });
      const campaign = rows?.[0];
      return S({
        campaign_id: campaign?.id ?? null,
        zones_total: zones.length,
        target_volume: args.target_volume,
        required_fields: args.required_fields ?? [],
        first_zone: zones[0] ?? null,
      });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  },
});
