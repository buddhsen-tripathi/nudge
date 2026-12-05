/**
 * Market and partner price feeds, and the dynamic cost model built on them.
 *
 * PRIVATE (vault only). A manufacturer's unit cost is not a constant: it is a bill of materials
 * whose lines are priced by partners (a supplier's module price) and by markets (a commodity or
 * freight index), and partner prices themselves often track an index. Every round resolves each
 * SKU's unit cost and floor from the latest observations, plus how volatile those inputs have
 * been, which is what a long fixed-price contract has to be priced against.
 *
 * Only PUBLIC index ids (listed on the catalog as `price_indices`) can appear on the wire, inside
 * an index-linked price adjustment clause. Partner identities and all prices stay in the vault.
 */
import { z } from "zod";
import type { ItemEconomics, SellerMandate } from "./mandate.ts";

const DAY = 86_400_000;

export const FeedKind = z.enum(["PARTNER", "INDEX"]);
export type FeedKind = z.infer<typeof FeedKind>;

export const Observation = z.object({
  at: z.string().datetime(),
  /** Price of one input unit, minor units (may be fractional for per-kg style inputs). */
  value: z.number().positive(),
});
export type Observation = z.infer<typeof Observation>;

export const Feed = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
  kind: FeedKind,
  name: z.string().min(1).max(120),
  /** What one unit of this input is, e.g. "module", "kg", "unit shipped". */
  unit: z.string().min(1).max(40),
  /** PARTNER feeds: the supplier. */
  partner: z.string().max(120).optional(),
  /** PARTNER feeds whose price contractually follows a public index (their own index clause). */
  tracks: z.string().optional(),
  observations: z.array(Observation).min(1),
});
export type Feed = z.infer<typeof Feed>;

export const MarketBook = z.object({
  version: z.number().int().min(1),
  updated_at: z.string(),
  feeds: z.record(z.string(), Feed),
});
export type MarketBook = z.infer<typeof MarketBook>;

/** One bill-of-materials line, resolved at a point in time. */
export interface ResolvedComponent {
  feed_id: string;
  kind: FeedKind;
  qty: number;
  price: number;
  /** Share of the resolved unit cost. */
  weight: number;
  /** Annualized volatility of the input's price (log returns). */
  vol: number;
  /** Annualized upward drift over the last ~quarter (0 when the input is flat or falling). */
  trend: number;
  /** Index this input moves with: itself for an INDEX feed, `tracks` for a PARTNER feed. */
  index_id: string | null;
}

/** Private per-SKU economics as of a moment. */
export interface ResolvedEconomics {
  unit_cost: number;
  floor: number;
  /** Planning cost the owner set the floor against (mandate `unit_cost`). */
  base_unit_cost: number;
  /** resolved / planning cost - 1. */
  cost_drift: number;
  components: ResolvedComponent[];
  /** Cost-weighted volatility of the variable inputs (conservative: assumes they move together). */
  cost_vol: number;
  /** Annualized upward drift of the variable inputs over the last ~quarter (0 if falling). */
  cost_trend: number;
  as_of: string;
}

/** Latest observation at or before `at` (feeds are sorted on write). */
export function priceAt(feed: Feed, at: Date): Observation {
  const t = at.getTime();
  let found = feed.observations[0]!;
  for (const o of feed.observations) {
    if (new Date(o.at).getTime() <= t) found = o;
    else break;
  }
  return found;
}

/** Annualized volatility from the log returns of observations up to `at` (needs 3+ points). */
export function annualizedVol(feed: Feed, at: Date, lookbackDays = 400): number {
  const t = at.getTime();
  const obs = feed.observations.filter((o) => {
    const ot = new Date(o.at).getTime();
    return ot <= t && ot >= t - lookbackDays * DAY;
  });
  if (obs.length < 3) return 0;
  const returns: number[] = [];
  let spanDays = 0;
  for (let i = 1; i < obs.length; i++) {
    returns.push(Math.log(obs[i]!.value / obs[i - 1]!.value));
    spanDays += (new Date(obs[i]!.at).getTime() - new Date(obs[i - 1]!.at).getTime()) / DAY;
  }
  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const variance = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, returns.length - 1);
  const stepDays = Math.max(1, spanDays / returns.length);
  return Math.sqrt(variance) * Math.sqrt(365 / stepDays);
}

/** Relative price change over the last `days` (as of `at`). */
export function changeOver(feed: Feed, at: Date, days: number): number {
  const now = priceAt(feed, at).value;
  const then = priceAt(feed, new Date(at.getTime() - days * DAY)).value;
  return now / then - 1;
}

/** Resolves an item's unit cost, floor and input volatility from the market book. */
export function resolveItem(econ: ItemEconomics, book: MarketBook | null, at: Date = new Date()): ResolvedEconomics {
  const as_of = at.toISOString();
  const model = econ.cost_model;
  if (!model || !book) {
    return { unit_cost: econ.unit_cost, floor: econ.floor, base_unit_cost: econ.unit_cost, cost_drift: 0, components: [], cost_vol: 0, cost_trend: 0, as_of };
  }
  const lines = model.components.map((c) => {
    const feed = book.feeds[c.feed_id];
    if (!feed) throw new Error(`cost model references unknown feed ${c.feed_id}`);
    return { c, feed, price: priceAt(feed, at).value };
  });
  const variable = lines.reduce((s, l) => s + l.c.qty * l.price, 0);
  const unit_cost = Math.round(model.fixed + variable);
  const components: ResolvedComponent[] = lines.map(({ c, feed, price }) => ({
    feed_id: feed.id,
    kind: feed.kind,
    qty: c.qty,
    price,
    weight: (c.qty * price) / unit_cost,
    vol: annualizedVol(feed, at),
    trend: Math.max(0, changeOver(feed, at, 90)) * (365 / 90),
    index_id: feed.kind === "INDEX" ? feed.id : (feed.tracks ?? null),
  }));
  const cost_vol = components.reduce((s, x) => s + x.weight * x.vol, 0);
  const trend = components.reduce((s, x) => s + x.weight * changeOver(book.feeds[x.feed_id]!, at, 90), 0);
  // The owner's floor was set against the planning cost: it moves with cost, keeping the same cushion.
  const floor = Math.round(econ.floor * (unit_cost / econ.unit_cost));
  return {
    unit_cost,
    floor,
    base_unit_cost: econ.unit_cost,
    cost_drift: unit_cost / econ.unit_cost - 1,
    components,
    cost_vol,
    cost_trend: Math.max(0, trend) * (365 / 90),
    as_of,
  };
}

