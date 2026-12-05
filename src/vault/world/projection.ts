/**
 * Forward projections from what a party can see: monthly price history of the indices and of its own contracts.
 *
 * Instead of extrapolating each series' recent trend on its own, a party estimates the market jointly:
 *  - volatility and same-month correlation of every pair of inputs (so a cost built on correlated inputs gets the
 *    right width: DRAM and NAND move together, lithium and freight barely do);
 *  - lead–lag: when one input's move has historically been followed by another's a month later (NAND after DRAM,
 *    freight after energy), a fresh move in the leader is priced into the follower before it shows up;
 *  - partial mean reversion toward the series' own 12-month average, and a shrunk long-run drift instead of the
 *    last quarter's trend.
 */
import type { Band, MarketEstimateView } from "../../shared/world-api.ts";
import type { MarketBook } from "../market.ts";

const Z90 = 1.2816;
const WINDOW = 60;
const MIN_RETURNS = 6;
/** Only lead–lag links this strong are used (and shown). */
const LEAD_MIN_RHO = 0.35;
/** Shrink lead–lag betas toward zero on short samples. */
const LEAD_SHRINK = 10;
/** Monthly reversion speed toward the 12-month average, and how much of the long-run drift is trusted. */
const REVERSION = 0.05;
const DRIFT_SHRINK = 0.5;
const MAX_MONTHLY_DRIFT = 0.04;

export interface MarketEstimate {
  at: string;
  window: number;
  ids: string[];
  spot: Map<string, number>;
  /** Monthly log-return mean and standard deviation. */
  mean: Map<string, number>;
  sd: Map<string, number>;
  /** Average log level over the last 12 months. */
  ma12: Map<string, number>;
  /** Last month's log move. */
  last: Map<string, number>;
  corr: (a: string, b: string) => number;
  /** For each follower: leaders whose last move predicts its next one. */
  leads: Map<string, Array<{ lead: string; beta: number; rho: number }>>;
}

export interface FeedProjection extends Band {
  /** Annualized drift used for the centre, and annualized volatility used for the width. */
  drift: number;
  vol: number;
  /** Log move expected from leaders' recent moves (lead–lag catch-up). */
  catchup: number;
}

