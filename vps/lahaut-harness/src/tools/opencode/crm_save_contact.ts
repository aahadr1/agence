import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

const opt = () => tool.schema.string().nullable().optional();

export default tool({
  description:
    "Crée ou met à jour un CONTACT dans le CRM (personne physique : dirigeant, interlocuteur). Match par id, sinon email, sinon nom+compte. Lie-le à son compte via account_id.",
  args: {
    id: tool.schema.string().optional().describe("UUID du contact pour une mise à jour"),
    full_name: tool.schema.string().optional().describe("Nom complet (requis à la création)"),
    account_id: opt().describe("UUID du compte (entreprise) de rattachement"),
    role: opt().describe("Fonction : gérant, directrice…"),
    phone: opt(),
    email: opt(),
    linkedin_url: opt(),
  },
  execute: guardedExecute("crm_save_contact", 20_000, async (args: any, ctx: any) => {
    const res = await gateway("crm/contact", { method: "POST", body: args, ctx });
    return J(res);
  }),
});
