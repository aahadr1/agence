/**
 * _supabase.ts — client REST minimal vers Supabase (PostgREST), sans le SDK
 * @supabase/supabase-js. Zéro dépendance npm → fonctionne à l'identique dans
 * /opt/lahaut-agent (Web UI) ET /opt/lahaut-workspace (Telegram) sans avoir à
 * synchroniser node_modules entre les deux arbres (cause du bug save_lead
 * absent côté Web UI — voir mémoire).
 */

function creds() {
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY manquants dans l'environnement");
  return { url: url.replace(/\/+$/, ""), key };
}

export function requireUserId(): string {
  const id = process.env.AGENT_USER_ID?.trim();
  if (!id) throw new Error("AGENT_USER_ID manquant dans l'environnement");
  return id;
}

async function rest(path: string, init: RequestInit & { prefer?: string } = {}) {
  const { url, key } = creds();
  const { prefer, ...rest } = init;
  const res = await fetch(`${url}/rest/v1/${path}`, {
    ...rest,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
      ...(rest.headers as Record<string, string> | undefined),
    },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* réponse non-JSON */ }
  if (!res.ok) {
    const msg = json?.message || json?.error || text || `HTTP ${res.status}`;
    throw new Error(String(msg).slice(0, 300));
  }
  return json;
}

export const sbSelect = (path: string) => rest(path, { method: "GET" });
export const sbInsert = (table: string, body: unknown) =>
  rest(table, { method: "POST", body: JSON.stringify(body), prefer: "return=representation" });
export const sbUpdate = (table: string, filter: string, body: unknown) =>
  rest(`${table}?${filter}`, { method: "PATCH", body: JSON.stringify(body), prefer: "return=representation" });

// Encode une valeur pour un filtre PostgREST (?col=eq.VALEUR / ilike.*VALEUR*)
export const enc = (s: string) => encodeURIComponent(s);
