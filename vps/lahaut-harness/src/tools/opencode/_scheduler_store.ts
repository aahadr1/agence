import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  type FileHandle,
} from "node:fs/promises";

export const SCHEDULED_TASK_STATUSES = [
  "scheduled",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;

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

export const TASKS_FILE = `${DATA_DIR}/scheduled-tasks.json`;
const BACKUP_FILE = `${TASKS_FILE}.bak`;
const LOCK_FILE = `${TASKS_FILE}.lock`;
const LOCK_WAIT_MS = positiveNumber(process.env.LAHAUT_SCHEDULER_LOCK_WAIT_MS, 30_000);
const LOCK_STALE_MS = positiveNumber(process.env.LAHAUT_SCHEDULER_LOCK_STALE_MS, 120_000);

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNodeError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function validateTasks(value: unknown): ScheduledTask[] {
  if (!Array.isArray(value)) {
    throw new Error(`Fichier planificateur invalide: ${TASKS_FILE} ne contient pas un tableau JSON.`);
  }
  for (const [index, task] of value.entries()) {
    if (!task || typeof task !== "object") {
      throw new Error(`Fichier planificateur invalide: entree ${index} incorrecte.`);
    }
    const candidate = task as Partial<ScheduledTask>;
    if (
      typeof candidate.id !== "string" ||
      typeof candidate.status !== "string" ||
      !SCHEDULED_TASK_STATUSES.includes(candidate.status as ScheduledTaskStatus)
    ) {
      throw new Error(`Fichier planificateur invalide: entree ${index} sans id/statut valide.`);
    }
  }
  return value as ScheduledTask[];
}

export function sortScheduledTasks(tasks: ScheduledTask[]): ScheduledTask[] {
  return [...tasks].sort((a, b) => {
    const at = new Date(a.scheduled_for).getTime();
    const bt = new Date(b.scheduled_for).getTime();
    return at - bt || a.created_at.localeCompare(b.created_at);
  });
}

export async function readScheduledTasks(): Promise<ScheduledTask[]> {
  let raw: string;
  try {
    raw = await readFile(TASKS_FILE, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return [];
    throw error;
  }

  if (!raw.trim()) {
    throw new Error(`Fichier planificateur vide: ${TASKS_FILE}. Aucune ecriture ne sera effectuee.`);
  }

  try {
    return validateTasks(JSON.parse(raw));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Impossible de lire ${TASKS_FILE}: ${reason} Le fichier est preserve; sauvegarde disponible dans ${BACKUP_FILE}.`,
    );
  }
}

async function acquireLock(): Promise<FileHandle> {
  await mkdir(DATA_DIR, { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;

  while (true) {
    try {
      const handle = await open(LOCK_FILE, "wx", 0o600);
      await handle.writeFile(
        JSON.stringify({ pid: process.pid, acquired_at: new Date().toISOString() }),
        "utf8",
      );
      await handle.sync();
      return handle;
    } catch (error) {
      if (!isNodeError(error, "EEXIST")) throw error;

      try {
        const lockStat = await stat(LOCK_FILE);
        if (Date.now() - lockStat.mtimeMs > LOCK_STALE_MS) {
          await unlink(LOCK_FILE);
          continue;
        }
      } catch (statError) {
        if (isNodeError(statError, "ENOENT")) continue;
        throw statError;
      }

      if (Date.now() >= deadline) {
        throw new Error(
          `Planificateur occupe depuis plus de ${LOCK_WAIT_MS} ms (${LOCK_FILE}). Reessayer sans ecraser le fichier.`,
        );
      }
      await sleep(25 + Math.floor(Math.random() * 75));
    }
  }
}

async function releaseLock(handle: FileHandle): Promise<void> {
  await handle.close().catch(() => undefined);
  await unlink(LOCK_FILE).catch((error) => {
    if (!isNodeError(error, "ENOENT")) throw error;
  });
}

async function writeScheduledTasksAtomic(tasks: ScheduledTask[]): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const tempFile = `${TASKS_FILE}.${process.pid}.${randomUUID()}.tmp`;
  let tempHandle: FileHandle | undefined;

  try {
    tempHandle = await open(tempFile, "wx", 0o600);
    await tempHandle.writeFile(JSON.stringify(sortScheduledTasks(tasks), null, 2), "utf8");
    await tempHandle.sync();
    await tempHandle.close();
    tempHandle = undefined;

    await copyFile(TASKS_FILE, BACKUP_FILE).catch((error) => {
      if (!isNodeError(error, "ENOENT")) throw error;
    });
    await rename(tempFile, TASKS_FILE);
  } finally {
    await tempHandle?.close().catch(() => undefined);
    await unlink(tempFile).catch((error) => {
      if (!isNodeError(error, "ENOENT")) throw error;
    });
  }
}

export async function mutateScheduledTasks<T>(
  mutation: (tasks: ScheduledTask[]) => T | Promise<T>,
): Promise<T> {
  const lock = await acquireLock();
  try {
    const tasks = await readScheduledTasks();
    const result = await mutation(tasks);
    await writeScheduledTasksAtomic(tasks);
    return result;
  } finally {
    await releaseLock(lock);
  }
}
