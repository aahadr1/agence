import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Crée une opportunité CRM (action=create) ou la fait avancer/met à jour (action=update : changement de stage par nom, montant, date de closing). Le changement de stage écrit l'historique et l'activité comme dans l'UI.",
  args: {
    action: tool.schema.enum(["create", "update"]),
    opportunity_id: tool.schema.string().optional().describe("Requis pour update"),
    title: tool.schema.string().optional().describe("Requis pour create — ex: « Boulangerie Dupont — site vitrine »"),
    account_id: tool.schema.string().nullable().optional(),
    contact_id: tool.schema.string().nullable().optional(),
    description: tool.schema.string().nullable().optional(),
    amount_cents: tool.schema.number().optional().describe("Montant estimé en CENTIMES (1500€ = 150000)"),
    expected_close_date: tool.schema.string().nullable().optional().describe("YYYY-MM-DD"),
    stage_name: tool.schema.string().optional().describe("Nom du stage cible (ex: Discovery, Proposal sent, Won…)"),
    loss_reason: tool.schema.string().nullable().optional(),
    tags: tool.schema.array(tool.schema.string()).optional(),
  },
  execute: guardedExecute("crm_opportunity", 20_000, async (args: any, ctx: any) => {
    const { action, ...rest } = args;
    if (action === "create") {
      if (!rest.title) return J({ error: "title requis pour create" });
      return J(await gateway("crm/opportunity", { method: "POST", body: rest, ctx }));
    }
    if (!rest.opportunity_id) return J({ error: "opportunity_id requis pour update" });
    return J(await gateway("crm/opportunity", { method: "PATCH", body: rest, ctx }));
  }),
});
