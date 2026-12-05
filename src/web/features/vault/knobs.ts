import type { MandatePatch, SellerMandate } from "@/lib/api";

/** UI grouping. `risk` knobs live in the mandate's b2b object too. */
export type KnobGroup = "core" | "d2c" | "b2b" | "risk";
export type KnobFormat = "pct" | "util" | "days" | "period" | "int" | "usd" | "sigma" | "units";

/** Per-listing capacity knobs are keyed `capacity_per_quarter.<listing id>`. */
const CAPACITY = "capacity_per_quarter.";

export interface KnobDef {
  id: string;
  group: KnobGroup;
  /** Key inside the group's object (or top level for core). */
  key: string;
  label: string;
  desc: string;
  min: number;
  max: number;
  step: number;
  fmt: KnobFormat;
}

export const KNOBS: KnobDef[] = [
  { id: "target_utility", group: "core", key: "target_utility", label: "Target utility", desc: "U a deal must reach to be accepted. Early rounds aim higher and converge down to this.", min: 0.4, max: 0.95, step: 0.01, fmt: "util" },
  { id: "min_margin_pct", group: "core", key: "min_margin_pct", label: "Minimum margin", desc: "Contribution margin on the whole basket. The gate refuses anything below it.", min: 0, max: 0.5, step: 0.01, fmt: "pct" },
  { id: "d2c.bundle_max_discount_pct", group: "d2c", key: "bundle_max_discount_pct", label: "Bundle max discount", desc: "Deepest combined discount on a bundle nudge.", min: 0, max: 0.4, step: 0.01, fmt: "pct" },
  { id: "d2c.single_max_discount_pct", group: "d2c", key: "single_max_discount_pct", label: "Single-item max discount", desc: "Deepest straight discount on one item, kept below the bundle cap so bundles always win.", min: 0, max: 0.4, step: 0.01, fmt: "pct" },
  { id: "d2c.reputation_cutoff", group: "d2c", key: "reputation_cutoff", label: "Reputation cutoff", desc: "Buyers above this dispute/return rate are escalated to tier C (100% pre-funded). Private: buyers never see it.", min: 0, max: 0.5, step: 0.01, fmt: "pct" },
  { id: "b2b.capital_rate_annual", group: "b2b", key: "capital_rate_annual", label: "Runway capital rate (r_cap)", desc: "What a dollar today is worth to you in Runway mode, annualised. Sets how much early pay is worth.", min: 0, max: 0.6, step: 0.01, fmt: "pct" },
  { id: "b2b.baseline_capital_rate", group: "b2b", key: "baseline_capital_rate", label: "Baseline capital rate", desc: "Opportunity cost of capital in Cash-Rich mode.", min: 0, max: 0.3, step: 0.005, fmt: "pct" },
  { id: "b2b.max_early_pay_discount_pct", group: "b2b", key: "max_early_pay_discount_pct", label: "D_max cap", desc: "Hard ceiling on any early-pay discount, whatever r_cap says.", min: 0, max: 0.15, step: 0.005, fmt: "pct" },
  { id: "b2b.standard_net_days", group: "b2b", key: "standard_net_days", label: "Standard net days", desc: "Payment terms granted to verified buyers. Early pay is measured against this.", min: 0, max: 90, step: 15, fmt: "days" },
  { id: "b2b.volume_target", group: "b2b", key: "volume_target", label: "Volume target", desc: "Units per order that count as a full-volume deal in U.", min: 1, max: 1000, step: 10, fmt: "int" },
  { id: "b2b.quote_validity_days", group: "b2b", key: "quote_validity_days", label: "Quote validity", desc: "How long a counter stays binding. Accepting later re-prices at that day's market.", min: 1, max: 60, step: 1, fmt: "period" },
  { id: "b2b.tenure_risk_z", group: "risk", key: "tenure_risk_z", label: "Tenure risk appetite", desc: "Confidence on input volatility when quoting a fixed price for months. Higher = bigger premium on long fixed terms.", min: 0, max: 3, step: 0.05, fmt: "sigma" },
  { id: "b2b.index_band_pct", group: "risk", key: "index_band_pct", label: "Index clause dead band", desc: "Index moves inside this band are absorbed by you; beyond it the price adjusts.", min: 0, max: 0.2, step: 0.005, fmt: "pct" },
  { id: "b2b.loyalty_discount_per_year", group: "risk", key: "loyalty_discount_per_year", label: "Loyalty per year", desc: "Price flexibility earned per year of clean relationship (group-wide).", min: 0, max: 0.03, step: 0.005, fmt: "pct" },
  { id: "b2b.loyalty_discount_max", group: "risk", key: "loyalty_discount_max", label: "Loyalty cap", desc: "Most relationship pricing any buyer can earn.", min: 0, max: 0.08, step: 0.005, fmt: "pct" },
  { id: "b2b.loyalty_max_late_rate", group: "risk", key: "loyalty_max_late_rate", label: "Loyalty late-pay limit", desc: "Buyers paying late more often than this earn no loyalty pricing.", min: 0, max: 0.5, step: 0.01, fmt: "pct" },
  { id: "b2b.group_credit_limit", group: "risk", key: "group_credit_limit", label: "Group credit limit", desc: "Open invoices you'll carry for one corporate group, across all its companies.", min: 0, max: 2_000_000_00, step: 25_000_00, fmt: "usd" },
  { id: "b2b.scarcity_threshold", group: "risk", key: "scarcity_threshold", label: "Scarcity threshold", desc: "Quarterly capacity utilization where a scarcity premium starts.", min: 0.3, max: 1, step: 0.05, fmt: "pct" },
  { id: "b2b.scarcity_premium_max", group: "risk", key: "scarcity_premium_max", label: "Scarcity premium at 100%", desc: "Premium on cost when the quarter is fully booked (quadratic ramp).", min: 0, max: 0.25, step: 0.01, fmt: "pct" },
];

