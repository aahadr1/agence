import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Lit le CONTENU d'une offre de l'agence par son slug (ex: @offre:site-vitrine → slug « site-vitrine »). À charger dès qu'une offre est taguée dans la conversation : cible, prix, pitch, objections — puis adapte prospection/scripts à CETTE offre.",
  args: {
    slug: tool.schema.string().describe("Slug de l'offre (offer_list pour la liste)"),
  },
  execute: guardedExecute("offer_get", 20_000, async (args: any, ctx: any) => {
    const res = await gateway("offers", { params: { slug: args.slug }, ctx });
    return J(res);
  }),
});
