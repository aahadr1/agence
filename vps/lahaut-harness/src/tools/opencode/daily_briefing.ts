import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "BRIEFING d'organisation du partenaire, en un appel : tâches du jour + en retard, opportunités ouvertes SANS prochaine action (dossiers qui dorment), réponses email récentes, appels sans outcome, RDV à venir. Utilise-le au début d'une session de travail (« on attaque quoi aujourd'hui ? ») et restitue-le en plan d'action priorisé, pas en dump brut.",
  args: {},
  execute: guardedExecute("daily_briefing", 25_000, async (_args: any, ctx: any) => {
    const res = await gateway("briefing", { ctx });
    return J(res);
  }),
});