export function resolveEconomics(m: SellerMandate, book: MarketBook | null, at: Date, ids?: string[]): Record<string, ResolvedEconomics> {
  const out: Record<string, ResolvedEconomics> = {};
  for (const id of ids ?? Object.keys(m.items)) {
    const econ = m.items[id];
    if (econ) out[id] = resolveItem(econ, book, at);
  }
  return out;
}

/** Owner view of the feeds: latest price, recent moves, volatility. Never leaves the vault except to the owner. */
export function marketSummary(book: MarketBook, at: Date) {
  return Object.values(book.feeds).map((f) => ({
    id: f.id,
    kind: f.kind,
    name: f.name,
    unit: f.unit,
    partner: f.partner ?? null,
    tracks: f.tracks ?? null,
    latest: priceAt(f, at),
    change_30d: round4(changeOver(f, at, 30)),
    change_90d: round4(changeOver(f, at, 90)),
    vol_annual: round4(annualizedVol(f, at)),
    points: f.observations.length,
  }));
}

export type { FeedSummary, MarketView } from "../shared/owner-api.ts";

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

export function addObservation(book: MarketBook, feedId: string, obs: Observation): MarketBook {
  const feed = book.feeds[feedId];
  if (!feed) throw new Error(`unknown feed ${feedId}`);
  const observations = [...feed.observations.filter((o) => o.at !== obs.at), obs].sort((a, b) => a.at.localeCompare(b.at));
  return MarketBook.parse({
    ...book,
    version: book.version + 1,
    updated_at: new Date().toISOString(),
    feeds: { ...book.feeds, [feedId]: { ...feed, observations } },
  });
}

/**
 * Starting market book for the demo seller (an edge-gateway manufacturer). Monthly observations
 * for the last ~13 months ending at `now`, so volatility and quarter-over-quarter moves are real
 * computations over plausible paths, not constants.
 */
export function defaultMarket(now = new Date()): MarketBook {
  const series = (start: number, monthlyMoves: number[]): Observation[] => {
    const out: Observation[] = [];
    let v = start;
    const n = monthlyMoves.length;
    for (let i = 0; i <= n; i++) {
      if (i > 0) v = v * (1 + monthlyMoves[i - 1]!);
      out.push({ at: new Date(now.getTime() - (n - i) * 30 * DAY).toISOString(), value: Math.round(v * 100) / 100 });
    }
    return out;
  };
  const feeds: Feed[] = [
    {
      id: "ptr_kestrel_som",
      kind: "PARTNER",
      name: "Kestrel Silicon KS-9 system-on-module",
      unit: "module",
      partner: "Kestrel Silicon",
      tracks: "idx_semis_ppi",
      // Supplier price: sticky, with two step increases this year.
      observations: series(296_00, [0, 0, 0.01, 0, 0, 0.025, 0, 0, 0.01, 0, 0.02, 0]),
    },
    {
      id: "ptr_lumen_pcb",
      kind: "PARTNER",
      name: "Lumen Circuits carrier board + passives",
      unit: "board",
      partner: "Lumen Circuits",
      observations: series(98_00, [0, -0.01, 0, 0, 0.005, 0, -0.01, 0, 0, 0.01, 0, -0.005]),
    },
    {
      id: "idx_dram_contract",
      kind: "INDEX",
      name: "DRAM contract price, 8GB LPDDR5 module",
      unit: "module",
      // Memory is the volatile line: a falling market that turned sharply up.
      observations: series(38_00, [-0.04, -0.03, -0.05, 0.02, 0.06, 0.09, 0.05, -0.02, 0.07, 0.04, -0.03, 0.06]),
    },
    {
      id: "idx_semis_ppi",
      kind: "INDEX",
      name: "Semiconductor & electronic components PPI (rebased 2025-12 = 100)",
      unit: "index point",
      observations: series(100, [0.002, 0.004, 0.003, 0.005, 0.004, 0.007, 0.006, 0.003, 0.008, 0.005, 0.006, 0.004]),
    },
    {
      id: "idx_container_freight",
      kind: "INDEX",
      name: "Asia–US West Coast container freight, per gateway shipped",
      unit: "unit shipped",
      observations: series(19_00, [0.08, -0.06, 0.12, -0.04, 0.1, -0.09, 0.05, 0.14, -0.1, 0.03, 0.07, -0.05]),
    },
    {
      id: "idx_aluminium",
      kind: "INDEX",
      name: "Aluminium cash price",
      unit: "kg",
      observations: series(2_45, [0.01, -0.02, 0.03, 0.01, -0.01, 0.02, 0.04, -0.03, 0.01, 0.02, -0.01, 0.01]),
    },
  ];
  return { version: 1, updated_at: now.toISOString(), feeds: Object.fromEntries(feeds.map((f) => [f.id, f])) };
}
