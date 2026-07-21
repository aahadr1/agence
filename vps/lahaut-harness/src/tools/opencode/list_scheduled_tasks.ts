import { tool } from "../shim";
import { listTasks, SCHEDULED_TASK_STATUSES } from "./_scheduler";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Liste les missions planifiées (mode OBJECTIF différé), avec date, statut, résultat ou erreur. " +
    "Utile pour vérifier ce qui est prévu ou en attente.",
  args: {
    status: tool.schema.enum(["all", ...SCHEDULED_TASK_STATUSES]).default("all"),
  },
  execute: guardedExecute("list_scheduled_tasks", 15_000, async (args: any) => {
    try {
      const tasks = await listTasks(args.status);
      return S({ ok: true, count: tasks.length, tasks });
    } catch (e) {
      return S({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }),
});
