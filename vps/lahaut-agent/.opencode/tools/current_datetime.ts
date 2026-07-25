import { tool } from "@opencode-ai/plugin";

const S = (o: unknown) => JSON.stringify(o, null, 2);
const WEEKDAYS_FR = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];

export default tool({
  description:
    "Donne la date/heure RÉELLE actuelle (UTC et Paris). ⚠️ À appeler SYSTÉMATIQUEMENT avant de calculer une date " +
    "pour `schedule_task` avec une échéance ABSOLUE (« demain 8h », « lundi prochain », « le 15 »). Sans cet appel, " +
    "le modèle peut halluciner l'heure actuelle et planifier une tâche au mauvais moment (déjà arrivé une fois). " +
    "Pour une échéance RELATIVE simple (« dans 2h », « dans 30 minutes »), utilise plutôt `delay_minutes` de " +
    "`schedule_task` directement — pas besoin de cet outil, le calcul est fait côté serveur.",
  args: {},
  async execute() {
    const now = new Date();
    const paris = new Intl.DateTimeFormat("fr-FR", {
      timeZone: "Europe/Paris",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      weekday: "long",
    }).format(now);
    return S({
      iso_utc: now.toISOString(),
      unix_ms: now.getTime(),
      paris_local: paris,
      weekday_fr: WEEKDAYS_FR[now.getUTCDay()],
    });
  },
});
