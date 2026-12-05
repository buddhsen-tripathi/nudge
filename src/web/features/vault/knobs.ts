import type { MandatePatch, SellerMandate } from "@/lib/api";

export type KnobGroup = "core" | "d2c" | "b2b";
export type KnobFormat = "pct" | "util" | "days" | "int";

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
];

export function knobValue(m: SellerMandate, k: KnobDef): number {
  if (k.group === "core") return m[k.key as "target_utility" | "min_margin_pct"];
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
  }
}

export function buildPatch(draft: Record<string, number>): MandatePatch {
  const patch: MandatePatch = {};
  const d2c: Record<string, number> = {};
  const b2b: Record<string, number> = {};
  for (const k of KNOBS) {
    const v = draft[k.id];
    if (v === undefined) continue;
    if (k.group === "core") (patch as Record<string, number>)[k.key] = v;
    else if (k.group === "d2c") d2c[k.key] = v;
    else b2b[k.key] = v;
  }
  if (Object.keys(d2c).length) patch.d2c = d2c as MandatePatch["d2c"];
  if (Object.keys(b2b).length) patch.b2b = b2b as MandatePatch["b2b"];
  return patch;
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
