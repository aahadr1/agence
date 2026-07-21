import { tool } from "../shim";
import { createTask } from "./_scheduler";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Planifie une future mission à exécuter automatiquement (mode OBJECTIF différé). " +
    "Utile pour 'demain à 8h', 'rappelle-moi lundi', 'relance ce lead dans 2h', 'vérifie ce soir si le batch est fini'. " +
    "⚠️ La tâche s'exécute dans une SESSION NEUVE (aucune mémoire de cette conversation) : le champ `prompt` doit être " +
    "AUTONOME — inclus-y tout le contexte nécessaire (noms, IDs, ce qui a déjà été fait, ce qu'il reste à faire). " +
    "Le résultat est notifié par Telegram.\n\n" +
    "**Deux façons de fixer l'échéance — ne te trompe pas :**\n" +
    "• Échéance RELATIVE simple ('dans 20 minutes', 'dans 2h') → utilise `delay_minutes` (calculé côté serveur, " +
    "AUCUN risque d'erreur).\n" +
    "• Échéance ABSOLUE ('demain 8h', 'lundi prochain', 'le 15 à 14h') → appelle D'ABORD `current_datetime` pour " +
    "connaître la vraie date/heure actuelle, PUIS calcule `scheduled_for` en ISO 8601 avec fuseau à partir de cette " +
    "référence réelle. Ne devine JAMAIS l'heure actuelle de tête — un cas réel a déjà planifié une tâche 9h trop tard " +
    "pour cette raison.",
  args: {
    title: tool.schema.string().describe("Titre court de la tâche"),
    prompt: tool.schema.string().describe("Instruction COMPLÈTE et autonome pour la session future (contexte inclus)"),
    delay_minutes: tool.schema
      .number()
      .nullable()
      .optional()
      .describe("Échéance relative en minutes à partir de MAINTENANT (calculé côté serveur — préférer pour 'dans N minutes/heures')"),
    scheduled_for: tool.schema
      .string()
      .nullable()
      .optional()
      .describe("Échéance ABSOLUE en ISO 8601 avec fuseau (ex: 2026-05-31T08:00:00+02:00) — appeler current_datetime avant de la calculer"),
    timezone: tool.schema.string().default("Europe/Paris"),
    notify: tool.schema.boolean().default(true).describe("Notifier par Telegram une fois terminé"),
  },
  execute: guardedExecute("schedule_task", 20_000, async (args: any, ctx: any) => {
    try {
      if (!args.delay_minutes && !args.scheduled_for) {
        return S({ ok: false, error: "fournis soit delay_minutes, soit scheduled_for" });
      }
      const when = args.delay_minutes
        ? new Date(Date.now() + args.delay_minutes * 60_000).toISOString()
        : (args.scheduled_for as string);
      const task = await createTask({
        title: args.title,
        prompt: args.prompt,
        scheduled_for: when,
        timezone: args.timezone,
        notify: args.notify,
        source_session_id: ctx?.sessionID,
      });
      return S({ ok: true, task_id: task.id, scheduled_for: task.scheduled_for, timezone: task.timezone });
    } catch (e) {
      return S({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }),
});
