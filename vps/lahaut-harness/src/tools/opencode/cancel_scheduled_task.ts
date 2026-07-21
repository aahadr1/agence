import { tool } from "../shim";
import { cancelTask } from "./_scheduler";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description: "Annule une mission planifiée (mode OBJECTIF différé) avant son exécution.",
  args: {
    task_id: tool.schema.string().describe("ID de la tâche (voir list_scheduled_tasks)"),
  },
  execute: guardedExecute("cancel_scheduled_task", 15_000, async (args: any) => {
    try {
      const task = await cancelTask(args.task_id);
      return S({ ok: true, task_id: task.id, status: task.status });
    } catch (e) {
      return S({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }),
});
