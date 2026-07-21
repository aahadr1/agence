import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Vue d'ensemble du pipeline CRM de l'équipe : chaque stage avec ses opportunités ouvertes (titre, compte, montant, dernière mise à jour). Le kanban en texte — pour répondre à « où en est-on ? » ou repérer les dossiers qui dorment.",
  args: {},
  execute: guardedExecute("crm_pipeline", 25_000, async (_args: any, ctx: any) => {
    const res = await gateway("crm/pipeline", { ctx });
    return J(res);
  }),
});
