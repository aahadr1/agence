import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Crée ou met à jour une OFFRE dans l'espace Drive « Offres » du logiciel (visible et éditable par toute l'équipe). Utilise-le quand le partenaire te demande de rédiger/structurer une offre. Format conseillé : # Titre, ## Cible, ## Prix, ## Pitch, ## Objections courantes.",
  args: {
    title: tool.schema.string().describe("Titre de l'offre (le slug en découle)"),
    text: tool.schema.string().describe("Contenu markdown complet de l'offre"),
  },
  execute: guardedExecute("offer_save", 20_000, async (args: any, ctx: any) => {
    const res = await gateway("offers", { method: "POST", body: args, ctx });
    return J(res);
  }),
});
