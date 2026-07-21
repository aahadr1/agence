import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J, type GatewayInit } from "./_gateway";

export default tool({
  description:
    "Liste les DOCUMENTS (« Artifacts ») créés par create_artifact — tous, toutes sessions confondues par défaut. Répond directement à « montre-moi tous les documents que tu as créés » / « je retrouve plus un artifact ». Filtre optionnel par session_id (pour la session en cours) ou par mot dans le titre (q). Utilise `get_artifact` ensuite pour relire le contenu complet d'un document précis.",
  args: {
    scope: tool.schema.enum(["all", "session"]).optional().describe("« session » = uniquement la conversation en cours (défaut: all)"),
    q: tool.schema.string().optional().describe("Filtre texte sur le titre"),
    limit: tool.schema.number().optional().describe("Défaut 50, max 200"),
  },
  execute: guardedExecute("list_artifacts", 20_000, async (args: any, ctx: any) => {
    const params: NonNullable<GatewayInit["params"]> = { q: args.q, limit: args.limit };
    if (args.scope === "session" && ctx?.sessionID) params.session_id = ctx.sessionID;
    const res = await gateway("artifacts", { params, ctx });
    return J(res);
  }),
});
