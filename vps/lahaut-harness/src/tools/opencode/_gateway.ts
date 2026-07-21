/**
 * _gateway.ts — client du gateway agent de lahautagency.fr (/api/agent/*).
 *
 * Tous les tools "logiciel interne" (CRM, offres, calendrier, call center,
 * outbound, briefing) passent par ce gateway Next.js au lieu d'attaquer
 * Supabase en direct : on réutilise la logique métier de l'app (historique de
 * stages, activités système, pipeline par défaut…) et chaque écriture est
 * attribuée au bon partenaire.
 *
 * Identité : l'agent agit "pour le compte de" un partenaire.
 *  1. Si la session OpenCode vient du chat intégré au logiciel (page
 *     Lead Agent), la table agent_chats mappe opencode_session_id → user_id.
 *  2. Sinon (UI native lahautagent, Telegram), fallback env AGENT_USER_ID.
 *
 * Env requis : AGENT_GATEWAY_SECRET (+ AGENT_GATEWAY_URL si pas localhost:3000).
 * Zéro dépendance npm (même contrainte que _supabase.ts : deux runtimes).
 */

const IDENTITY_CACHE = new Map<string, string>(); // sessionID → user_id

function gatewayBase(): string {
  return (
    process.env.AGENT_GATEWAY_URL?.trim().replace(/\/+$/, "") ||
    "http://127.0.0.1:3000/api/agent"
  );
}

function gatewaySecret(): string {
  const s =
    process.env.AGENT_GATEWAY_SECRET?.trim() ||
    process.env.INTERNAL_API_SECRET?.trim();
  if (!s) throw new Error("AGENT_GATEWAY_SECRET manquant dans l'environnement");
  return s;
}

async function supabaseRest(path: string): Promise<any> {
  const url = process.env.SUPABASE_URL?.trim()?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  const res = await fetch(`${url}/rest/v1/${path}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/**
 * Résout le partenaire au nom duquel la session courante agit.
 * ctx est le contexte passé par OpenCode à execute() (contient sessionID).
 */
export async function resolveActingUser(ctx: unknown): Promise<string> {
  const sessionID =
    ctx && typeof ctx === "object" && "sessionID" in ctx
      ? String((ctx as { sessionID: unknown }).sessionID || "")
      : "";

  if (sessionID) {
    const cached = IDENTITY_CACHE.get(sessionID);
    if (cached) return cached;
    const rows = await supabaseRest(
      `agent_chats?select=user_id&opencode_session_id=eq.${encodeURIComponent(sessionID)}&limit=1`,
    ).catch(() => null);
    const mapped = rows?.[0]?.user_id;
    if (mapped) {
      IDENTITY_CACHE.set(sessionID, mapped);
      return mapped;
    }
  }

  const fallback = process.env.AGENT_USER_ID?.trim();
  if (!fallback) {
    throw new Error(
      "Impossible d'identifier le partenaire : ni mapping agent_chats pour cette session, ni AGENT_USER_ID en env",
    );
  }
  return fallback;
}

export type GatewayInit = {
  method?: "GET" | "POST" | "PATCH";
  body?: unknown;
  params?: Record<string, string | number | boolean | undefined | null>;
  /** contexte OpenCode du tool (pour l'identité) */
  ctx?: unknown;
  timeoutMs?: number;
};

/**
 * Appelle le gateway et renvoie l'objet JSON (ou { error }). Ne throw pas :
 * les tools sérialisent le résultat tel quel.
 */
export async function gateway(path: string, init: GatewayInit = {}): Promise<any> {
  let userId: string;
  try {
    userId = await resolveActingUser(init.ctx);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  const url = new URL(`${gatewayBase()}/${path.replace(/^\/+/, "")}`);
  for (const [k, v] of Object.entries(init.params || {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }

  try {
    const res = await fetch(url, {
      method: init.method || (init.body ? "POST" : "GET"),
      headers: {
        Authorization: `Bearer ${gatewaySecret()}`,
        "x-agent-user-id": userId,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(init.timeoutMs ?? 20_000),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* réponse non-JSON */
    }
    if (!res.ok) {
      return { error: json?.error || `Gateway HTTP ${res.status}: ${text.slice(0, 200)}` };
    }
    return json;
  } catch (e) {
    return { error: `Gateway injoignable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export const J = (o: unknown) => JSON.stringify(o, null, 2);
