import { tool } from "../shim";
import { sbSelect, requireUserId, enc } from "./_supabase";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);
const COLS =
  "id,business_name,location,niche,siren,phone,email,owner_name,potential_score,priority_score,pipeline_status,has_website,website_url,created_at";

export default tool({
  description:
    "Liste les leads/clients existants dans la base Supabase d'Agence. À appeler AVANT de sauvegarder pour éviter les doublons. Filtre par SIREN, nom, ville, niche, statut.",
  args: {
    siren: tool.schema.string().optional(),
    business_name: tool.schema.string().optional(),
    location: tool.schema.string().optional(),
    niche: tool.schema.string().optional(),
    priority_score: tool.schema.enum(["hot", "warm", "cold"]).optional(),
    pipeline_status: tool.schema.string().optional(),
    limit: tool.schema.number().default(20),
  },
  execute: guardedExecute("list_clients", 30_000, async (args: any) => {
    let userId: string;
    try { userId = requireUserId(); } catch (e) { return S({ error: e instanceof Error ? e.message : String(e) }); }

    const limit = Math.min(Math.max(args.limit ?? 20, 1), 100);
    const filters = [`select=${COLS}`, `user_id=eq.${enc(userId)}`, `order=created_at.desc`, `limit=${limit}`];
    if (args.siren) filters.push(`siren=eq.${enc(args.siren)}`);
    if (args.business_name) filters.push(`business_name=ilike.*${enc(args.business_name)}*`);
    if (args.location) filters.push(`location=ilike.*${enc(args.location)}*`);
    if (args.niche) filters.push(`niche=ilike.*${enc(args.niche)}*`);
    if (args.priority_score) filters.push(`priority_score=eq.${enc(args.priority_score)}`);
    if (args.pipeline_status) filters.push(`pipeline_status=eq.${enc(args.pipeline_status)}`);

    try {
      const rows = await sbSelect(`leads?${filters.join("&")}`);
      return S({ count: rows?.length ?? 0, leads: rows ?? [] });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  }),
});
