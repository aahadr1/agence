import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Liste les OFFRES de l'agence (espace Drive « Offres » du logiciel) : slug, titre, dernière mise à jour. Quand le partenaire mentionne @offre:slug ou parle d'« une offre », commence ici puis offer_get.",
  args: {},
  execute: guardedExecute("offer_list", 20_000, async (_args: any, ctx: any) => {
    const res = await gateway("offers", { ctx });
    return J(res);
  }),
});
