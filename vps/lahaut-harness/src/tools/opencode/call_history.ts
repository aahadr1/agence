import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Historique du CALL CENTER (appels Telnyx de l'équipe) : statut, outcome, durée, résumé IA. Filtre par téléphone ou nom de contact. Sert à préparer un rappel (« on lui a déjà parlé ? ») ou résumer l'activité d'appels. Pour la transcription complète d'un appel : call_transcript.",
  args: {
    phone: tool.schema.string().optional().describe("Numéro (format libre, matching sur les 9 derniers chiffres)"),
    contact_name: tool.schema.string().optional(),
    days: tool.schema.number().optional().describe("Fenêtre en jours (défaut 7, max 90)"),
    limit: tool.schema.number().optional(),
  },
  execute: guardedExecute("call_history", 25_000, async (args: any, ctx: any) => {
    const res = await gateway("call-center/history", { params: args, ctx });
    return J(res);
  }),
});
