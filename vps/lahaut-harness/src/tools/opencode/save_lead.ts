import { tool } from "../shim";
import { sbSelect, sbInsert, sbUpdate, requireUserId, enc } from "./_supabase";

const S = (o: unknown) => JSON.stringify(o, null, 2);
const ORG_ID = "00000000-0000-4000-8000-000000000001";
const optionalString = () => tool.schema.string().nullable().optional();
const optionalNumber = () => tool.schema.number().nullable().optional();
const optionalBoolean = () => tool.schema.boolean().nullable().optional();
const optionalStringArray = () => tool.schema.array(tool.schema.string()).nullable().optional();

export default tool({
  description:
    "Sauvegarde ou met à jour un lead dans la base Supabase d'Agence. Si SIREN ou nom+ville matche un existant, met à jour. Sinon, crée. Renvoie le lead_id.",
  args: {
    business_name: tool.schema.string(),
    location: optionalString(),
    niche: optionalString(),
    description: optionalString(),
    address: optionalString(),
    phone: optionalString(),
    email: optionalString(),

    has_website: optionalBoolean(),
    website_url: optionalString(),
    website_quality: tool.schema.enum(["none", "dead", "outdated", "poor", "decent", "good"]).nullable().optional(),
    website_score: optionalNumber(),
    has_https: optionalBoolean(),
    has_booking: optionalBoolean(),
    has_chatbot: optionalBoolean(),

    google_maps_url: optionalString(),
    rating: optionalString(),
    review_count: optionalString(),
    review_highlights: optionalStringArray(),

    facebook_url: optionalString(),
    instagram_url: optionalString(),
    follower_count: optionalNumber(),
    has_meta_ads: optionalBoolean(),
    meta_ads_count: optionalNumber(),

    linkedin_url: optionalString(),
    owner_name: optionalString(),
    owner_role: optionalString(),
    owner_phone: optionalString(),
    owner_email: optionalString(),

    siren: optionalString(),
    company_type: optionalString(),
    creation_date: optionalString(),
    revenue_bracket: optionalString(),
    employee_count: optionalString(),

    potential_score: optionalNumber(),
    priority_score: tool.schema.enum(["hot", "warm", "cold"]).nullable().optional(),
    prospect_analysis: optionalString(),
    targeted_offer: optionalString(),
    identified_need: optionalString(),

    source: optionalString(),
    enrichment_data: tool.schema.record(tool.schema.string(), tool.schema.unknown()).nullable().optional(),
    search_id: optionalString().describe("UUID d'une recherche `lead_searches` existante ; créé automatiquement si absent"),
    campaign_id: optionalString().describe("UUID de la campagne (`campaign_start`) si ce lead en fait partie"),
  },
  async execute(args) {
    let userId: string;
    try { userId = requireUserId(); } catch (e) { return S({ error: e instanceof Error ? e.message : String(e) }); }

    try {
      // 1. Cherche un existant : par SIREN d'abord, sinon nom+ville
      let existingId: string | null = null;
      if (args.siren) {
        const rows = await sbSelect(`leads?select=id&user_id=eq.${enc(userId)}&siren=eq.${enc(args.siren)}&limit=1`);
        existingId = rows?.[0]?.id ?? null;
      }
      if (!existingId) {
        const rows = await sbSelect(
          `leads?select=id&user_id=eq.${enc(userId)}&business_name=ilike.${enc(args.business_name)}` +
            (args.location ? `&location=ilike.${enc(args.location)}` : ""),
        );
        existingId = rows?.[0]?.id ?? null;
      }

      const now = new Date().toISOString();
      const payload = { ...args, user_id: userId, org_id: ORG_ID, enrichment_status: "completed", updated_at: now };

      if (existingId) {
        const rows = await sbUpdate("leads", `id=eq.${enc(existingId)}&select=id`, payload);
        return S({ saved: true, action: "updated", lead_id: rows?.[0]?.id ?? existingId });
      }

      // `leads.search_id` est NOT NULL et référence `lead_searches.id` : un UUID
      // aléatoire isolé est donc invalide. Réutilise la recherche explicite si
      // elle est fournie, sinon crée une vraie recherche parente sur notre DB.
      let searchId = args.search_id ?? null;
      if (!searchId) {
        const searches = await sbInsert("lead_searches", {
          user_id: userId,
          org_id: ORG_ID,
          niche: args.niche || "Prospection agent",
          location: args.location || "Non précisé",
          status: "completed",
          raw_research: `Créée automatiquement par save_lead (${args.source || "agent"})`,
          leads_count: 1,
          created_at: now,
          updated_at: now,
        });
        searchId = searches?.[0]?.id ?? null;
        if (!searchId) throw new Error("Impossible de créer la recherche parente du lead");
      }

      const rows = await sbInsert("leads", { ...payload, search_id: searchId, created_at: now });
      return S({ saved: true, action: "created", lead_id: rows?.[0]?.id ?? null });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  },
});
