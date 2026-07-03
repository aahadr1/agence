/**
 * _scheduler.ts — accès direct au fichier partagé des tâches planifiées.
 * Auto-contenu (pas d'import relatif vers /opt/lahaut-workspace/scheduler.ts,
 * qui n'existe QUE dans cet arbre) → fonctionne à l'identique dans
 * /opt/lahaut-agent (Web UI) ET /opt/lahaut-workspace (Telegram), tant que
 * LAHAUT_SCHEDULER_DATA_DIR pointe vers le MÊME dossier des deux côtés
 * (sinon la Web UI écrirait dans un fichier que le poller Telegram ne lit
 * jamais — c'était le bug avant ce fix).
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";

export const SCHEDULED_TASK_STATUSES = ["scheduled", "running", "completed", "failed", "cancelled"] as const;
export type ScheduledTaskStatus = (typeof SCHEDULED_TASK_STATUSES)[number];

export interface ScheduledTask {
  id: string;
  title: string;
  prompt: string;
  scheduled_for: string;
  timezone: string;
  status: ScheduledTaskStatus;
  source_session_id?: string;
  notify?: boolean;
  created_at: string;
  updated_at: string;
  started_at?: string;
  completed_at?: string;
  opencode_session_id?: string;
  result_summary?: string;
  error_message?: string;
  attempt_count: number;
  max_attempts: number;
}

const DATA_DIR =
  process.env.LAHAUT_SCHEDULER_DATA_DIR?.trim() ||
  process.env.TELEGRAM_BRIDGE_DATA_DIR?.trim() ||
  `${process.cwd()}/data`;
const TASKS_FILE = `${DATA_DIR}/scheduled-tasks.json`;

async function readTasks(): Promise<ScheduledTask[]> {
  if (!existsSync(TASKS_FILE)) return [];
  try {
    const raw = await readFile(TASKS_FILE, "utf8");
    return raw ? (JSON.parse(raw) as ScheduledTask[]) : [];
  } catch {
    return [];
  }
}

async function writeTasks(tasks: ScheduledTask[]): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const sorted = [...tasks].sort(
    (a, b) => new Date(a.scheduled_for).getTime() - new Date(b.scheduled_for).getTime() || a.created_at.localeCompare(b.created_at),
  );
  await writeFile(TASKS_FILE, JSON.stringify(sorted, null, 2), "utf8");
}

export async function listTasks(status?: ScheduledTaskStatus | "all"): Promise<ScheduledTask[]> {
  const tasks = await readTasks();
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
  const tasks = await readTasks();
  tasks.push(task);
  await writeTasks(tasks);
  return task;
}

export async function cancelTask(id: string): Promise<ScheduledTask> {
  const tasks = await readTasks();
  const idx = tasks.findIndex((t) => t.id === id);
  if (idx < 0) throw new Error(`Tâche planifiée introuvable: ${id}`);
  tasks[idx] = { ...tasks[idx], status: "cancelled", completed_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  await writeTasks(tasks);
  return tasks[idx];
}
