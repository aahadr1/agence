/**
 * _bridge.ts — routage réseau des outils de l'agent.
 *
 * RÈGLE D'ARCHITECTURE (2026-07-19, décision explicite d'Aaron) :
 *   • TOUT egress internet (search, maps, socials, fetch HTTP, rendu de page)
 *     sort EXCLUSIVEMENT par l'IP MOBILE 4G du téléphone, via le worker VPS
 *     dédié (_browser.ts → BROWSER_WORKER_URL). C'est le socle de tous les
 *     outils qui touchent internet.
 *   • Le Mac n'est JAMAIS une sortie internet — ni principale, ni de secours.
 *     Il sert uniquement au LOCAL : sessions navigateur authentifiées
 *     (mac_automate : LinkedIn/Malt/Doctolib, cookies sur la machine) et
 *     commandes locales (/exec, /info). `bridgeCall`/`macInfo` ci-dessous.
 *
 * Si le worker mobile est injoignable (téléphone éteint / tunnel down), les
 * outils internet échouent CLAIREMENT (BridgeError) — on ne bascule pas en
 * douce sur l'IP du Mac (ça trahirait tout l'intérêt anti-blocage). Le watchdog
 * Telegram alerte Nancy dans ce cas.
 */

import { WorkerRequestError, workerPost } from "./_browser";
import { classifyEmails } from "./_enrich";

const BRIDGE_URL = (process.env.MAC_BRIDGE_URL || "http://127.0.0.1:19998").replace(/\/+$/, "");
const BRIDGE_TOKEN = process.env.MAC_BRIDGE_TOKEN || "";

