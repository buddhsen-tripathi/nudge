/**
 * Real-world headlines for each public input index: what live agents read beside their own estimate, and what the
 * Market tab shows. The simulation's prices stay synthetic; headlines are context the agents weigh, with sources.
 */
import type { IndexHeadlines, WorldDef } from "../../shared/world-api.ts";
import type { WebSearch } from "../web-search.ts";

/** Plain-language market queries for each index the preset world uses. */
const QUERY: Record<string, string> = {
  idx_dram_8gb: "DRAM contract price outlook LPDDR5",
  idx_nand_128gb: "NAND flash contract price outlook",
  idx_wafer_n3: "TSMC 3nm wafer price",
  idx_oled_panel_11: "OLED display panel supply prices Samsung Display LG Display IT panels",
  idx_lithium_carbonate: "lithium carbonate price outlook",
  idx_container_freight: "trans-Pacific container freight rates",
  idx_aluminium: "aluminium price LME outlook",
  idx_assembly_labor: "Foxconn Luxshare factory wages labor costs electronics assembly",
};

export async function marketHeadlines(search: WebSearch, world: WorldDef, perIndex = 3): Promise<IndexHeadlines> {
  const entries = await Promise.all(
    world.indices.map(async (i) => {
      try {
        const rows = await search.search(QUERY[i.id] ?? `${i.name} price outlook`, { count: perIndex + 2, freshness: "month" });
        return [i.id, rows.filter((r) => r.title).slice(0, perIndex)] as const;
      } catch {
        return [i.id, []] as const;
      }
    }),
  );
  return { fetched_at: new Date().toISOString(), indices: Object.fromEntries(entries) };
}

/** One line per headline for an agent's market notes. */
export function headlineNotes(h: IndexHeadlines | null | undefined, indexIds: string[], name: (id: string) => string, perIndex = 2): string[] {
  if (!h) return [];
  const out: string[] = [];
  for (const id of indexIds)
    for (const r of (h.indices[id] ?? []).slice(0, perIndex)) out.push(`Real-world news on ${name(id)} (${r.source}${r.date ? `, ${r.date}` : ""}): ${r.title}${r.text ? ` — ${r.text.slice(0, 220)}` : ""}`);
  return out;
}
