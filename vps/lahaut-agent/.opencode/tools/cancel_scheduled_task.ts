import { tool } from "@opencode-ai/plugin";
import { cancelTask } from "./_scheduler";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description: "Annule une mission planifiée (mode OBJECTIF différé) avant son exécution.",
  args: {
    task_id: tool.schema.string().describe("ID de la tâche (voir list_scheduled_tasks)"),
  },
  async execute(args) {
    try {
      const task = await cancelTask(args.task_id);
      return S({ ok: true, task_id: task.id, status: task.status });
    } catch (e) {
      return S({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  },
});
