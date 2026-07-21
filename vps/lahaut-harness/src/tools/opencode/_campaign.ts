import { sbSelect } from "./_supabase";

export type CampaignZone = { label: string; query: string; status: string; leads_found?: number };
export type CampaignGuard = {
  iterations: number;
  last_leads_complete: number;
  last_zones_done: number;
  last_message_count: number;
  stalled: number;
  capped?: boolean;
};

export const GUARD_MAX_ITERATIONS = 60;
// Le "stall" ne doit se déclencher QUE si rien ne bouge DU TOUT (ni leads/zones, ni la moindre
// activité dans la session) sur plusieurs relances de suite. Un stall à 2 s'est révélé être un
// faux positif en prod (20/07/2026) : l'agent qualifiait activement un lot entier — travail réel,
// zéro `save_lead` — pendant que le garde-fou concluait "aucun progrès" et s'éteignait tout seul,
// laissant Aaron relancer à la main. D'où la marge plus large + le signal d'activité en plus.
export const GUARD_STALL_LIMIT = 6;

export const defaultGuard = (): CampaignGuard => ({
  iterations: 0,
  last_leads_complete: 0,
  last_zones_done: 0,
  last_message_count: 0,
  stalled: 0,
});

const isFilled = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";

/**
 * Recompte RÉEL (jamais un compteur qui dérive) : combien de leads de cette campagne ont
 * TOUS les champs requis remplis. Sans required_fields, retombe sur "toute ligne sauvée".
 */
export async function countCompleteLeads(campaignId: string, requiredFields: string[]): Promise<number> {
  const cols = ["id", ...requiredFields].join(",");
  const rows = await sbSelect(
    `leads?select=${cols}&campaign_id=eq.${encodeURIComponent(campaignId)}`,
  );
  if (!requiredFields.length) return rows?.length ?? 0;
  return (rows ?? []).filter((r: Record<string, unknown>) => requiredFields.every((f) => isFilled(r[f]))).length;
}

export const zonesDoneCount = (zones: CampaignZone[] | undefined) =>
  (zones ?? []).filter((z) => z.status === "done").length;

export const zonesTotalCount = (zones: CampaignZone[] | undefined) => (zones ?? []).length;

export const allZonesDone = (zones: CampaignZone[] | undefined) =>
  zonesTotalCount(zones) > 0 && zonesDoneCount(zones) === zonesTotalCount(zones);