/** Knobs for per-listing quarterly capacity, derived from the mandate. */
export function capacityKnobs(m: SellerMandate, titleOf: (id: string) => string = (id) => id): KnobDef[] {
  return Object.keys(m.b2b.capacity_per_quarter).map((id) => ({
    id: `b2b.${CAPACITY}${id}`,
    group: "risk",
    key: `${CAPACITY}${id}`,
    label: `Capacity · ${titleOf(id)}`,
    desc: "Units you can deliver per quarter. Deals in the same quarter share it.",
    min: 50,
    max: 5000,
    step: 50,
    fmt: "units",
  }));
}

export function allKnobs(m: SellerMandate, titleOf?: (id: string) => string): KnobDef[] {
  return [...KNOBS, ...capacityKnobs(m, titleOf)];
}

export function knobValue(m: SellerMandate, k: KnobDef): number {
  if (k.group === "core") return m[k.key as "target_utility" | "min_margin_pct"];
  if (k.key.startsWith(CAPACITY)) return m.b2b.capacity_per_quarter[k.key.slice(CAPACITY.length)] ?? 0;
  const obj = (k.group === "d2c" ? m.d2c : m.b2b) as unknown as Record<string, number>;
  return obj[k.key] ?? 0;
}

export function formatKnob(v: number, fmt: KnobFormat): string {
  switch (fmt) {
    case "pct":
      return `${(v * 100).toFixed(v * 100 < 10 && v !== 0 && (v * 1000) % 10 !== 0 ? 1 : 0)}%`;
    case "util":
      return v.toFixed(2);
    case "days":
      return `Net-${v}`;
    case "int":
      return v.toLocaleString("en-US");
    case "period":
      return `${v} day${v === 1 ? "" : "s"}`;
    case "units":
      return `${v.toLocaleString("en-US")} / qtr`;
    case "sigma":
      return `${v.toFixed(2)}σ`;
    case "usd":
      return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }).format(v / 100);
  }
}

/** Turn staged knob values (by knob id) into a mandate PATCH. `m` supplies the rest of nested records. */
export function buildPatch(m: SellerMandate, draft: Record<string, number>): MandatePatch {
  const patch: MandatePatch = {};
  const d2c: Record<string, number> = {};
  const b2b: Record<string, unknown> = {};
  let capacity: Record<string, number> | null = null;
  for (const k of allKnobs(m)) {
    const v = draft[k.id];
    if (v === undefined) continue;
    if (k.group === "core") (patch as Record<string, number>)[k.key] = v;
    else if (k.group === "d2c") d2c[k.key] = v;
    else if (k.key.startsWith(CAPACITY)) (capacity ??= { ...m.b2b.capacity_per_quarter })[k.key.slice(CAPACITY.length)] = Math.round(v);
    else b2b[k.key] = k.fmt === "usd" || k.fmt === "days" || k.fmt === "period" || k.fmt === "int" ? Math.round(v) : v;
  }
  if (capacity) b2b.capacity_per_quarter = capacity;
  if (Object.keys(d2c).length) patch.d2c = d2c as MandatePatch["d2c"];
  if (Object.keys(b2b).length) patch.b2b = b2b as MandatePatch["b2b"];
  return patch;
}

/** Staged values that differ from the mandate. */
export function changedKnobs(m: SellerMandate, draft: Record<string, number>, knobs = allKnobs(m)): KnobDef[] {
  return knobs.filter((k) => draft[k.id] !== undefined && Math.abs(draft[k.id]! - knobValue(m, k)) > 1e-9);
}

/** D_max = min(max_early_pay_discount_pct, r_cap × days pulled in / 365), and 0 outside Runway mode. */
export function dMax(m: SellerMandate, daysPulledIn: number, mode = m.b2b.liquidity_mode) {
  const raw = m.b2b.capital_rate_annual * (daysPulledIn / 365);
  const value = mode === "RUNWAY" ? Math.min(m.b2b.max_early_pay_discount_pct, raw) : 0;
  return { raw, value, capped: mode === "RUNWAY" && raw > m.b2b.max_early_pay_discount_pct };
}

/** Mirrors utilityWeights() in src/vault/economics.ts, for the explainer only. */
export const UTILITY_WEIGHTS = {
  CASH_RICH: { margin: 0.7, cash: 0.1, volume: 0.2 },
  RUNWAY: { margin: 0.45, cash: 0.4, volume: 0.15 },
} as const;
