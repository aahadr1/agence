import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Calendrier du logiciel : action=list (agenda du partenaire sur une période) ou action=create (RDV, rappel d'appel, démo — lié à une opportunité CRM via opportunity_id). « Cale un rappel mardi 10h avec Dupont » → create + event_type callback.",
  args: {
    action: tool.schema.enum(["list", "create"]),
    title: tool.schema.string().optional().describe("Requis pour create"),
    description: tool.schema.string().nullable().optional(),
    event_type: tool.schema
      .enum(["prospect_call", "demo", "internal", "deadline", "focus_block", "callback", "other"])
      .optional(),
    starts_at: tool.schema.string().optional().describe("ISO avec fuseau (2026-07-15T10:00:00+02:00) — requis pour create"),
    ends_at: tool.schema.string().optional().describe("Défaut : starts_at + 30 min"),
    location: tool.schema.string().nullable().optional(),
    opportunity_id: tool.schema.string().nullable().optional().describe("Lie l'événement au prospect CRM"),
    lead_id: tool.schema.string().nullable().optional(),
    from: tool.schema.string().optional().describe("Pour list : début ISO (défaut maintenant)"),
    to: tool.schema.string().optional().describe("Pour list : fin ISO (défaut +7 jours)"),
    scope: tool.schema.enum(["mine", "org"]).optional().describe("Pour list (défaut mine)"),
  },
  execute: guardedExecute("calendar_events", 20_000, async (args: any, ctx: any) => {
    const { action, ...rest } = args;
    if (action === "list") {
      return J(await gateway("calendar/events", { params: { from: rest.from, to: rest.to, scope: rest.scope }, ctx }));
    }
    if (!rest.title || !rest.starts_at) return J({ error: "title et starts_at requis pour create" });
    return J(await gateway("calendar/events", { method: "POST", body: rest, ctx }));
  }),
});
