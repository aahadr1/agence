import { tool } from "@opencode-ai/plugin";
import { resiFetch } from "./_bridge";
import { extractEmails, extractPhones, extractSocials, extractSiren, domainOf } from "./_enrich";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Extrait les COORDONNÉES d'un site d'entreprise (depuis l'IP résidentielle) : emails, téléphones, " +
    "réseaux sociaux (Facebook/Instagram/LinkedIn/…), SIREN. Explore automatiquement la page d'accueil + " +
    "les pages Contact / Mentions légales / À propos. Donne une URL de site.",
  args: {
    url: tool.schema.string().describe("URL du site (ex: https://exemple.fr)"),
    deep: tool.schema.boolean().default(true).describe("Explorer aussi les pages contact/mentions/à-propos"),
  },
  async execute(args) {
    let base = args.url.trim();
    if (!/^https?:\/\//i.test(base)) base = "https://" + base;
    const domain = domainOf(base);
    const pages = [base];
    try {
      const home = await resiFetch(base, { maxBytes: 1_200_000 });
      if (home.ok && home.body && args.deep !== false) {
        for (const m of home.body.matchAll(/href=["']([^"']+)["']/gi)) {
          if (/contact|mentions|legal|a-?propos|apropos|about|equipe|team|nous/i.test(m[1])) {
            try {
              pages.push(new URL(m[1], base).href);
            } catch {}
          }
        }
      }
      let html = home.ok ? home.body : "";
      for (const u of [...new Set(pages)].slice(1, 5)) {
        try {
          const r = await resiFetch(u, { maxBytes: 1_200_000 });
          if (r.ok && r.body) html += "\n" + r.body;
        } catch {}
      }
      const text = html.replace(/<[^>]+>/g, " ");
      return S({
        domain,
        emails: extractEmails(html, domain),
        phones: extractPhones(text),
        socials: extractSocials(html),
        siren: extractSiren(text),
        pages_scanned: [...new Set(pages)].slice(0, 5),
      });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  },
});
