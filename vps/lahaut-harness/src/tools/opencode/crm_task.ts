import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Tâches CRM du partenaire : list (mes tâches / de l'équipe, filtre échéance), create (« rappelle-le jeudi 10h » → tâche datée liée au prospect), complete, update. C'est l'outil d'ORGANISATION central : chaque engagement pris doit devenir une tâche datée.",
  args: {
    action: tool.schema.enum(["list", "create", "complete", "update"]),
    task_id: tool.schema.string().optional().describe("Requis pour complete/update"),
    title: tool.schema.string().optional().describe("Requis pour create"),
    description: tool.schema.string().nullable().optional(),
    due_at: tool.schema.string().nullable().optional().describe("Échéance ISO (2026-07-16T10:00:00+02:00)"),
    reminder_at: tool.schema.string().nullable().optional(),
    priority: tool.schema.enum(["low", "medium", "high"]).optional(),
    opportunity_id: tool.schema.string().nullable().optional(),
    account_id: tool.schema.string().nullable().optional(),
    contact_id: tool.schema.string().nullable().optional(),
    assigned_to: tool.schema.string().nullable().optional().describe("user_id d'un coéquipier (voir agent_whoami), défaut: le partenaire courant"),
    scope: tool.schema.enum(["mine", "org"]).optional().describe("Pour list (défaut mine)"),
    due: tool.schema.enum(["today", "overdue", "week"]).optional().describe("Filtre échéance pour list"),
    status: tool.schema.enum(["todo", "in_progress", "done", "cancelled"]).optional(),
  },
  execute: guardedExecute("crm_task", 20_000, async (args: any, ctx: any) => {
    const { action, ...rest } = args;
    if (action === "list") {
      return J(await gateway("crm/tasks", { params: { scope: rest.scope, due: rest.due, status: rest.status }, ctx }));
    }
    if (action === "create") {
      if (!rest.title) return J({ error: "title requis pour create" });
      return J(await gateway("crm/tasks", { method: "POST", body: rest, ctx }));
    }
    if (!rest.task_id) return J({ error: "task_id requis" });
    const body = action === "complete" ? { task_id: rest.task_id, status: "done" } : rest;
    return J(await gateway("crm/tasks", { method: "PATCH", body, ctx }));
  }),
});