function series(book: MarketBook, id: string, at: Date): number[] {
  const f = book.feeds[id];
  if (!f) throw new Error(`unknown feed ${id}`);
  const t = at.getTime();
  const obs = f.observations.filter((o) => Date.parse(o.at) <= t).slice(-(WINDOW + 1));
  return obs.map((o) => o.value);
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Estimate the joint market from the trailing window of monthly observations up to `at`. */
export function estimate(book: MarketBook, at: Date): MarketEstimate {
  const ids = Object.keys(book.feeds);
  const levels = new Map(ids.map((id) => [id, series(book, id, at)]));
  const n = Math.min(...ids.map((id) => levels.get(id)!.length)) - 1;
  const rets = new Map<string, number[]>();
  const spot = new Map<string, number>();
  const mean = new Map<string, number>();
  const sd = new Map<string, number>();
  const ma12 = new Map<string, number>();
  const last = new Map<string, number>();
  for (const id of ids) {
    const lv = levels.get(id)!;
    const tail = lv.slice(-(n + 1));
    const r = tail.slice(1).map((v, k) => Math.log(v / tail[k]!));
    rets.set(id, r);
    spot.set(id, lv.at(-1)!);
    const mu = avg(r);
    mean.set(id, mu);
    sd.set(id, r.length >= 2 ? Math.sqrt(r.reduce((a, x) => a + (x - mu) ** 2, 0) / (r.length - 1)) : 0);
    ma12.set(id, avg(lv.slice(-12).map((v) => Math.log(v))));
    last.set(id, r.at(-1) ?? 0);
  }
  const cov = (a: number[], b: number[], ma: number, mb: number) => {
    const k = Math.min(a.length, b.length);
    if (k < 2) return 0;
    let s = 0;
    for (let i = 0; i < k; i++) s += (a[a.length - k + i]! - ma) * (b[b.length - k + i]! - mb);
    return s / (k - 1);
  };
  const cache = new Map<string, number>();
  const corr = (a: string, b: string) => {
    if (a === b) return 1;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    let v = cache.get(key);
    if (v === undefined) {
      const sa = sd.get(a)!;
      const sb = sd.get(b)!;
      v = n < MIN_RETURNS || sa < 1e-9 || sb < 1e-9 ? 0 : Math.max(-1, Math.min(1, cov(rets.get(a)!, rets.get(b)!, mean.get(a)!, mean.get(b)!) / (sa * sb)));
      cache.set(key, v);
    }
    return v;
  };
  const leads = new Map<string, Array<{ lead: string; beta: number; rho: number }>>();
  if (n >= MIN_RETURNS + 1) {
    for (const f of ids) {
      const rf = rets.get(f)!;
      const sf = sd.get(f)!;
      if (sf < 1e-9) continue;
      const out: Array<{ lead: string; beta: number; rho: number }> = [];
      for (const l of ids) {
        if (l === f) continue;
        const rl = rets.get(l)!;
        const sl = sd.get(l)!;
        if (sl < 1e-9) continue;
        // follower at t vs leader at t-1
        const y = rf.slice(1);
        const x = rl.slice(0, -1);
        const my = avg(y);
        const mx = avg(x);
        const c = cov(y, x, my, mx);
        const vx = cov(x, x, mx, mx);
        const vy = cov(y, y, my, my);
        if (vx < 1e-12 || vy < 1e-12) continue;
        const rho = c / Math.sqrt(vx * vy);
        if (Math.abs(rho) >= LEAD_MIN_RHO) out.push({ lead: l, beta: (c / vx) * (y.length / (y.length + LEAD_SHRINK)), rho });
      }
      if (out.length) leads.set(f, out);
    }
  }
  return { at: at.toISOString(), window: n, ids, spot, mean, sd, ma12, last, corr, leads };
}

function center(est: MarketEstimate, id: string, h: number): { logc: number; drift: number; catchup: number } {
  const spot = est.spot.get(id)!;
  const ls = Math.log(spot);
  if (h <= 0) return { logc: ls, drift: 0, catchup: 0 };
  const drift = Math.max(-MAX_MONTHLY_DRIFT, Math.min(MAX_MONTHLY_DRIFT, DRIFT_SHRINK * (est.mean.get(id) ?? 0)));
  const catchup = Math.max(-0.5, Math.min(0.5, (est.leads.get(id) ?? []).reduce((a, x) => a + x.beta * (est.last.get(x.lead) ?? 0), 0)));
  const reversion = (1 - Math.exp(-REVERSION * h)) * ((est.ma12.get(id) ?? ls) + drift * 6 - ls);
  return { logc: ls + drift * h + catchup + reversion, drift, catchup };
}

export function projectFeed(est: MarketEstimate, id: string, h: number): FeedProjection {
  const { logc, drift, catchup } = center(est, id, h);
  const sdm = est.sd.get(id) ?? 0;
  const p50 = Math.exp(logc);
  const spread = Math.exp(Z90 * sdm * Math.sqrt(Math.max(0, h)));
  return { p10: p50 / spread, p50, p90: p50 * spread, drift: drift * 12, vol: sdm * Math.sqrt(12), catchup };
}

/** Projects fixed + Σ qty × input with correlated inputs (portfolio variance, not "all move together"). */
export function projectCost(est: MarketEstimate, fixed: number, lines: Array<{ feed: string; qty: number }>, h: number): Band & { vol: number } {
  let p50 = fixed;
  const legs: Array<{ id: string; w: number; s: number }> = [];
  for (const l of lines) {
    if (!est.spot.has(l.feed)) throw new Error(`unknown feed ${l.feed}`);
    const c = Math.exp(center(est, l.feed, h).logc) * l.qty;
    p50 += c;
    legs.push({ id: l.feed, w: c, s: est.sd.get(l.feed) ?? 0 });
  }
  let v = 0;
  for (const a of legs) for (const b of legs) v += a.w * b.w * a.s * b.s * est.corr(a.id, b.id);
  const sd = Math.sqrt(Math.max(0, v) * Math.max(0, h));
  const lo = Math.max(fixed, p50 - Z90 * sd);
  const monthlyShare = p50 > 0 ? Math.sqrt(Math.max(0, v)) / p50 : 0;
  return { p10: lo, p50, p90: p50 + Z90 * sd, vol: monthlyShare * Math.sqrt(12) };
}

export const roundBand = (b: Band): Band => ({ p10: Math.round(b.p10), p50: Math.round(b.p50), p90: Math.round(b.p90) });

/** Serializable view of an estimate over a set of feeds (for the console's correlation graph). */
export function estimateView(est: MarketEstimate, month: number, ids: string[]): MarketEstimateView {
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const pairs: MarketEstimateView["pairs"] = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.push({ a: ids[i]!, b: ids[j]!, rho: r3(est.corr(ids[i]!, ids[j]!)) });
  const leads: MarketEstimateView["leads"] = [];
  for (const f of ids) for (const x of est.leads.get(f) ?? []) if (ids.includes(x.lead)) leads.push({ lead: x.lead, lag: f, beta: r3(x.beta), rho: r3(x.rho) });
  return { month, window_months: est.window, vol: Object.fromEntries(ids.map((id) => [id, r3((est.sd.get(id) ?? 0) * Math.sqrt(12))])), pairs, leads };
}
