/** Acces au meme stockage verrouille que le poller Telegram. */
import { randomUUID } from "node:crypto";
import {
  SCHEDULED_TASK_STATUSES,
  mutateScheduledTasks,
  readScheduledTasks,
  sortScheduledTasks,
  type ScheduledTask,
  type ScheduledTaskStatus,
} from "./_scheduler_store";

export { SCHEDULED_TASK_STATUSES };
export type { ScheduledTask, ScheduledTaskStatus };

export async function listTasks(status?: ScheduledTaskStatus | "all"): Promise<ScheduledTask[]> {
  const tasks = sortScheduledTasks(await readScheduledTasks());
  return !status || status === "all" ? tasks : tasks.filter((t) => t.status === status);
}

export async function createTask(input: {
  title: string;
  prompt: string;
  scheduled_for: string;
  timezone?: string;
  source_session_id?: string;
  notify?: boolean;
  max_attempts?: number;
}): Promise<ScheduledTask> {
  const when = new Date(input.scheduled_for);
  if (Number.isNaN(when.getTime())) throw new Error("scheduled_for doit être une date ISO 8601 valide.");
  if (when.getTime() < Date.now() - 60_000) throw new Error("scheduled_for doit être dans le futur.");
  if (!input.title?.trim()) throw new Error("title requis.");
  if (!input.prompt?.trim()) throw new Error("prompt requis.");

  const now = new Date().toISOString();
  const task: ScheduledTask = {
    id: randomUUID(),
    title: input.title.trim(),
    prompt: input.prompt.trim(),
    scheduled_for: when.toISOString(),
    timezone: input.timezone?.trim() || "Europe/Paris",
    status: "scheduled",
    source_session_id: input.source_session_id,
    notify: input.notify ?? true,
    created_at: now,
    updated_at: now,
    attempt_count: 0,
    max_attempts: Math.max(1, Math.min(input.max_attempts ?? 3, 10)),
  };
  return mutateScheduledTasks((tasks) => {
    tasks.push(task);
    return task;
  });
}

export async function cancelTask(id: string): Promise<ScheduledTask> {
  return mutateScheduledTasks((tasks) => {
    const idx = tasks.findIndex((t) => t.id === id);
    if (idx < 0) throw new Error(`Tâche planifiée introuvable: ${id}`);
    const now = new Date().toISOString();
    tasks[idx] = { ...tasks[idx], status: "cancelled", completed_at: now, updated_at: now };
    return tasks[idx];
  });
}
