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

const GOV_API_URL = "https://recherche-entreprises.api.gouv.fr/search";

// Retry sur erreurs TRANSITOIRES (timeout, réseau, 5xx, 429 rate-limit) — pas sur 4xx
// (requête invalide, inutile de réessayer). Le registre gouv a des ralentissements
// ponctuels observés en usage réel ; deux retries rapides absorbent la majorité des cas
// sans faire attendre longtemps sur une vraie panne.
async function fetchGovAPI(params: URLSearchParams): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  const delays = [2_000, 5_000];
  let lastErr = "erreur inconnue";
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const res = await fetch(`${GOV_API_URL}?${params}`, {
        signal: AbortSignal.timeout(15_000),
        headers: { "user-agent": "lahaut-agent/1.0" },
      });
      if (res.ok) return { ok: true, data: await res.json() };
      if (res.status < 500 && res.status !== 429) return { ok: false, error: `registre HTTP ${res.status}` };
      lastErr = `registre HTTP ${res.status}`;
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
    }
    if (attempt < delays.length) await new Promise((r) => setTimeout(r, delays[attempt]));
  }
  return { ok: false, error: lastErr };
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
    const r = await fetchGovAPI(p);
    if (!r.ok) return { ok: false, error: r.error };
    const d: any = r.data;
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

// ─── Classification des contacts par UTILITÉ (prospection B2B) ───────────────
// Pour joindre un décideur, un MOBILE (06/07) et un email NOMINATIF valent bien
// plus qu'un standard fixe ou un contact@ générique. On classe donc tout.

const PHONE_RE = /(?:(?:\+33|0033)\s?[1-9]|0[1-9])(?:[\s.\-]?\d{2}){4}/g;

export function normalizePhoneFR(raw: string): string | null {
  let p = raw.replace(/[\s.\-()]/g, "").replace(/^0033/, "+33");
  if (/^0[1-9]/.test(p)) p = "+33" + p.slice(1);
  if (/^\+33[1-9]\d{8}$/.test(p)) return p;
  return null;
}
export function isMobileFR(normalized: string): boolean {
  // +33 6 / +33 7 = mobile
  return /^\+33[67]/.test(normalized);
}
export function prettyPhoneFR(normalized: string): string {
  // +33612345678 → 06 12 34 56 78
  const nat = "0" + normalized.slice(3);
  return nat.replace(/(\d{2})(?=\d)/g, "$1 ").trim();
}

export interface PhoneHit { number: string; display: string; mobile: boolean; }

export function classifyPhones(text: string): { mobiles: PhoneHit[]; landlines: PhoneHit[]; all: PhoneHit[] } {
  const seen = new Set<string>();
  const mobiles: PhoneHit[] = [];
  const landlines: PhoneHit[] = [];
  for (const m of text.matchAll(PHONE_RE)) {
    const n = normalizePhoneFR(m[0]);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    const hit: PhoneHit = { number: n, display: prettyPhoneFR(n), mobile: isMobileFR(n) };
    (hit.mobile ? mobiles : landlines).push(hit);
  }
  return { mobiles, landlines, all: [...mobiles, ...landlines] };
}

const GENERIC_LOCAL =
  /^(contact|info|infos|hello|bonjour|accueil|secretariat|secretary|commande|commandes|commercial|vente|ventes|sav|support|admin|webmaster|rgpd|dpo|no-?reply|noreply|newsletter|contactez|reservation|reservations|boutique|magasin|direction|compta|comptabilite|facturation|service|serviceclient|pro|contact-)/i;
const PERSONAL_HOST =
  /@(gmail|outlook|hotmail|yahoo|free|orange|sfr|laposte|wanadoo|icloud|me\.com|live|msn|gmx|proton(mail)?|bbox|numericable|neuf)\./i;

export interface EmailHit {
  email: string;
  personal_host: boolean;   // gmail/outlook… (souvent le perso du dirigeant)
  nominative: boolean;      // contient une partie du nom
  generic: boolean;         // contact@, info@…
  score: number;            // >0 = intéressant pour joindre le décideur
}

