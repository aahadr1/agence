import { tool } from "../shim";
import { guardedExecute } from "./_shared";

const S = (o: unknown) => JSON.stringify(o, null, 2);

export default tool({
  description:
    "Score Google Lighthouse via l'API PageSpeed Insights (gratuit 25k req/jour). Retourne perf/accessibilité/SEO 0-100 sur mobile.",
  args: {
    url: tool.schema.string().url(),
    strategy: tool.schema.enum(["mobile", "desktop"]).default("mobile"),
  },
  execute: guardedExecute("pagespeed_score", 120_000, async (args: any) => {
    try {
      const apiKey = process.env.PAGESPEED_API_KEY?.trim();
      const params = new URLSearchParams({ url: args.url, strategy: args.strategy });
      if (apiKey) params.set("key", apiKey);
      params.append("category", "performance");
      params.append("category", "accessibility");
      params.append("category", "seo");

      const res = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${params.toString()}`, {
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) return S({ error: `HTTP ${res.status}`, detail: (await res.text()).slice(0, 300) });
      const data: any = await res.json();
      const cats = data?.lighthouseResult?.categories;
      return S({
        performance: Math.round((cats?.performance?.score ?? 0) * 100),
        accessibility: Math.round((cats?.accessibility?.score ?? 0) * 100),
        best_practices: Math.round((cats?.["best-practices"]?.score ?? 0) * 100),
        seo: Math.round((cats?.seo?.score ?? 0) * 100),
      });
    } catch (e) {
      return S({ error: e instanceof Error ? e.message : String(e) });
    }
  }),
});
