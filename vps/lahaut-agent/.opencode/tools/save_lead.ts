import { tool } from "@opencode-ai/plugin";
import { sbSelect, sbInsert, sbUpdate, requireUserId, enc } from "./_supabase";

const S = (o: unknown) => JSON.stringify(o, null, 2);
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

      const payload = { ...args, user_id: userId, enrichment_status: "completed", updated_at: new Date().toISOString() };

      if (existingId) {
        const rows = await sbUpdate("leads", `id=eq.${enc(existingId)}&select=id`, payload);
        return S({ saved: true, action: "updated", lead_id: rows?.[0]?.id ?? existingId });
      }
      const rows = await sbInsert("leads", { ...payload, created_at: new Date().toISOString() });
      return S({ saved: true, action: "created", lead_id: rows?.[0]?.id ?? null });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  },
});
