import { tool } from "../shim";
import { bridgeErrorPayload, resiFetch, renderPage } from "./_bridge";
import { htmlToText } from "./_enrich";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Récupère une page web via l'IP MOBILE 4G. Par défaut fetch HTTP rapide via SOCKS (renvoie le texte). " +
    "Mettre render=true pour exécuter le JavaScript via le worker Chrome (sites SPA/anti-bot). " +
    "Utile pour lire un site d'entreprise, une fiche, un article, une page contact.",
  args: {
    url: tool.schema.string().describe("URL http(s) à récupérer"),
    render: tool.schema.boolean().default(false).describe("Rendre avec un vrai navigateur (JS)"),
    include_html: tool.schema.boolean().default(false).describe("Inclure le HTML brut en plus du texte"),
    max_chars: tool.schema.number().default(12000).describe("Longueur max du texte renvoyé"),
  },
  execute: guardedExecute("web_fetch", 140_000, async (args: any) => {
    const maxChars = Math.min(Math.max(args.max_chars ?? 12000, 500), 100000);
    try {
      if (args.render) {
        const r: any = await renderPage(args.url, { html: !!args.include_html, settle: 1000 });
        return S({
          status: r.status,
          title: r.title,
          url: r.url,
          text: (r.text || "").slice(0, maxChars),
          html: args.include_html ? r.html : undefined,
          links: (r.links || []).slice(0, 100),
        });
      }
      const r = await resiFetch(args.url, { maxBytes: 1_500_000 });
      const text = htmlToText(r.body || "");
      return S({
        status: r.status,
        url: r.url,
        text: text.slice(0, maxChars),
        html: args.include_html ? (r.body || "").slice(0, 200000) : undefined,
      });
    } catch (e) {
      return S(bridgeErrorPayload(e));
    }
  }),
});
