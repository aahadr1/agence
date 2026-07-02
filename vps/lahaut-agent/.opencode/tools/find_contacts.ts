import { tool } from "@opencode-ai/plugin";
import { mapsScrapeBridge, webSearchBridge, socialsBridge, resiFetch } from "./_bridge";
import {
  frenchCompanies,
  extractEmails,
  extractPhones,
  extractSocials,
  extractSiren,
  emailPatterns,
  cleanPersonName,
  pickOfficialSite,
  domainOf,
  type Socials,
} from "./_enrich";

/**
 * find_contacts — enrichissement COMPLET d'une entreprise en une passe.
 * Combine : registre officiel (dirigeants + SIREN) · Google Maps (tel/site/adresse) ·
 * site web (emails/tel/socials) · recherche résidentielle (LinkedIn/Insta/FB) ·
 * génération de patterns email pour le dirigeant. Tout via l'IP résidentielle.
 */
export default tool({
  description:
    "ENRICHISSEMENT COMPLET d'une entreprise en un appel. À partir d'un nom (+ ville) — ou d'un site / SIREN — " +
    "trouve : le(s) DIRIGEANT(S) (registre officiel), le SITE web, les EMAILS, les TÉLÉPHONES, les RÉSEAUX SOCIAUX " +
    "(Facebook/Instagram/LinkedIn), le SIREN, et des PATTERNS d'email probables pour le dirigeant. " +
    "Toutes les requêtes sortent par l'IP résidentielle du Mac. Prend 30-90s. C'est l'outil à privilégier pour " +
    "qualifier un prospect en profondeur.",
  args: {
    name: tool.schema.string().describe("Nom de l'entreprise"),
    city: tool.schema.string().nullable().optional().describe("Ville / commune (améliore la précision)"),
    website: tool.schema.string().nullable().optional().describe("Site connu (évite la recherche)"),
    siren: tool.schema.string().nullable().optional().describe("SIREN connu (match registre exact)"),
    postal_code: tool.schema.string().nullable().optional().describe("Code postal connu"),
    skip_socials: tool.schema.boolean().default(false).describe("Passer la recherche réseaux sociaux (plus rapide)"),
  },
  async execute(args): Promise<ReturnType<typeof JSON.parse>> {
    const name = args.name;
    const city = args.city ?? "";
    let website = args.website ?? undefined;
    let siren = args.siren ?? undefined;
    let postal = args.postal_code ?? undefined;

    const card: any = { input: { name, city: city || null }, sources: [] as string[] };

    // ── Phase 1 (parallèle) : Maps · registre initial · recherche site ─────────
    const [mapsR, govR, searchR] = await Promise.allSettled([
      website ? Promise.resolve(null) : mapsScrapeBridge(`${name} ${city}`.trim(), 3, true),
      frenchCompanies({ q: name, postal, per_page: 3 }),
      website ? Promise.resolve(null) : webSearchBridge(`${name} ${city} site officiel`.trim(), 8),
    ]);

    if (mapsR.status === "fulfilled" && (mapsR.value as any)?.leads?.length) {
      const leads = (mapsR.value as any).leads;
      const hit = leads.find((l: any) => l.website_url) || leads[0];
      card.maps = {
        name: hit.business_name,
        phone: hit.phone,
        address: hit.address,
        website: hit.website_url,
        rating: hit.rating,
        reviews: hit.review_count,
      };
      if (hit.website_url && !website) website = hit.website_url;
      if (hit.phone) card.phone_maps = hit.phone;
      const pc = (hit.address || "").match(/\b(\d{5})\b/);
      if (pc && !postal) postal = pc[1];
      card.sources.push("google_maps");
    }
    if (!website && searchR.status === "fulfilled" && (searchR.value as any)?.results) {
      website = pickOfficialSite((searchR.value as any).results.map((r: any) => r.url)) ?? undefined;
      if (website) card.sources.push("google_search");
    }
    card.website = website ?? null;
    card.domain = website ? domainOf(website) : null;

    // ── Phase 2 : contacts sur le site (home + contact/mentions) ───────────────
    let socialsFromSite: Socials | null = null;
    if (website) {
      const pages = [website];
      try {
        const home = await resiFetch(website, { maxBytes: 1_200_000 });
        if (home.ok && home.body) {
          for (const m of home.body.matchAll(/href=["']([^"']+)["']/gi)) {
            if (/contact|mentions|legal|a-?propos|apropos|about|equipe|team/i.test(m[1])) {
              try {
                pages.push(new URL(m[1], website).href);
              } catch {}
            }
          }
        }
      } catch {}
      let html = "";
      let text = "";
      for (const u of [...new Set(pages)].slice(0, 4)) {
        try {
          const r = await resiFetch(u, { maxBytes: 1_200_000 });
          if (r.ok && r.body) {
            html += "\n" + r.body;
            text += "\n" + r.body.replace(/<[^>]+>/g, " ");
          }
        } catch {}
      }
      if (html) {
        card.emails = extractEmails(html, card.domain);
        card.phones = extractPhones(text);
        socialsFromSite = extractSocials(html);
        const s = extractSiren(text);
        if (s && !siren) siren = s;
        card.sources.push("site_web");
      }
    }

    // ── Phase 3 : registre précis (SIREN si connu, sinon nom+postal) ───────────
    let company: any = null;
    if (govR.status === "fulfilled" && (govR.value as any)?.ok && (govR.value as any).results.length && !siren) {
      company = (govR.value as any).results[0];
    }
    if (siren) {
      const g = await frenchCompanies({ siren, per_page: 1 });
      if (g.ok && g.results[0]) company = g.results[0];
    } else if (!company && postal) {
      const g = await frenchCompanies({ q: name, postal, per_page: 3 });
      if (g.ok && g.results[0]) company = g.results[0];
    }
    if (company) {
      card.company = {
        siren: company.siren,
        name: company.name,
        naf: company.naf,
        legal_form: company.legal,
        created: company.created,
        headcount: company.effectif,
        address: company.address,
      };
      card.dirigeants = company.dirigeants;
      card.siren = company.siren;
      card.sources.push("registre_gouv");
    } else if (siren) {
      card.siren = siren;
    }

    // ── Phase 4 : réseaux sociaux (dirigeant → LinkedIn) ───────────────────────
    const person = cleanPersonName(card.dirigeants?.[0]?.nom);
    card.dirigeant = person;
    const socials: Socials = socialsFromSite || {
      facebook: null, instagram: null, linkedin: null, twitter: null, youtube: null, tiktok: null,
    };
    if (!args.skip_socials) {
      const only = ["linkedin"];
      if (!socials.instagram) only.push("instagram");
      if (!socials.facebook) only.push("facebook");
      try {
        const soc: any = await socialsBridge({ name, city, person: person ?? undefined, only });
        card.social_candidates = soc.found;
        for (const k of only) {
          if (!(socials as any)[k] && soc.found?.[k]?.[0]) (socials as any)[k] = soc.found[k][0].url;
        }
        card.dirigeant_linkedin =
          soc.found?.linkedin?.find((x: any) => x.url.includes("/in/"))?.url ||
          soc.found?.linkedin?.[0]?.url ||
          null;
        card.sources.push("social_search");
      } catch {}
    }
    card.socials = socials;

    // ── Phase 5 : patterns email dirigeant ─────────────────────────────────────
    if (person && card.domain) card.email_patterns = emailPatterns(person, card.domain);

    // ── Synthèse ───────────────────────────────────────────────────────────────
    card.sources = [...new Set(card.sources)];
    card.summary = {
      dirigeant: person,
      role: card.dirigeants?.[0]?.role ?? null,
      best_email: card.emails?.[0] ?? null,
      best_phone: card.phones?.[0] ?? card.phone_maps ?? null,
      website: card.website,
      linkedin: card.dirigeant_linkedin ?? socials.linkedin,
      instagram: socials.instagram,
      facebook: socials.facebook,
      siren: card.siren ?? null,
      likely_owner_email: card.email_patterns?.[0] ?? null,
    };
    return JSON.stringify(card, null, 2);
  },
});
