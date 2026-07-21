import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Recherche dans le CRM de l'équipe (comptes, contacts, opportunités) par nom, email ou téléphone. Premier réflexe avant de créer quoi que ce soit dans le CRM : évite les doublons et récupère les IDs.",
  args: {
    q: tool.schema.string().describe("Terme de recherche : nom d'entreprise, nom de personne, email ou téléphone"),
    limit: tool.schema.number().optional().describe("Max de résultats par catégorie (défaut 10)"),
  },
  execute: guardedExecute("crm_search", 25_000, async (args: any, ctx: any) => {
    const res = await gateway("crm/search", { params: { q: args.q, limit: args.limit }, ctx });
    return J(res);
  }),
});
