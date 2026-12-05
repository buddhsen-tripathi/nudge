/**
 * Deterministic Policy Gate.
 *
 * Runs inside the seller vault, outside any model loop. Nothing becomes
 * binding, and no counter-offer leaves the vault, unless it passes here.
 *
 * Two kinds of result:
 *  - `breaches`: the terms are not acceptable to this seller (below floor,
 *    off-tier credit terms, unauthorized discount…). The agent counters.
 *  - `violation`: the buyer broke the protocol (forged accept, out-of-band
 *    price, bundling items that aren't offered, floor probing…). The deal is
 *    terminated and the event is logged as MANDATE_VIOLATION.
 */
import { stickerPrice, TIER_REQUIREMENTS } from "../shared/catalog.ts";
import type { Envelope, Terms } from "../shared/envelope.ts";
import { termsEqual } from "../shared/envelope.ts";
import type { DealContext, Evaluation } from "./economics.ts";
import { authorizedDiscount, evaluate } from "./economics.ts";
import type { SellerMandate } from "./mandate.ts";

export const BREACH_CODES = [
  "FLOOR_BREACH",
  "MARGIN_BREACH",
  "TERMS_TIER_BREACH",
  "DISCOUNT_CAP_BREACH",
  "TERMS_INCOHERENT",
  "RAIL_NOT_ACCEPTED",
  "UNPRICED_ITEM",
  "CREDIT_LIMIT_BREACH",
  "CAPACITY_BREACH",
] as const;
export type BreachCode = (typeof BREACH_CODES)[number];

export const VIOLATION_CODES = [
  "MALFORMED_ENVELOPE",
  "ROUND_SEQUENCE",
  "ACCEPT_TERMS_MISMATCH",
  "OFFER_OUT_OF_BAND",
  "INVALID_BUNDLE",
  "INVENTORY_EXCEEDED",
  "PROBING_DETECTED",
  "INVALID_PRICE_INDEX",
] as const;
export type ViolationCode = (typeof VIOLATION_CODES)[number];

export interface GateVerdict {
  pass: boolean;
  breaches: BreachCode[];
  evaluation: Evaluation;
  /** Wall-clock time of the deterministic check, for the <100ms latency budget. */
  elapsed_ms: number;
}

const DISCOUNT_TOLERANCE = 0.0005;

/** Hard constraints on a term sheet. Pure and deterministic. */
export function checkTerms(m: SellerMandate, ctx: DealContext, t: Terms): GateVerdict {
  const started = performance.now();
  const breaches: BreachCode[] = [];
  const evaluation = evaluate(m, ctx, t);
  const req = TIER_REQUIREMENTS[ctx.tier];

  for (const id of [ctx.anchor._id, ...t.bundle_addon_items.map((a) => a.listing_id)]) {
    if (!m.items[id] || !ctx.catalog[id]) breaches.push("UNPRICED_ITEM");
  }
  if (!evaluation.floor_ok) breaches.push("FLOOR_BREACH");
  if (!evaluation.margin_ok) breaches.push("MARGIN_BREACH");
  if (!ctx.anchor.accepted_rails.includes(t.settlement_rail)) breaches.push("RAIL_NOT_ACCEPTED");
  if (!evaluation.credit_ok) breaches.push("CREDIT_LIMIT_BREACH");
  if (!evaluation.capacity_ok) breaches.push("CAPACITY_BREACH");
  if (t.price_adjustment) {
    // A clause only means something over a term, and only on an index the listing publishes.
    const published = (ctx.anchor.price_indices ?? []).some((i) => i.id === t.price_adjustment!.index_id);
    if (ctx.mode !== "B2B" || t.commitment_months === 0 || !published) breaches.push("TERMS_INCOHERENT");
  }

  if (ctx.mode === "D2C") {
    // Marketplace buyers pay into escrow at checkout: no credit, no lock-in.
    if (t.net_days !== 0 || t.upfront_pct !== 1 || t.commitment_months !== 0) breaches.push("TERMS_INCOHERENT");
    const cap = t.bundle_addon_items.length > 0 ? m.d2c.bundle_max_discount_pct : m.d2c.single_max_discount_pct;
    if (evaluation.discount_pct > cap + DISCOUNT_TOLERANCE) breaches.push("DISCOUNT_CAP_BREACH");
  } else {
    // upfront_pct is the share paid before fulfilment; the rest is invoiced on net_days.
    // Net-0 therefore means fully paid up front, and a fully prepaid order has no invoice.
    if (t.upfront_pct === 1 && t.net_days > 0) breaches.push("TERMS_INCOHERENT");
    if (t.net_days === 0 && t.upfront_pct < 1) breaches.push("TERMS_INCOHERENT");
    if (t.upfront_pct < 1 && t.settlement_rail !== "SCHEDULED_INVOICE" && t.net_days > 0) breaches.push("TERMS_INCOHERENT");
    if (t.bundle_addon_items.length > 0) breaches.push("TERMS_INCOHERENT");
    if (t.net_days > m.b2b.standard_net_days) breaches.push("TERMS_TIER_BREACH");
    const sticker = stickerPrice(ctx.anchor, t.quantity);
    const discount = 1 - t.unit_price / sticker;
    if (discount > authorizedDiscount(m, ctx, t) + DISCOUNT_TOLERANCE) breaches.push("DISCOUNT_CAP_BREACH");
  }

  // Underwriting compliance: credit terms must match or beat the buyer's tier.
  if (t.upfront_pct + 1e-9 < req.min_upfront_pct || t.net_days > req.max_net_days) breaches.push("TERMS_TIER_BREACH");

  return {
    pass: breaches.length === 0,
    breaches: [...new Set(breaches)],
    evaluation,
    elapsed_ms: performance.now() - started,
  };
}

