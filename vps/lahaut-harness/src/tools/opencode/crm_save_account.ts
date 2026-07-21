import { tool } from "../shim";
import { guardedExecute } from "./_shared";
import { gateway, J } from "./_gateway";

const opt = () => tool.schema.string().nullable().optional();

export default tool({
  description:
    "Crée ou met à jour un COMPTE dans le CRM (entreprise cliente/prospect). Match par id, sinon par nom dans l'équipe. Toujours crm_search avant, pour ne pas dupliquer.",
  args: {
    id: tool.schema.string().optional().describe("UUID du compte pour une mise à jour"),
    name: tool.schema.string().optional().describe("Nom de l'entreprise (requis à la création)"),
    website_url: opt(),
    phone: opt(),
    email: opt(),
    address: opt(),
    niche: opt(),
  },
  execute: guardedExecute("crm_save_account", 20_000, async (args: any, ctx: any) => {
    const res = await gateway("crm/account", { method: "POST", body: args, ctx });
    return J(res);
  }),
});
