/**
 * Helpers partagés par tous les tools custom.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

let _supabase: SupabaseClient | null = null;
export function supabase(): SupabaseClient {
  if (_supabase) return _supabase;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing");
  }
  _supabase = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _supabase;
}

let _browser: Browser | null = null;

export async function getBrowser(): Promise<Browser> {
  if (_browser && _browser.isConnected()) return _browser;
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() ||
    process.env.CHROME_PATH?.trim() ||
    undefined;
  _browser = await chromium.launch({
    headless: true,
    executablePath,
    args: [
      "--disable-blink-features=AutomationControlled",
      "--disable-dev-shm-usage",
      "--no-sandbox",
    ],
  });
  return _browser;
}

export async function newPage(): Promise<{ page: Page; ctx: BrowserContext }> {
  const browser = await getBrowser();
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    locale: "fr-FR",
  });
  const page = await ctx.newPage();
  return { page, ctx };
}

export async function closePage(ctx: BrowserContext) {
  try {
    await ctx.close();
  } catch {
    /* dead */
  }
}

/**
 * Force la fermeture du navigateur partagé — à appeler quand on soupçonne un
 * Chromium zombie/bloqué (ex: après un withHardTimeout déclenché pendant une
 * opération qui l'utilisait), pour que le PROCHAIN appel reparte sur une
 * instance saine plutôt que de rehanger indéfiniment sur la même instance morte.
 */
export async function resetBrowser(): Promise<void> {
  const b = _browser;
  _browser = null;
  if (b) {
    try {
      await b.close();
    } catch {
      /* déjà mort, tant mieux */
    }
  }
}

// ── Garde-fous anti-boucle (partagés par tous les tools) ─────────────────────
// Deux problèmes distincts observés en prod, deux mécanismes :
//  1. Un execute() qui ne rend jamais la main (bridge Mac/navigateur/API tierce
//     qui hang) bloque toute la conversation indéfiniment → withHardTimeout pose
//     un plafond dur, quelle que soit la cause interne du blocage.
//  2. Un appel qui échoue est rejoué À L'IDENTIQUE par l'agent (ou par l'utilisateur
//     qui tape "continue") plusieurs fois de suite, ré-échouant/re-hangant à
//     chaque fois → recentIdenticalFailure coupe court immédiatement au lieu de
//     rejouer un échec prévisible.

export class ToolTimeoutError extends Error {}

export async function withHardTimeout<T>(work: () => Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new ToolTimeoutError(
          `${label} a dépassé son délai maximum (${Math.round(ms / 1000)}s) — abandon pour ne pas bloquer ` +
            `la conversation. Réessaie avec une portée plus petite (moins de pages/résultats), ou change d'approche.`,
        ),
      );
    }, ms);
  });
  try {
    return await Promise.race([work(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Le coupe-circuit est proportionnel au plafond du tool plutôt qu'une constante
// unique : un tool rapide (30s) peut être retenté vite (20s), un tool lent
// (500s, plusieurs appels réseau chaînés) ne doit pas être réessayé à l'identique
// après seulement 20-30s — il n'a probablement même pas fini d'échouer une fois.
function cooldownFor(ms: number): number {
  return Math.min(150_000, Math.max(20_000, Math.round(ms / 3)));
}

const recentFailures = new Map<string, number>(); // clé "tool:args" -> {timestamp, cooldown}
const recentFailureCooldowns = new Map<string, number>();

function failureKey(toolName: string, args: unknown): string {
  return `${toolName}:${JSON.stringify(args)}`;
}

/** Renvoie un message d'erreur si CET appel exact a déjà échoué récemment, sinon null. */
export function recentIdenticalFailure(toolName: string, args: unknown): string | null {
  const key = failureKey(toolName, args);
  const t = recentFailures.get(key);
  const cooldown = recentFailureCooldowns.get(key) ?? 90_000;
  if (t && Date.now() - t < cooldown) {
    const secs = Math.round((cooldown - (Date.now() - t)) / 1000);
    return (
      `Cet appel exact (${toolName}, mêmes paramètres) a déjà échoué il y a moins de ${Math.round(cooldown / 1000)}s ` +
      `— ne pas rejouer à l'identique (encore ~${secs}s avant réautorisation). Change au moins un paramètre, ou passe à une autre piste.`
    );
  }
  return null;
}

export function recordFailure(toolName: string, args: unknown, ms: number): void {
  const key = failureKey(toolName, args);
  recentFailures.set(key, Date.now());
  recentFailureCooldowns.set(key, cooldownFor(ms));
  if (recentFailures.size > 500) {
    const cutoff = Date.now() - 150_000;
    for (const [k, t] of recentFailures) {
      if (t < cutoff) { recentFailures.delete(k); recentFailureCooldowns.delete(k); }
    }
  }
}

/**
 * Enrobe l'execute() d'un tool avec le plafond dur + le coupe-circuit de rejeu
 * identique. Usage : `execute: guardedExecute("nom_du_tool", 60_000, async (args, ctx) => { ... })`
 * — le corps de la fonction ne change pas, il continue de renvoyer une string (JSON).
 * `ms` doit être calibré à ~2x la durée maximale RÉALISTE d'un appel qui aboutit
 * (chaîne de fallback comprise) — jamais un chiffre arbitraire — pour ne jamais
 * couper une requête qui aurait fini par réussir.
 */
export function guardedExecute<A, C>(
  toolName: string,
  ms: number,
  fn: (args: A, ctx: C) => Promise<string>,
): (args: A, ctx: C) => Promise<string> {
  return async (args: A, ctx: C) => {
    const blocked = recentIdenticalFailure(toolName, args);
    if (blocked) return JSON.stringify({ error: blocked });
    try {
      return await withHardTimeout(() => fn(args, ctx), ms, toolName);
    } catch (e) {
      recordFailure(toolName, args, ms);
      const timedOut = e instanceof ToolTimeoutError;
      if (timedOut) await resetBrowser().catch(() => {});
      return JSON.stringify({ error: e instanceof Error ? e.message : String(e), timed_out: timedOut });
    }
  };
}

export function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function normalizeName(name: string): string {
  return stripAccents(name)
    .toLowerCase()
    .replace(/\b(sarl|sas|sa|eurl|sci|sasu|snc|ei|selarl|sarlu)\b/gi, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function cityFromLocation(location: string): string {
  return stripAccents(location.replace(/\b\d{5}\b/g, "").replace(/^[^,]*,/, "").trim())
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function postalFromLocation(location: string): string | null {
  const m = location.match(/\b(\d{5})\b/);
  return m ? m[1] : null;
}

export async function fetchJson<T>(
  url: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<{ ok: true; data: T } | { ok: false; error: string; status?: number }> {
  const timeoutMs = init?.timeoutMs ?? 12_000;
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        error: `HTTP ${res.status}: ${text.slice(0, 200)}`,
        status: res.status,
      };
    }
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export const PAPPERS_TRANCHE: Record<string, string> = {
  NN: "Non renseigné",
  "00": "0",
  "01": "1-2",
  "02": "3-5",
  "03": "6-9",
  "11": "10-19",
  "12": "20-49",
  "21": "50-99",
  "22": "100-199",
  "31": "200-249",
  "32": "250-499",
  "41": "500-999",
  "42": "1 000-1 999",
  "51": "2 000-4 999",
  "52": "5 000-9 999",
  "53": "10 000+",
};
