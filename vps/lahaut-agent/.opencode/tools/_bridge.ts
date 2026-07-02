/**
 * _bridge.ts — pont vers le Mac d'Aaron (bridge résidentiel).
 * Toutes les opérations réseau "sensibles" (scraping, recherche, fetch de sites)
 * sortent par l'IP RÉSIDENTIELLE du Mac via ce bridge → indétectable / non bloqué.
 *
 * Le VPS atteint le Mac via un tunnel SSH reverse : MAC_BRIDGE_URL=http://127.0.0.1:19998
 * Auth : header x-bridge-token = MAC_BRIDGE_TOKEN.
 */

const BRIDGE_URL = (process.env.MAC_BRIDGE_URL || "http://127.0.0.1:19998").replace(/\/+$/, "");
const BRIDGE_TOKEN = process.env.MAC_BRIDGE_TOKEN || "";

export class BridgeError extends Error {}

export async function bridgeCall<T = any>(
  path: string,
  body: Record<string, unknown>,
  timeoutMs = 100_000,
): Promise<T> {
  if (!BRIDGE_TOKEN) {
    throw new BridgeError(
      "MAC_BRIDGE_TOKEN absent : le bridge Mac n'est pas configuré côté serveur.",
    );
  }
  let res: Response;
  try {
    res = await fetch(BRIDGE_URL + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-token": BRIDGE_TOKEN },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new BridgeError(
      "Mac injoignable (bridge/tunnel hors-ligne ?). Détail: " +
        (e instanceof Error ? e.message : String(e)),
    );
  }
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BridgeError(`Réponse bridge illisible (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (json && json.ok === false && json.error) {
    throw new BridgeError(String(json.error));
  }
  return json as T;
}

/** Statut du Mac (IP publique résidentielle, wifi, uptime). */
export const macInfo = () => bridgeCall("/info", {}, 20_000);

/** Recherche web depuis l'IP résidentielle (Google/Bing, sans CAPTCHA). */
export const webSearchBridge = (query: string, max = 8, engine: "google" | "bing" = "google") =>
  bridgeCall("/scrape", { type: "search", query, max, engine }, 60_000);

/** Scrape Google Maps (leads locaux : tel, site, adresse, note). */
export const mapsScrapeBridge = (query: string, max = 20, details = true) =>
  bridgeCall("/scrape", { type: "maps", query, max, details, maxMs: 85_000 }, 100_000);

/** Recherche réseaux sociaux (LinkedIn/Instagram/Facebook) via search résidentiel. */
export const socialsBridge = (o: {
  name?: string;
  city?: string;
  person?: string;
  only?: string[];
}) => bridgeCall("/scrape", { type: "socials", ...o }, 70_000);

/** GET/POST HTTP simple depuis l'IP résidentielle (rapide, sans navigateur). */
export const resiFetch = (
  url: string,
  opts: { method?: string; headers?: Record<string, string>; data?: unknown; maxBytes?: number } = {},
) => bridgeCall<{ ok: boolean; status: number; headers: any; body: string; url: string }>(
  "/fetch",
  { url, ...opts },
  35_000,
);

/** Rendu d'une page via vrai Chrome (JS exécuté) → texte + liens. */
export const renderPage = (
  url: string,
  opts: { wait?: string; settle?: number; html?: boolean; screenshot?: boolean } = {},
) => bridgeCall("/scrape", { type: "render", url, ...opts }, 60_000);
