import type { DecisionAudit } from "@shared/vault-api";
import type { Mode, Terms } from "@shared/envelope";

/** Same arithmetic as grossCents() in shared/envelope.ts, without pulling zod into the bundle. */
export function grossOf(t: Terms): number {
  return t.unit_price * t.quantity + t.bundle_addon_items.reduce((s, a) => s + a.unit_price * a.quantity, 0);
}

/**
 * Utility weights the vault applies (mirrors utilityWeights() in src/vault/economics.ts). The audit carries the
 * component scores; weights turn them into contributions to U. Only used when they reproduce the reported total.
 */
export function contributions(mode: Mode, d: DecisionAudit) {
  const u = d.outbound_utility;
  if (!u) return null;
  const w = mode === "B2B" && d.liquidity_mode === "RUNWAY" ? { margin: 0.45, cash: 0.4, volume: 0.15 } : { margin: 0.7, cash: 0.1, volume: 0.2 };
  const parts = { margin: w.margin * u.margin, cash: w.cash * u.cash, volume: w.volume * u.volume };
  const sum = parts.margin + parts.cash + parts.volume;
  if (Math.abs(sum - u.total) > 0.01) return { weighted: false as const, parts: { margin: u.margin, cash: u.cash, volume: u.volume }, weights: null };
  return { weighted: true as const, parts, weights: w };
}
