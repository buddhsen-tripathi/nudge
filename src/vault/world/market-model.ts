/**
 * The generating market: index paths driven by shared factors (so inputs are correlated), lagging markets (so some
 * inputs follow others a month later), reversion toward a trend line, and scenario shocks that spill over into
 * correlated inputs. The engine owns this; parties only ever see the resulting prices.
 */
import type { IndexDef, SeasonScenario, WorldDef } from "../../shared/world-api.ts";

export function rng(seed: number) {
  let a = seed >>> 0 || 1;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    normal: () => {
      const u = Math.max(1e-12, next());
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
    },
  };
}

export interface MarketPaths {
  /** Months -history..horizon per index, indexed by month + history. */
  values: Map<string, number[]>;
  spillovers: Array<{ month: number; source: string; target: string; pct_now: number; pct_next: number }>;
}

const MONTHLY = 1 / Math.sqrt(12);

/** Monthly variance of an index's move and its covariance with each factor, from the generating model. */
function exposure(world: WorldDef, def: IndexDef) {
  let v = (def.vol * MONTHLY) ** 2;
  for (const f of world.factors) {
    const s2 = (f.vol * MONTHLY) ** 2;
    v += ((def.loadings[f.id] ?? 0) ** 2 + (def.lagged?.[f.id] ?? 0) ** 2) * s2;
  }
  return v;
}

/** Expected same-month and next-month log moves of every index, given a log move `z` in `source` this month. */
export function spillover(world: WorldDef, source: string, z: number): Map<string, { now: number; next: number }> {
  const src = world.indices.find((i) => i.id === source)!;
  const varS = exposure(world, src);
  const out = new Map<string, { now: number; next: number }>();
  for (const j of world.indices) {
    let now = 0;
    let next = 0;
    for (const f of world.factors) {
      const ef = ((src.loadings[f.id] ?? 0) * (f.vol * MONTHLY) ** 2 * z) / varS;
      if (j.id !== source) now += (j.loadings[f.id] ?? 0) * ef;
      next += (j.lagged?.[f.id] ?? 0) * ef;
    }
    out.set(j.id, { now, next });
  }
  return out;
}

export function marketPaths(world: WorldDef, scenario: SeasonScenario): MarketPaths {
  const H = world.history_months;
  const T = world.horizon_months;
  const hist = rng(world.history_seed);
  const fwd = rng(scenario.seed * 7_919 + 17);
  const logs = new Map(world.indices.map((d) => [d.id, [0] as number[]]));
  let prevF = new Map(world.factors.map((f) => [f.id, 0]));
  // Pass 1: history (fixed seed) then the season path (scenario seed), in log space relative to month -H.
  for (let t = -H + 1; t <= T; t++) {
    const r = t <= 0 ? hist : fwd;
    const F = new Map(world.factors.map((f) => [f.id, f.vol * MONTHLY * r.normal()]));
    for (const d of world.indices) {
      const xs = logs.get(d.id)!;
      const x = xs.at(-1)!;
      const trend = ((d.drift - (exposure(world, d) * 12) / 2) / 12) * (t + H - 1);
      let step = d.drift / 12 - exposure(world, d) / 2 + d.vol * MONTHLY * r.normal() - (d.reversion ?? 0) * (x - trend);
      for (const f of world.factors) step += (d.loadings[f.id] ?? 0) * F.get(f.id)! + (d.lagged?.[f.id] ?? 0) * prevF.get(f.id)!;
      xs.push(x + step);
    }
    prevF = F;
  }
  // Anchor month 0 at each index's published start value.
  const values = new Map<string, number[]>();
  for (const d of world.indices) {
    const xs = logs.get(d.id)!;
    const off = Math.log(d.start) - xs[H]!;
    values.set(
      d.id,
      xs.map((x) => Math.exp(x + off)),
    );
  }
  // Shocks: the shocked index jumps; correlated indices follow this month and next, as the factor model implies.
  const spillovers: MarketPaths["spillovers"] = [];
  const bump = (id: string, from: number, logMove: number) => {
    const v = values.get(id)!;
    for (let k = Math.max(0, from); k <= T; k++) v[k + H] = v[k + H]! * Math.exp(logMove);
  };
  for (const s of scenario.shocks) {
    const z = Math.log(1 + s.pct);
    bump(s.index, s.month, z);
    for (const [id, sp] of spillover(world, s.index, z)) {
      if (Math.abs(sp.now) < 0.002 && Math.abs(sp.next) < 0.002) continue;
      bump(id, s.month, sp.now);
      bump(id, s.month + 1, sp.next);
      spillovers.push({ month: s.month, source: s.index, target: id, pct_now: Math.round((Math.exp(sp.now) - 1) * 1000) / 1000, pct_next: Math.round((Math.exp(sp.next) - 1) * 1000) / 1000 });
    }
  }
  for (const [id, v] of values) values.set(id, v.map((x) => Math.round(x * 100) / 100));
  return { values, spillovers };
}
