import { tool } from "../shim";
import { sbSelect, sbUpdate, requireUserId, enc } from "./_supabase";
import { countCompleteLeads, zonesDoneCount, allZonesDone } from "./_campaign";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Consulte et met à jour la progression d'une campagne créée par `campaign_start`. Sans `campaign_id`, " +
    "liste les campagnes actives — TOUJOURS commencer par un appel sans `campaign_id` en reprise de mission " +
    "(nouvelle session, après une compaction, le lendemain) pour se réorienter au lieu de repartir de zéro. " +
    "Avec `campaign_id`, renvoie le détail (zones restantes, comptage RÉEL des leads sauvés en base — pas une " +
    "estimation) et permet de marquer une zone couverte via `mark_zone_done` à la fin de chaque lot. " +
    "`leads_complete` compte UNIQUEMENT les leads dont TOUS les `required_fields` de la campagne sont remplis " +
    "— c'est le seul chiffre qui compte pour juger si la mission est finie, jamais `leads_saved` seul. " +
    "`set_status: \"completed\"` est REFUSÉ tant que `leads_complete < target_volume` ou que des zones restent " +
    "en attente : la campagne reste `active` et la réponse explique précisément ce qu'il manque — ce n'est pas " +
    "une erreur à contourner, c'est le signal que la mission n'est pas terminée, continue.",
  args: {
    campaign_id: tool.schema.string().nullable().optional().describe("UUID de la campagne (omettre pour lister les actives)"),
    mark_zone_done: tool.schema.string().nullable().optional().describe("Label de la zone à marquer couverte"),
    set_status: tool.schema
      .enum(["active", "paused", "completed", "cancelled"])
      .nullable()
      .optional()
      .describe("Change le statut de la campagne (\"completed\" est refusé si l'objectif chiffré n'est pas atteint)"),
  },
  async execute(args) {
    let userId: string;
    try {
      userId = requireUserId();
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }

    if (!args.campaign_id) {
      try {
        const rows = await sbSelect(
          `prospection_campaigns?select=id,name,niche,location,target_volume,status,leads_saved,required_fields,zones,updated_at` +
            `&user_id=eq.${enc(userId)}&status=eq.active&order=updated_at.desc&limit=10`,
        );
        return S({
          active_campaigns: (rows ?? []).map((c: any) => ({
            campaign_id: c.id,
            name: c.name,
            niche: c.niche,
            location: c.location,
            target_volume: c.target_volume,
            required_fields: c.required_fields ?? [],
            leads_saved: c.leads_saved,
            zones_total: (c.zones ?? []).length,
            zones_done: (c.zones ?? []).filter((z: any) => z.status === "done").length,
            updated_at: c.updated_at,
          })),
        });
      } catch (e) {
        return S({ error: e instanceof Error ? e.message : String(e) });
      }
    }

    try {
      const rows = await sbSelect(
        `prospection_campaigns?select=*&id=eq.${enc(args.campaign_id)}&user_id=eq.${enc(userId)}&limit=1`,
      );
      const campaign = rows?.[0];
      if (!campaign) return S({ error: "campagne introuvable" });

      let zones: any[] = campaign.zones ?? [];
      if (args.mark_zone_done) {
        zones = zones.map((z: any) => (z.label === args.mark_zone_done ? { ...z, status: "done" } : z));
      }

      const requiredFields: string[] = campaign.required_fields ?? [];
      // Source unique de vérité : compte les VRAIS leads sauvés (et complets) pour cette
      // campagne directement dans `leads`, jamais un compteur qui pourrait dériver.
      const leadRows = await sbSelect(`leads?select=id&campaign_id=eq.${enc(campaign.id)}`);
      const leadsSaved = leadRows?.length ?? 0;
      const leadsComplete = await countCompleteLeads(campaign.id, requiredFields);
      const zonesFullyDone = allZonesDone(zones);
      const targetMet = leadsComplete >= campaign.target_volume;

      // Garde-fou dur : impossible de clore une campagne dont l'objectif chiffré n'est pas
      // atteint. Une tentative de `set_status:"completed"` prématurée est refusée, pas ignorée
      // silencieusement — la réponse doit forcer l'agent à voir précisément ce qu'il manque.
      let statusBlocked = false;
      let nextStatus = campaign.status;
      if (args.set_status) {
        if (args.set_status === "completed" && !(targetMet && zonesFullyDone)) {
          statusBlocked = true;
        } else {
          nextStatus = args.set_status;
        }
      }

      const patch: Record<string, unknown> = {
        zones,
        leads_saved: leadsSaved,
        status: nextStatus,
        updated_at: new Date().toISOString(),
      };

      const updated = await sbUpdate("prospection_campaigns", `id=eq.${enc(campaign.id)}&select=*`, patch);
      const c = updated?.[0] ?? { ...campaign, ...patch };
      const zonesArr: any[] = c.zones ?? zones;

      return S({
        campaign_id: c.id,
        name: c.name,
        niche: c.niche,
        location: c.location,
        target_volume: c.target_volume,
        required_fields: requiredFields,
        status: c.status,
        leads_saved: leadsSaved,
        leads_complete: leadsComplete,
        target_met: targetMet,
        missing: Math.max(0, campaign.target_volume - leadsComplete),
        zones_total: zonesArr.length,
        zones_done: zonesDoneCount(zonesArr),
        zones_remaining: zonesArr.filter((z: any) => z.status !== "done"),
        ...(statusBlocked
          ? {
              completion_blocked: true,
              completion_blocked_reason:
                `Refusé : ${leadsComplete}/${campaign.target_volume} leads complets` +
                (requiredFields.length ? ` (champs requis: ${requiredFields.join("+")})` : "") +
                (zonesFullyDone ? "" : `, ${zonesArr.length - zonesDoneCount(zonesArr)} zone(s) non terminée(s)`) +
                ". La campagne reste \"active\" — continue la mission, ne conclus pas.",
            }
          : {}),
      });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  },
});
