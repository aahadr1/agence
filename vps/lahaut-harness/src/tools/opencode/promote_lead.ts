import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "PONT prospection → CRM : transforme un lead de la base prospection (save_lead) en compte + contact + opportunité dans le pipeline de l'équipe. Anti-doublon natif (un lead déjà promu renvoie l'opportunité existante). Flux type : je trouve 50 leads → le partenaire en valide 10 → promote_lead sur chacun.",
  args: {
    lead_id: tool.schema.string().optional().describe("UUID du lead (renvoyé par save_lead / list_clients)"),
    business_name: tool.schema.string().optional().describe("Sinon : nom d'entreprise pour retrouver le lead"),
    location: tool.schema.string().optional().describe("Ville pour désambiguïser le business_name"),
  },
  execute: guardedExecute("promote_lead", 25_000, async (args: any, ctx: any) => {
    if (!args.lead_id && !args.business_name) {
      return J({ error: "lead_id ou business_name requis" });
    }
    const res = await gateway("crm/promote-lead", { method: "POST", body: args, ctx });
    return J(res);
  }),
});