export function classifyEmails(emails: string[], personName?: string | null): EmailHit[] {
  const toks = (personName || "")
    .toLowerCase().normalize("NFD").replace(/[^a-z ]/g, "")
    .split(/\s+/).filter((x) => x.length > 2);
  const out = emails.map((e) => {
    const email = e.toLowerCase();
    const local = email.split("@")[0];
    const personal_host = PERSONAL_HOST.test(email);
    const nominative = toks.some((t) => local.includes(t)) ||
      /^[a-z]+[._-][a-z]+$/.test(local); // prenom.nom
    const generic = GENERIC_LOCAL.test(local) && !nominative;
    let score = 0;
    if (nominative) score += 3;
    if (personal_host) score += 2;
    if (generic) score -= 3;
    return { email, personal_host, nominative, generic, score };
  });
  // dédoublonne + trie du plus intéressant au moins
  const seen = new Set<string>();
  return out.filter((x) => (seen.has(x.email) ? false : seen.add(x.email)))
    .sort((a, b) => b.score - a.score);
}

// Requêtes (dorks) via le worker mobile pour fouiller le web d'un dirigeant.
// Ordre = efficacité PROUVÉE empiriquement (batch de test sur 5 niches) :
//   1. malt/leboncoin/doctolib : plateformes où l'indépendant expose lui-même son contact direct.
//   2. "nom" + gmail/email : remonte des pages perso/annuaires avec mobile ET email ensemble
//      (bien plus productif que "nom" + 06/07 tout seul).
//   3. mobile seul, linkedin, presse, réseaux, annuaire : compléments/escalade.
export function osintDorks(person: string, opts: { company?: string; city?: string; domain?: string } = {}): { intent: string; q: string }[] {
  const p = `"${person}"`;
  const co = opts.company ? `"${opts.company}"` : "";
  const city = opts.city || "";
  const d: { intent: string; q: string }[] = [
    { intent: "malt", q: `${p} (malt.fr OR leboncoin OR doctolib OR "site officiel")` },
    { intent: "email", q: `${p} gmail OR email` },
    { intent: "email", q: `${p} ${city} email OR mail OR contact @` },
    { intent: "email_perso", q: `${p} gmail.com OR outlook.fr OR orange.fr` },
    { intent: "mobile", q: `${p} ${city} 06 OR 07` },
    { intent: "mobile", q: `${p} ${co} portable OR mobile OR tél` },
    { intent: "linkedin", q: `site:linkedin.com/in ${person} ${city}` },
    { intent: "presse", q: `${p} ${co} interview OR portrait OR "gérant" OR "fondateur"` },
    { intent: "reseaux", q: `${p} ${city} facebook OR instagram` },
    { intent: "annuaire", q: `${p} ${city} -linkedin` },
  ];
  if (opts.domain) d.push({ intent: "email_domaine", q: `${p} @${opts.domain}` });
  return d;
}

// ─── Mandats d'une personne (registre officiel) ──────────────────────────────
// Chaque société où le dirigeant figure = une autre surface de contact potentielle
// (autre fiche Maps, donc potentiellement un autre mobile/tel affiché).
export interface Mandate {
  siren: string;
  company: string;
  role: string | null;
  birth_year: number | null;
  city: string | null;
  postal: string | null;
}

export async function personMandates(
  nom: string,
  prenom: string,
  opts: { birthYear?: number | null; per_page?: number } = {},
): Promise<{ total: number; birth_years_seen: number[]; mandates: Mandate[] }> {
  const p = new URLSearchParams({
    nom_personne: nom,
    prenoms_personne: prenom,
    per_page: String(opts.per_page ?? 15),
    page: "1",
  });
  const r = await fetchGovAPI(p);
  if (!r.ok) return { total: 0, birth_years_seen: [], mandates: [] };
  const d: any = r.data;
  const nz = (s: string) => (s || "").toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
  const wantNom = nz(nom);
  const wantPrenom = nz(prenom);
  const all: (Mandate & { _matched: boolean })[] = (d.results || []).map((r: any) => {
    const dir = (r.dirigeants || []).find(
      (x: any) => nz(x.nom || "").includes(wantNom) && nz(x.prenoms || "").includes(wantPrenom),
    );
    return {
      siren: r.siren,
      company: r.nom_complet || r.nom_raison_sociale,
      role: dir?.qualite ?? null,
      birth_year: dir?.annee_de_naissance ?? null,
      city: r.siege?.libelle_commune ?? null,
      postal: r.siege?.code_postal ?? null,
      _matched: !!dir,
    };
  });
  const years = [...new Set(all.map((m) => m.birth_year).filter(Boolean))] as number[];
  let mandates = all.filter((m) => m._matched);
  if (opts.birthYear) mandates = mandates.filter((m) => !m.birth_year || m.birth_year === opts.birthYear);
  return { total: d.total_results ?? 0, birth_years_seen: years, mandates };
}
