/**
 * Counterparty Underwriting Gate (desk side). Runs before round 1 against the
 * buyer's history in MongoDB. The seller's vault may escalate the tier further
 * with its own private cutoff, but can never relax it.
 */
import type { BuyerStats, Tier, UnderwritingResult } from "./catalog.ts";

export function underwrite(stats: BuyerStats): UnderwritingResult {
  const total = stats.total_deals;
  const rate = (n: number) => (total > 0 ? n / total : 0);
  const dispute_rate = rate(stats.disputes + stats.chargebacks);
  const return_rate = rate(stats.returns);
  const late_rate = rate(stats.late_invoices);
  const reasons: string[] = [];
  let tier: Tier = "A";

  if (stats.chargebacks >= 1) reasons.push(`${stats.chargebacks} chargeback${stats.chargebacks > 1 ? "s" : ""}`);
  if (stats.disputes >= 2) reasons.push(`${stats.disputes} disputes`);
  if (dispute_rate > 0.15) reasons.push(`dispute rate ${(dispute_rate * 100).toFixed(0)}%`);
  if (reasons.length > 0) {
    tier = "C";
  } else if (total === 0) {
    tier = "B";
    reasons.push("no history on the network");
  } else if (stats.completed_deals < 3) {
    tier = "B";
    reasons.push(`only ${stats.completed_deals} completed deals`);
  } else if (late_rate > 0.25 || return_rate > 0.2) {
    tier = "B";
    reasons.push(late_rate > 0.25 ? `late on ${(late_rate * 100).toFixed(0)}% of invoices` : `returns ${(return_rate * 100).toFixed(0)}% of orders`);
  } else {
    reasons.push(`${stats.completed_deals} completed deals, clean record`);
  }
  return { tier, stats, dispute_rate, return_rate, late_rate, reasons };
}
