import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Transcription complète + résumé IA + objections d'un appel du call center (attempt_id via call_history). Après lecture, propose : résumé en activité CRM (crm_log_activity type call) et prochaine étape en tâche datée.",
  args: {
    attempt_id: tool.schema.string().describe("UUID de la tentative d'appel"),
  },
  execute: guardedExecute("call_transcript", 20_000, async (args: any, ctx: any) => {
    const res = await gateway("call-center/transcript", { params: { attempt_id: args.attempt_id }, ctx });
    return J(res);
  }),
});
