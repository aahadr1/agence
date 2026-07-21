import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Fiche prospect COMPLÈTE du CRM : opportunité + compte + contact + 15 dernières activités + tâches ouvertes + historique de stages + RDV liés. À lire AVANT d'appeler/relancer un prospect ou de proposer une action.",
  args: {
    opportunity_id: tool.schema.string().optional().describe("UUID de l'opportunité (via crm_search ou crm_pipeline)"),
    account_id: tool.schema.string().optional().describe("UUID du compte si pas d'opportunité connue"),
  },
  execute: guardedExecute("crm_prospect", 25_000, async (args: any, ctx: any) => {
    if (!args.opportunity_id && !args.account_id) {
      return J({ error: "opportunity_id ou account_id requis (utilise crm_search d'abord)" });
    }
    const res = await gateway("crm/prospect", {
      params: { opportunity_id: args.opportunity_id, account_id: args.account_id },
      ctx,
    });
    return J(res);
  }),
});
