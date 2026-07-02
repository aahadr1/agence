/**
 * _enrich.ts — fonctions pures d'extraction & d'enrichissement (testées sur vraie
 * data). Zéro I/O ici ; l'I/O réseau passe par _bridge.ts.
 */

// ─── Registre officiel des entreprises françaises (dirigeants, GRATUIT, sans clé)
export interface GouvCompany {
  siren: string;
  name: string;
  naf: string | null;
  legal: string | null;
  created: string | null;
  effectif: string | null;
  etat: string | null;
  address: string | null;
  city: string | null;
  postal: string | null;
  dirigeants: { nom: string; role: string | null; type?: string }[];
}

const GENERIC_PREFIX =
  /\b(bijouterie|joaillerie|horlogerie|restaurant|brasserie|pizzeria|salon|coiffure|coiffeur|barbier|boulangerie|patisserie|boucherie|charcuterie|pharmacie|garage|auto|opticien|optique|fleuriste|institut|beaute|esthetique|spa|hotel|cabinet|agence|boutique|magasin|sarl|sas|sasu|eurl|ei|sci|entreprise|societe|ets|etablissements?)\b/gi;

export function distinctiveName(name: string): string {
  const cleaned = name
    .replace(GENERIC_PREFIX, " ")
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length >= 2 ? cleaned : name.trim();
}

