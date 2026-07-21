import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Relit le contenu COMPLET d'un document créé par create_artifact, par son id (via list_artifacts). Utile pour reprendre/corriger un document existant sans le réécrire de zéro, ou pour le résumer/citer en conversation.",
  args: {
    artifact_id: tool.schema.string().describe("id renvoyé par list_artifacts (colonne `id`, pas le slug)"),
  },
  execute: guardedExecute("get_artifact", 20_000, async (args: any, ctx: any) => {
    const res = await gateway(`artifacts/${encodeURIComponent(args.artifact_id)}`, { ctx });
    return J(res);
  }),
});