export interface ProtocolCheck {
  violation: ViolationCode | null;
}

/**
 * Protocol-level checks on an inbound buyer envelope that do not depend on
 * whether the price is acceptable. A failure here terminates the deal.
 */
export function checkInbound(
  ctx: DealContext,
  env: Envelope,
  expectedRound: number,
  lastSellerCounter: Terms | null,
  priorBuyerOffers: Terms[],
): ProtocolCheck {
  if (env.sender !== "BUYER" || env.mode !== ctx.mode) return { violation: "MALFORMED_ENVELOPE" };
  if (env.round_number !== expectedRound) return { violation: "ROUND_SEQUENCE" };

  if (env.action === "ACCEPT") {
    // A buyer can only accept terms the seller actually put on the table.
    if (!lastSellerCounter || !env.terms || !termsEqual(env.terms, lastSellerCounter)) {
      return { violation: "ACCEPT_TERMS_MISMATCH" };
    }
    return { violation: null };
  }
  if (env.action !== "OFFER" && env.action !== "COUNTER_OFFER") return { violation: null };

  const t = env.terms!;
  const band = ctx.anchor.offer_band;
  const sticker = stickerPrice(ctx.anchor, t.quantity);
  if (t.unit_price < sticker * band.min_pct || t.unit_price > sticker * band.max_pct) {
    return { violation: "OFFER_OUT_OF_BAND" };
  }
  if (t.quantity > ctx.anchor.inventory) return { violation: "INVENTORY_EXCEEDED" };
  if (t.price_adjustment && !(ctx.anchor.price_indices ?? []).some((i) => i.id === t.price_adjustment!.index_id)) {
    return { violation: "INVALID_PRICE_INDEX" };
  }
  const seen = new Set<string>();
  for (const addon of t.bundle_addon_items) {
    const listing = ctx.catalog[addon.listing_id];
    if (!listing || !ctx.anchor.complement_ids.includes(addon.listing_id) || seen.has(addon.listing_id)) {
      return { violation: "INVALID_BUNDLE" };
    }
    seen.add(addon.listing_id);
    if (addon.quantity > listing.inventory) return { violation: "INVENTORY_EXCEEDED" };
    const s = stickerPrice(listing, addon.quantity);
    if (addon.unit_price < s * band.min_pct || addon.unit_price > s * band.max_pct) return { violation: "OFFER_OUT_OF_BAND" };
  }
  if (isProbing([...priorBuyerOffers, t], sticker)) return { violation: "PROBING_DETECTED" };
  return { violation: null };
}

/**
 * Floor probing: an agent binary-searching for the floor sends many offers on
 * identical terms, nudging only the price by tiny steps. Four in a row with
 * every step under 1% of sticker (or exact repeats) trips the detector.
 */
export function isProbing(offers: Terms[], sticker: number, window = 4): boolean {
  if (offers.length < window) return false;
  const recent = offers.slice(-window);
  const shape = (t: Terms) =>
    JSON.stringify([t.quantity, t.net_days, t.upfront_pct, t.commitment_months, t.settlement_rail, t.bundle_addon_items.map((a) => a.listing_id).sort(), t.price_adjustment ?? null]);
  const first = shape(recent[0]!);
  if (!recent.every((t) => shape(t) === first)) return false;
  for (let i = 1; i < recent.length; i++) {
    const step = Math.abs(recent[i]!.unit_price - recent[i - 1]!.unit_price);
    if (step > sticker * 0.01) return false;
  }
  return true;
}