export async function frenchCompanies(opts: {
  q?: string;
  siren?: string;
  postal?: string;
  dept?: string;
  per_page?: number;
  page?: number;
  strip?: boolean;
}): Promise<{ ok: true; total: number; results: GouvCompany[] } | { ok: false; error: string }> {
  const { q, siren, postal, dept, per_page = 5, page = 1, strip = true } = opts;
  const p = new URLSearchParams({ page: String(page), per_page: String(per_page) });
  if (siren) p.set("q", siren);
  else p.set("q", strip ? distinctiveName(q || "") : q || "");
  if (postal) p.set("code_postal", postal);
  if (dept) p.set("departement", dept);
  try {
    const res = await fetch(`https://recherche-entreprises.api.gouv.fr/search?${p}`, {
      signal: AbortSignal.timeout(15_000),
      headers: { "user-agent": "lahaut-agent/1.0" },
    });
    if (!res.ok) return { ok: false, error: `registre HTTP ${res.status}` };
    const d: any = await res.json();
    const results: GouvCompany[] = (d.results || []).map((r: any) => ({
      siren: r.siren,
      name: r.nom_complet || r.nom_raison_sociale,
      naf: r.activite_principale ?? null,
      legal: r.nature_juridique ?? null,
      created: r.date_creation ?? null,
      effectif: r.tranche_effectif_salarie ?? null,
      etat: r.etat_administratif ?? null,
      address: r.siege
        ? [r.siege.numero_voie, r.siege.type_voie, r.siege.libelle_voie, r.siege.code_postal, r.siege.libelle_commune]
            .filter(Boolean)
            .join(" ")
        : null,
      city: r.siege?.libelle_commune ?? null,
      postal: r.siege?.code_postal ?? null,
      dirigeants: (r.dirigeants || [])
        .map((x: any) => ({
          nom: [x.prenoms, x.nom].filter(Boolean).join(" ").trim() || x.denomination || "",
          role: x.qualite ?? null,
          type: x.type_dirigeant,
        }))
        .filter((x: any) => x.nom),
    }));
    return { ok: true, total: d.total_results, results };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ─── extraction contacts ────────────────────────────────────────────────────
const JUNK_EMAIL =
  /\.(png|jpg|jpeg|gif|webp|svg|css|js|woff2?|ico)$|sentry|wixpress|example\.com|@2x|placeholder|your-?email|no-?reply@|@sentry|@example/i;

export function extractEmails(html: string, domain?: string | null): string[] {
  const found = new Set<string>();
  const re = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  for (const m of html.matchAll(re)) {
    const e = m[0].toLowerCase().replace(/^mailto:/, "");
    if (JUNK_EMAIL.test(e) || e.length > 60) continue;
    found.add(e);
  }
  const arr = [...found];
  if (domain) arr.sort((a, b) => (b.endsWith(domain) ? 1 : 0) - (a.endsWith(domain) ? 1 : 0));
  return arr.slice(0, 8);
}

export function extractPhones(text: string): string[] {
  const found = new Set<string>();
  const re = /(?:(?:\+33|0033)\s?[1-9]|0[1-9])(?:[\s.\-]?\d{2}){4}/g;
  for (const m of text.matchAll(re)) {
    let p = m[0].replace(/[\s.\-]/g, "");
    p = p.replace(/^0033/, "+33");
    if (/^0/.test(p)) p = "+33" + p.slice(1);
    if (p.length === 12) found.add(p);
  }
  return [...found].slice(0, 6);
}

export interface Socials {
  facebook: string | null;
  instagram: string | null;
  linkedin: string | null;
  twitter: string | null;
  youtube: string | null;
  tiktok: string | null;
}

export function extractSocials(html: string): Socials {
  const out: Socials = { facebook: null, instagram: null, linkedin: null, twitter: null, youtube: null, tiktok: null };
  const grab = (re: RegExp, key: keyof Socials) => {
    const m = html.match(re);
    if (m && !out[key]) out[key] = m[0].replace(/["'\\<> ]+$/, "");
  };
  grab(/https?:\/\/(?:www\.)?facebook\.com\/[A-Za-z0-9_.\-/]+/i, "facebook");
  grab(/https?:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9_.\-/]+/i, "instagram");
  grab(/https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:company|in)\/[A-Za-z0-9_.\-/%]+/i, "linkedin");
  grab(/https?:\/\/(?:www\.)?(?:twitter|x)\.com\/[A-Za-z0-9_]+/i, "twitter");
  grab(/https?:\/\/(?:www\.)?youtube\.com\/[A-Za-z0-9_@.\-/]+/i, "youtube");
  grab(/https?:\/\/(?:www\.)?tiktok\.com\/@[A-Za-z0-9_.]+/i, "tiktok");
  for (const k of Object.keys(out) as (keyof Socials)[]) {
    if (out[k] && /\/(sharer|share|plugins|tr|dialog|intent|home|login|hashtag)/i.test(out[k] as string)) out[k] = null;
  }
  return out;
}

export function extractSiren(text: string): string | null {
  const near = text.match(/(?:SIREN|RCS|SIRET)[^\d]{0,20}(\d{3}[\s.]?\d{3}[\s.]?\d{3})/i);
  if (near) return near[1].replace(/[\s.]/g, "").slice(0, 9);
  const m = text.match(/\b\d{3}[\s.]\d{3}[\s.]\d{3}\b/);
  return m ? m[0].replace(/[\s.]/g, "") : null;
}

export function emailPatterns(fullName: string, domain: string): string[] {
  if (!fullName || !domain) return [];
  const strip = (s: string) =>
    s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return [];
  const first = strip(parts[0]);
  const last = strip(parts[parts.length - 1]);
  if (!first || !last) return [];
  const f = first[0];
  const pats = [
    `${first}.${last}`,
    `${f}${last}`,
    `${first}`,
    `${first}${last}`,
    `${last}`,
    `${first}-${last}`,
    `${f}.${last}`,
    `contact`,
  ];
  return [...new Set(pats)].map((p) => `${p}@${domain}`);
}

// "JULIEN JEAN DURET" → "Julien Duret"
export function cleanPersonName(nom?: string | null): string | null {
  if (!nom) return null;
  const tc = (w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  const tokens = nom.replace(/\(.*?\)/g, "").trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  if (tokens.length < 2) return tc(tokens[0]);
  return `${tc(tokens[0])} ${tc(tokens[tokens.length - 1])}`;
}

const NON_OFFICIAL =
  /pagesjaunes|facebook|instagram|linkedin|societe\.com|pappers|infobel|kompass|verif\.com|manageo|score3|zoominfo|yelp|tripadvisor|leboncoin|google\.|mappy|118\d|cylex|justacote|petitfute|solocal|wikipedia|indeed|glassdoor|ebay|amazon|booking|thefork|theresto|deliveroo|ubereats/i;

export function pickOfficialSite(urls: string[]): string | null {
  for (const u of urls) {
    try {
      const h = new URL(u).hostname.replace(/^www\./, "");
      if (NON_OFFICIAL.test(h)) continue;
      return "https://" + h;
    } catch {}
  }
  return null;
}

export function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
