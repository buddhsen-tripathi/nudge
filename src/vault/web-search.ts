/**
 * Real-world web and news search (You.com Search API) for grounding: the season analyst's web_search tool, and the
 * headlines live agents read beside their own market estimate. Works on Node and Workers (plain fetch).
 * Results are cached per process for an hour; nothing from the simulation is sent, only the query text.
 */
import type { WebHeadline } from "../shared/world-api.ts";

/** date: when the page was published or last seen; text: the passages that answer the query, trimmed. */
export type WebResult = WebHeadline;

export type Freshness = "day" | "week" | "month" | "year";

const ENDPOINT = "https://ydc-index.io/v1/search";
const TTL_MS = 60 * 60_000;

/** Drop menu/boilerplate fragments a page extractor sometimes returns as highlights. */
function clean(s: string): string {
  return s
    .replace(/[#*_`>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
const useful = (s: string) => s.length >= 40 && /[a-z]{3,}.*\s.*[a-z]{3,}/i.test(s) && (s.match(/[^\x00-\x7F]/g)?.length ?? 0) < s.length * 0.2;

export class WebSearch {
  private readonly key: string;
  private cache = new Map<string, { at: number; v: Promise<WebResult[]> }>();

  constructor(apiKey: string) {
    this.key = apiKey;
  }

  search(query: string, opts: { count?: number; freshness?: Freshness } = {}): Promise<WebResult[]> {
    const q = query.trim().slice(0, 300);
    const k = `${q}|${opts.count ?? 5}|${opts.freshness ?? ""}`;
    const hit = this.cache.get(k);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.v;
    const v = this.fetch(q, opts).catch((e) => {
      this.cache.delete(k);
      throw e;
    });
    this.cache.set(k, { at: Date.now(), v });
    return v;
  }

  private async fetch(query: string, opts: { count?: number; freshness?: Freshness }): Promise<WebResult[]> {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "X-API-Key": this.key, "content-type": "application/json" },
      body: JSON.stringify({ query, count: Math.max(1, Math.min(10, opts.count ?? 5)), ...(opts.freshness ? { freshness: opts.freshness } : {}), extraction: { extraction_mode: "highlights" } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`web search → ${res.status}: ${(await res.text().catch(() => "")).slice(0, 160)}`);
    const j = (await res.json()) as { results?: Record<string, Array<Record<string, unknown>>> };
    const rows = [...(j.results?.news ?? []), ...(j.results?.web ?? [])];
    const seen = new Set<string>();
    const out: WebResult[] = [];
    for (const r of rows) {
      const url = typeof r.url === "string" ? r.url : "";
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const contents = r.contents as { highlights?: unknown } | undefined;
      const parts = [...(Array.isArray(contents?.highlights) ? contents.highlights : []), ...(Array.isArray(r.snippets) ? r.snippets : []), r.description]
        .filter((x): x is string => typeof x === "string")
        .map(clean)
        .filter(useful);
      let source = "";
      try {
        source = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        continue;
      }
      out.push({ title: clean(String(r.title ?? "")).slice(0, 160), url, source, date: typeof r.page_age === "string" ? r.page_age.slice(0, 10) : null, text: [...new Set(parts)].join(" … ").slice(0, 600) });
    }
    return out;
  }
}

export function webSearchFrom(env: { YOU_API_KEY?: string }): WebSearch | null {
  return env.YOU_API_KEY ? new WebSearch(env.YOU_API_KEY) : null;
}
