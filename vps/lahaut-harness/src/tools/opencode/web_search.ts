import { tool } from "../shim";
import { BridgeError, webSearchBridge } from "./_bridge";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Recherche Google (ou Bing) exécutée par le worker via l'IP MOBILE 4G → résultats réels " +
    "(impossible depuis un datacenter). Renvoie titre, URL et extrait pour chaque résultat organique. " +
    "Utiliser les opérateurs Google (site:, \"...\", intitle:) pour cibler. Ex: 'site:linkedin.com/in Jean Durand Nancy'. " +
    "Passe `queries` (jusqu'à 3 formulations différentes) plutôt qu'un seul `query` pour fusionner/dédoublonner " +
    "automatiquement — nettement plus fiable en recherche exploratoire qu'un seul essai.",
  args: {
    query: tool.schema.string().nullable().optional().describe("Requête Google unique, opérateurs autorisés"),
    queries: tool.schema
      .array(tool.schema.string())
      .nullable()
      .optional()
      .describe("Jusqu'à 3 variantes de requête à essayer et fusionner — préférer à `query` seul"),
    max_results: tool.schema.number().default(8).describe("Nombre de résultats totaux après fusion (1-20)"),
    engine: tool.schema.enum(["google", "bing"]).default("google").describe("Moteur"),
  },
  // Plafond au-dessus du timeout client de webSearchBridge (120s, le worker gère
  // sa propre file/429 en amont) : filet de sécurité pur si l'appel ne rend
  // jamais la main pour une raison imprévue.
  execute: guardedExecute("web_search", 150_000, async (args: any) => {
    const startedAt = Date.now();
    const qList = (args.queries && args.queries.length ? args.queries : args.query ? [args.query] : []).slice(0, 3);
    if (!qList.length) return S({ error: "`query` ou `queries` requis" });
    try {
      const r: any = await webSearchBridge(
        qList.length > 1 ? qList : qList[0],
        Math.min(Math.max(args.max_results ?? 8, 1), 20),
        args.engine ?? "google",
      );
      if (r.both_blocked) {
        return S({
          warning: "CAPTCHA sur Google ET Bing pour toutes les variantes essayées.",
          retry_after_seconds: r.retry_after_seconds ?? 90,
          rotation_started: Boolean(r.rotation_started),
          mobile_status: "online",
          duration_ms: Date.now() - startedAt,
          results: r.results ?? [],
        });
      }
      if (r.captcha) {
        return S({
          warning: "CAPTCHA rencontré (rare) — réessayer.",
          duration_ms: Date.now() - startedAt,
          results: r.results ?? [],
        });
      }
      return S({
        engine: r.engine,
        count: r.count,
        queries_tried: r.queries_tried,
        duration_ms: Date.now() - startedAt,
        results: r.results,
      });
    } catch (e) {
      if (e instanceof BridgeError) {
        return S({
          error: e.message,
          code: e.code,
          retryable: e.retryable,
          retry_after_seconds: e.retryAfterSeconds,
          mobile_status: e.mobileStatus,
          duration_ms: Date.now() - startedAt,
          note:
            e.code === "WORKER_BUSY" || e.code === "WORKER_TIMEOUT"
              ? "Le téléphone n'est pas déclaré hors ligne : le worker est occupé ou la recherche a dépassé son budget."
              : undefined,
        });
      }
      return S({
        error: e instanceof Error ? e.message : String(e),
        code: "UNEXPECTED_ERROR",
        duration_ms: Date.now() - startedAt,
      });
    }
  }),
});