export class BridgeError extends Error {
  constructor(
    message: string,
    public readonly code = "BRIDGE_ERROR",
    public readonly retryable = false,
    public readonly mobileStatus: "online" | "offline" | "unknown" = "unknown",
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

export function bridgeErrorPayload(error: unknown): {
  error: string;
  code: string;
  retryable?: boolean;
  retry_after_seconds?: number;
  mobile_status?: "online" | "offline" | "unknown";
} {
  if (error instanceof BridgeError) {
    return {
      error: error.message,
      code: error.code,
      retryable: error.retryable,
      retry_after_seconds: error.retryAfterSeconds,
      mobile_status: error.mobileStatus,
    };
  }
  return {
    error: error instanceof Error ? error.message : String(error),
    code: "UNEXPECTED_ERROR",
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────────────────────────────────────────────────────────────
//  EGRESS INTERNET — MOBILE 4G UNIQUEMENT (worker VPS), aucun fallback Mac
// ─────────────────────────────────────────────────────────────────────────────

async function mobile<T = any>(path: string, body: Record<string, unknown>, timeoutMs: number): Promise<T> {
  let json: any;
  try {
    const res = await workerPost<T>(path, body, timeoutMs);
    json = res.json;
  } catch (e) {
    if (e instanceof WorkerRequestError && e.code === "WORKER_TIMEOUT") {
      throw new BridgeError(e.message, e.code, true, "unknown", 30);
    }
    if (e instanceof WorkerRequestError) {
      throw new BridgeError(e.message, e.code, true, "unknown", 30);
    }
    throw new BridgeError(
      "Erreur inattendue lors de l'appel au worker mobile. Détail: " +
        (e instanceof Error ? e.message : String(e)),
      "WORKER_ERROR",
      true,
    );
  }
  if (json && json.ok === false) {
    const code = String(json.code || (json.network_error ? "MOBILE_NETWORK_ERROR" : "WORKER_ERROR"));
    const busy = code === "WORKER_BUSY";
    throw new BridgeError(
      String(json.error || "échec côté worker mobile"),
      code,
      Boolean(json.retryable || busy || json.network_error),
      json.mobile_online === true ? "online" : json.mobile_online === false ? "offline" : "unknown",
      Number.isFinite(json.retry_after_seconds) ? Number(json.retry_after_seconds) : undefined,
    );
  }
  return { ...json, via: "mobile" } as T;
}

/**
 * Recherche web (Google/Bing, sans CAPTCHA, rotation IP auto). `query` peut être
 * un tableau de variantes (jusqu'à 3), fusionnées/dédoublonnées côté worker.
 */
// Le worker borne désormais sa file et répond 429 en cas de saturation. Un
// timeout de 120s reste un dernier filet côté client ; il ne doit jamais servir
// de mécanisme normal de régulation de charge.
export const webSearchBridge = (query: string | string[], max = 8, engine: "google" | "bing" = "google") =>
  mobile(
    "/search",
    Array.isArray(query) ? { queries: query, max, engine } : { query, max, engine },
    120_000,
  );

/** Scrape Google Maps (leads locaux : tel, site, adresse, note). `query` peut être
 * un tableau de variantes (jusqu'à 3), fusionnées/dédoublonnées côté worker. */
export const mapsScrapeBridge = (query: string | string[], max = 20, details = true) =>
  mobile(
    "/maps",
    Array.isArray(query) ? { queries: query, max, details, maxMs: 100_000 } : { query, max, details, maxMs: 100_000 },
    115_000,
  );

/** Recherche réseaux sociaux (LinkedIn/Instagram/Facebook) via l'IP mobile.
 * Le worker enchaîne jusqu'à 3 recherches séquentielles en interne (une par
 * réseau) — chacune pouvant elle-même atteindre ~150s dans les cas difficiles
 * (voir webSearchBridge) : budget large pour ne pas couper une requête saine. */
export const socialsBridge = (o: { name?: string; city?: string; person?: string; only?: string[] }) =>
  mobile("/socials", o, 240_000);

/** Fetch HTTP simple par l'IP mobile (curl via SOCKS côté worker, sans navigateur).
 * Même contrat que l'ancien resiFetch : { ok, status, headers, body, url }. */
export const resiFetch = (
  url: string,
  opts: { method?: string; headers?: Record<string, string>; data?: unknown; maxBytes?: number } = {},
) =>
  mobile<{ ok: boolean; status: number; headers: any; body: string; url: string }>(
    "/http-fetch",
    { url, ...opts },
    40_000,
  );

/** Rendu d'une page via vrai Chrome furtif sur l'IP mobile (JS exécuté),
 * avec rotation d'IP auto sur captcha. */
export const renderPage = (
  url: string,
  opts: { wait?: string; settle?: number; html?: boolean; screenshot?: boolean } = {},
) => mobile("/fetch", { url, waitFor: opts.wait, autoRotateOnCaptcha: true }, 120_000);

/** OSINT profond (dorks + reverse-lookup) sur un dirigeant nommé : mobile ET
 * email perso. Lent (60-260s) — cascade manuelle web_search/web_fetch, voir Methode de prospection dans AGENTS.md.
 * Timeout légèrement au-dessus du budget interne du worker (360s) pour que ce
 * soit lui qui rende la main en premier.
 *
 * La concurrence dédiée est bornée côté worker GLOBAL (un actif, deux en
 * file), donc elle couvre toutes les sessions/processus sans créer de chaîne
 * zombie en mémoire dans OpenCode. */
export function deepOsintBridge(o: {
  name: string;
  company?: string;
  city?: string;
  landline?: string;
}): Promise<{
  error?: string;
  mobile?: string | null;
  mobile_confidence?: string | null;
  best_email?: string | null;
  email_confidence?: string | null;
  email_candidates?: ReturnType<typeof classifyEmails>;
  [k: string]: unknown;
}> {
  return doDeepOsint(o);
}
async function doDeepOsint(o: { name: string; company?: string; city?: string; landline?: string }) {
  const json: any = await mobile("/deep-osint", o, 380_000);
  if (json && !json.error) {
    const candidates = classifyEmails([...(json.all_emails || []), ...(json.emails || [])], o.name);
    const best = candidates[0];
    json.best_email = best && best.score > 0 ? best.email : null;
    json.email_confidence = best ? (best.personal_host && best.nominative ? "high" : best.score > 0 ? "probable" : "weak") : null;
    json.email_candidates = candidates.slice(0, 5);
  }
  return json;
}

// ─────────────────────────────────────────────────────────────────────────────
//  MAC LOCAL UNIQUEMENT — sessions authentifiées + commandes locales
//  (JAMAIS pour l'egress internet ci-dessus)
// ─────────────────────────────────────────────────────────────────────────────

function isTransient(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /injoignable|timeout|timed out|econnrefused|econnreset|fetch failed|network|enotfound|eai_again/i.test(msg);
}

async function bridgeCallOnce<T = any>(path: string, body: Record<string, unknown>, timeoutMs: number): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BRIDGE_URL + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-token": BRIDGE_TOKEN },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new BridgeError("Mac injoignable (bridge/tunnel hors-ligne ?). Détail: " + (e instanceof Error ? e.message : String(e)));
  }
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BridgeError(`Réponse bridge illisible (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (json && json.ok === false && json.error) throw new BridgeError(String(json.error));
  return json as T;
}

const RETRY_DELAYS_MS = [4_000, 10_000];

/** Appel au bridge Mac (LOCAL uniquement : /exec, /info, sessions authentifiées).
 * Ne PAS utiliser pour du scraping/egress internet — voir la règle en tête. */
export async function bridgeCall<T = any>(path: string, body: Record<string, unknown>, timeoutMs = 100_000): Promise<T> {
  if (!BRIDGE_TOKEN) throw new BridgeError("MAC_BRIDGE_TOKEN absent : le bridge Mac n'est pas configuré côté serveur.");
  let lastErr: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await bridgeCallOnce<T>(path, body, timeoutMs);
    } catch (e) {
      lastErr = e;
      if (!isTransient(e) || attempt === RETRY_DELAYS_MS.length) break;
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
  throw lastErr instanceof Error ? lastErr : new BridgeError(String(lastErr));
}

/** Statut du Mac (uptime, wifi…) — usage local/diagnostic. */
export const macInfo = () => bridgeCall("/info", {}, 20_000);
