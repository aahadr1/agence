import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Réponses reçues aux campagnes email outbound. Ton rôle : les trier (intéressé → tâche de rappel + activité CRM ; pas maintenant → tâche différée ; stop → le signaler). Tu ne réponds jamais par email toi-même sans validation humaine.",
  args: {
    limit: tool.schema.number().optional(),
  },
  execute: guardedExecute("outbound_replies", 20_000, async (args: any, ctx: any) => {
    const res = await gateway("outbound/replies", { params: { limit: args.limit }, ctx });
    return J(res);
  }),
});
