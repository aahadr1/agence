import { tool } from "@opencode-ai/plugin";
import { webSearchBridge, resiFetch } from "./_bridge";
import {
  classifyPhones,
  classifyEmails,
  extractEmails,
  extractSocials,
  osintDorks,
  domainOf,
} from "./_enrich";

const S = (o: unknown) => JSON.stringify(o, null, 2);

/**
 * person_osint — UNE passe profonde d'OSINT sur un dirigeant, orientée contacts
 * réellement utiles (MOBILE 06/07, email nominatif/perso). Techniques et ordre de
 * priorité VALIDÉS EMPIRIQUEMENT (batch de test réel sur 5 niches différentes via
 * IP résidentielle — artisan, immobilier, photographe, institut, restaurant) :
 *   1. malt/leboncoin/doctolib : le PRO expose lui-même son contact direct.
 *   2. "nom" + gmail/email : remonte des pages qui contiennent mobile ET email.
 *   3. "nom" + 06/07 : bon complément, gagnant parfois quand 1-2 échouent.
 *   4. linkedin / presse / réseaux / annuaires : escalade si rien trouvé.
 * Un contact vu depuis 2+ domaines DIFFÉRENTS = confidence "high" (recoupement
 * indépendant, cf. cas réel où 3 sources ont confirmé le même mobile+email).
 * Conçu pour être rappelé plusieurs fois par le subagent `osint` avec d'autres
 * `intents` (escalade) tant que le mobile n'est pas trouvé — ne JAMAIS abandonner.
 */
