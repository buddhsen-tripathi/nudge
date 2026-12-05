/**
 * Public data shared between the desk, the vault and buyer agents.
 * Nothing in this file is private: it is what a buyer can see on a listing.
 */
import { z } from "zod";
import { SettlementRail } from "./envelope.ts";

export const RateCardTier = z.object({ min_qty: z.number().int().min(1), unit_price: z.number().int().min(1) });
export type RateCardTier = z.infer<typeof RateCardTier>;

export const Listing = z.object({
  _id: z.string(),
  seller_id: z.string(),
  title: z.string(),
  sku: z.string(),
  category: z.string(),
  currency: z.literal("USD"),
  /** Public sticker price (minor units): the 1-unit rate-card price. */
  list_price: z.number().int().min(1),
  /** Volume tiers. */
  rate_card: z.array(RateCardTier).min(1),
  inventory: z.number().int().min(0),
  listed_at: z.string().datetime(),
  accepted_rails: z.array(SettlementRail).min(1),
  /**
   * Published offer band, as a fraction of list price. Offers outside the band
   * are protocol violations. Publishing it reveals nothing about the floor.
   */
  offer_band: z.object({ min_pct: z.number(), max_pct: z.number() }),
  /**
   * Public price indices the seller will link a contract price to (index clause). Publishing
   * which indices drive the product reveals nothing about cost shares or floors.
   */
  price_indices: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});
export type Listing = z.infer<typeof Listing>;

/** Sticker unit price for a quantity, per the public rate card. */
export function stickerPrice(listing: Pick<Listing, "rate_card">, quantity: number): number {
  const tiers = [...listing.rate_card].sort((a, b) => a.min_qty - b.min_qty);
  let price = tiers[0]!.unit_price;
  for (const t of tiers) if (quantity >= t.min_qty) price = t.unit_price;
  return price;
}

// ---------------------------------------------------------------------------
// Counterparty underwriting
// ---------------------------------------------------------------------------

export const TIERS = ["A", "B", "C"] as const;
export const Tier = z.enum(TIERS);
export type Tier = z.infer<typeof Tier>;

export const BuyerStats = z.object({
  completed_deals: z.number().int(),
  late_invoices: z.number().int(),
  returns: z.number().int(),
  disputes: z.number().int(),
  chargebacks: z.number().int(),
  total_deals: z.number().int(),
});
export type BuyerStats = z.infer<typeof BuyerStats>;

export interface TierRequirement {
  tier: Tier;
  label: string;
  /** Minimum share of the order value that must be paid/locked before fulfillment. */
  min_upfront_pct: number;
  /** Longest open-credit window allowed on the remaining balance. */
  max_net_days: number;
}

export const TIER_REQUIREMENTS: Record<Tier, TierRequirement> = {
  A: { tier: "A", label: "Verified low-risk", min_upfront_pct: 0, max_net_days: 45 },
  B: { tier: "B", label: "New / unverified", min_upfront_pct: 0.5, max_net_days: 30 },
  C: { tier: "C", label: "High-risk / flagged", min_upfront_pct: 1, max_net_days: 0 },
};

export function stricterTier(a: Tier, b: Tier): Tier {
  return TIERS.indexOf(a) >= TIERS.indexOf(b) ? a : b;
}

export interface UnderwritingResult {
  tier: Tier;
  stats: BuyerStats;
  dispute_rate: number;
  return_rate: number;
  late_rate: number;
  reasons: string[];
}
