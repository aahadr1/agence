import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

export default tool({
  description:
    "Identité active : pour quel partenaire cette session agit, son équipe, et les coéquipiers (user_id + prénom) — indispensable pour assigner une tâche à quelqu'un d'autre. Aussi le test de santé du lien agent ↔ logiciel interne.",
  args: {},
  execute: guardedExecute("agent_whoami", 15_000, async (_args: any, ctx: any) => {
    const res = await gateway("whoami", { ctx });
    return J(res);
  }),
});