export default tool({
  description:
    "Passe profonde d'OSINT sur un DIRIGEANT (prospection B2B) pour trouver ses contacts utiles : " +
    "MOBILE (06/07) et EMAIL nominatif/personnel — pas le fixe du standard ni le contact@ générique. " +
    "Techniques classées par efficacité prouvée (Malt/LeBonCoin/Doctolib, dorks nom+email, nom+mobile…). " +
    "Renvoie un `confidence` par contact (high = confirmé par 2+ sources indépendantes) et des SUGGESTIONS " +
    "d'escalade si rien trouvé. À RAPPELER avec d'autres `intents` (ou après director_mandates) tant qu'on " +
    "n'a pas le mobile — ne jamais abandonner après un seul essai.",
  args: {
    name: tool.schema.string().describe("Nom complet du dirigeant (ex: 'Julien Duret')"),
    company: tool.schema.string().nullable().optional().describe("Entreprise (contexte)"),
    city: tool.schema.string().nullable().optional().describe("Ville (contexte)"),
    domain: tool.schema.string().nullable().optional().describe("Domaine du site (pour emails nominatifs)"),
    intents: tool.schema
      .array(tool.schema.enum(["malt", "mobile", "email", "email_perso", "email_domaine", "linkedin", "presse", "reseaux", "annuaire"]))
      .nullable()
      .optional()
      .describe("Angles à explorer cette passe (défaut: malt, email, mobile — les plus efficaces prouvés)"),
    fetch_pages: tool.schema.boolean().default(true).describe("Lire les pages prometteuses (plus profond)"),
    max_pages: tool.schema.number().default(6).describe("Pages à lire (1-10)"),
  },
  async execute(args) {
    const person = args.name;
    const intents = (args.intents && args.intents.length ? args.intents : ["malt", "email", "mobile"]) as string[];
    const maxPages = Math.min(Math.max(args.max_pages ?? 6, 1), 10);

    const allDorks = osintDorks(person, {
      company: args.company ?? undefined,
      city: args.city ?? undefined,
      domain: args.domain ?? undefined,
    });
    const dorks = allDorks.filter((d) => intents.includes(d.intent));

    // provenance : phone/email -> ensemble des DOMAINES distincts où on l'a vu
    const phoneSources = new Map<string, { display: string; mobile: boolean; domains: Set<string> }>();
    const emailSources = new Map<string, { domains: Set<string>; nominative: boolean; personal: boolean }>();

    function track(text: string, sourceUrl: string) {
      const dom = domainOf(sourceUrl) || sourceUrl;
      const ph = classifyPhones(text);
      for (const hit of ph.all) {
        const e = phoneSources.get(hit.number) || { display: hit.display, mobile: hit.mobile, domains: new Set() };
        e.domains.add(dom);
        phoneSources.set(hit.number, e);
      }
      const emails = classifyEmails(extractEmails(text, args.domain ?? undefined), person);
      for (const em of emails) {
        const e = emailSources.get(em.email) || { domains: new Set(), nominative: em.nominative, personal: em.personal_host };
        e.domains.add(dom);
        emailSources.set(em.email, e);
      }
    }

    const tried: { intent: string; q: string; n: number }[] = [];
    const serp: { intent: string; title: string; url: string; snippet: string }[] = [];

    // 1. Requêtes résidentielles (séquentiel = fiable sous charge)
    for (const d of dorks) {
      try {
        const r: any = await webSearchBridge(d.q, 6);
        const results = r.results || [];
        tried.push({ intent: d.intent, q: d.q, n: results.length });
        for (const x of results) {
          serp.push({ intent: d.intent, title: x.title, url: x.url, snippet: x.snippet || "" });
          track(`${x.title} ${x.snippet || ""}`, x.url);
        }
      } catch {
        tried.push({ intent: d.intent, q: d.q, n: -1 });
      }
    }

    // 2. Pages prometteuses à lire en profondeur (Malt/LBC/Doctolib/FB/site propre/PDF/
    //    annuaires) : c'est souvent là, pas dans le snippet, que le contact apparaît.
    const CONTACT_HINT = /\b0[67]\b|06|07|portable|mobile|whatsapp|gmail|@|contact|tél|tel/i;
    const FETCHABLE =
      /malt\.fr|leboncoin|doctolib|facebook\.com|instagram\.com|pagesjaunes|societe\.com|verif|manageo|infogreffe|infobel|kompass|maps\.google|\.pdf($|\?)|\.fr\b|\.com\b/i;
    const scored = serp
      .map((s) => ({
        s,
        score:
          (args.domain && s.url.includes(args.domain) ? 5 : 0) +
          (/malt\.fr|leboncoin|doctolib/i.test(s.url) ? 4 : 0) +
          (/facebook\.com\/[^/]+\/?($|about)/i.test(s.url) ? 3 : 0) +
          (/\.pdf($|\?)/i.test(s.url) ? 3 : 0) +
          (/pagesjaunes|societe\.com|verif|manageo/i.test(s.url) ? 2 : 0) +
          (CONTACT_HINT.test(s.snippet) ? 2 : 0) +
          (/linkedin\.com/i.test(s.url) ? -2 : 0), // LinkedIn cache les coordonnées derrière login
      }))
      .filter((x) => x.score > 0 && FETCHABLE.test(x.s.url))
      .sort((a, b) => b.score - a.score);

    const fetched: { url: string; found: boolean }[] = [];
    const seenUrls = new Set<string>();
    if (args.fetch_pages !== false) {
      for (const { s } of scored) {
        if (fetched.length >= maxPages) break;
        if (seenUrls.has(s.url)) continue;
        seenUrls.add(s.url);
        try {
          const r = await resiFetch(s.url, { maxBytes: 900_000 });
          if (r.ok && r.body) {
            const text = r.body.replace(/<[^>]+>/g, " ");
            const before = phoneSources.size + emailSources.size;
            track(text, s.url);
            fetched.push({ url: s.url, found: phoneSources.size + emailSources.size > before });
          }
        } catch {}
      }
    }

    // 3. Synthèse avec confiance par recoupement (2+ domaines indépendants = high)
    const mobiles = [...phoneSources.entries()]
      .filter(([, v]) => v.mobile)
      .map(([number, v]) => ({ number, display: v.display, confidence: v.domains.size >= 2 ? "high" : "single-source", sources: [...v.domains] }))
      .sort((a, b) => (b.confidence === "high" ? 1 : 0) - (a.confidence === "high" ? 1 : 0));
    const landlines = [...phoneSources.entries()]
      .filter(([, v]) => !v.mobile)
      .map(([number, v]) => ({ number, display: v.display, sources: [...v.domains] }));
    const emails = [...emailSources.entries()]
      .map(([email, v]) => ({
        email,
        nominative: v.nominative,
        personal_host: v.personal,
        confidence: v.domains.size >= 2 ? "high" : "single-source",
        sources: [...v.domains],
      }))
      .sort((a, b) => {
        const score = (x: any) => (x.nominative ? 3 : 0) + (x.personal_host ? 2 : 0) + (x.confidence === "high" ? 2 : 0);
        return score(b) - score(a);
      });

    const socialsAgg = { facebook: null as string | null, instagram: null as string | null, linkedin: null as string | null };
    for (const s of serp) {
      const soc = extractSocials(`${s.title} ${s.snippet} ${s.url}`);
      for (const k of Object.keys(socialsAgg) as (keyof typeof socialsAgg)[]) if (!socialsAgg[k] && soc[k]) socialsAgg[k] = soc[k];
    }
    const articles = serp
      .filter((s) => s.intent === "presse" || /actu|presse|journal|ledauphine|estrepublicain|ouest-france|lavoixdunord|lefigaro|20minutes|francebleu/i.test(s.url))
      .map((s) => ({ title: s.title, url: s.url }))
      .slice(0, 6);

    const mobileFound = mobiles.length > 0;
    const bestEmail = emails[0]?.email ?? null;

    // 4. Suggestions d'escalade — ne JAMAIS abandonner : angles suivants à essayer
    const suggestions: string[] = [];
    if (!mobileFound || !bestEmail) {
      const untried = ["malt", "email", "mobile", "linkedin", "reseaux", "annuaire", "presse"].filter((i) => !intents.includes(i));
      if (untried.length) suggestions.push(`Relancer person_osint avec intents=${JSON.stringify(untried.slice(0, 3))}.`);
      suggestions.push(
        "director_mandates sur ce dirigeant, puis maps_scrape sur chacune de ses AUTRES sociétés : " +
        "chaque mandat a sa propre fiche Maps, donc potentiellement un autre mobile/tel affiché.",
      );
      suggestions.push("Lire la page Facebook '/about' et la bio Instagram en détail (souvent un 06/07 ou un lien WhatsApp).");
      suggestions.push("Ouvrir un PDF du site (devis, plaquette, mentions légales) avec web_fetch — signature = souvent le mobile direct.");
      if (args.company) suggestions.push(`web_search '"${person}" ${args.company} avis' — les réponses du gérant aux avis citent parfois un contact direct.`);
    }

    return S({
      person,
      company: args.company ?? null,
      mobile_found: mobileFound,
      mobiles,
      landlines,
      emails: emails.slice(0, 8),
      best_email: bestEmail,
      socials: socialsAgg,
      articles,
      pages_read: fetched,
      searches: tried,
      escalation_suggestions: suggestions,
    });
  },
});
