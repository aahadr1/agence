import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Campagnes EMAIL outbound du logiciel : action=list (campagnes + stats inscrits/actifs/réponses) ou action=create_draft (nouvelle campagne EN BROUILLON). GARDE-FOU : tu ne lances JAMAIS d'envoi — tu prépares, un humain valide et lance dans l'UI Outbound.",
  args: {
    action: tool.schema.enum(["list", "create_draft"]),
    name: tool.schema.string().optional().describe("Requis pour create_draft"),
    description: tool.schema.string().optional().describe("Objectif, cible, offre liée"),
  },
  execute: guardedExecute("outbound_campaigns", 20_000, async (args: any, ctx: any) => {
    if (args.action === "list") return J(await gateway("outbound/campaigns", { ctx }));
    if (!args.name) return J({ error: "name requis pour create_draft" });
    return J(
      await gateway("outbound/campaigns", {
        method: "POST",
        body: { name: args.name, description: args.description },
        ctx,
      }),
    );
  }),
});
