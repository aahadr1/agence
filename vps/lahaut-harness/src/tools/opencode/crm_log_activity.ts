import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Journalise une activité dans la timeline CRM d'un prospect : note, résumé d'appel, email envoyé, réunion. RÉFLEXE après chaque action significative (recherche OSINT concluante, appel préparé, email rédigé) — c'est ce qui rend ton travail visible pour toute l'équipe.",
  args: {
    type: tool.schema.enum(["note", "call", "meeting", "email"]).describe("Nature de l'activité"),
    body: tool.schema.string().describe("Contenu clair et actionnable (qui, quoi, prochaine étape)"),
    opportunity_id: tool.schema.string().nullable().optional(),
    account_id: tool.schema.string().nullable().optional(),
    contact_id: tool.schema.string().nullable().optional(),
  },
  execute: guardedExecute("crm_log_activity", 20_000, async (args: any, ctx: any) => {
    const res = await gateway("crm/activity", { method: "POST", body: args, ctx });
    return J(res);
  }),
});
