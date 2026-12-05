/**
 * Strategic Nudge engine: candidate counter-offer generation and ranking.
 *
 * Instead of meeting a lowball halfway on price, the engine enumerates
 * trade-offs the mandate authorizes (bundles, faster settlement, deposits,
 * commitments, volume breaks), keeps only those that clear the Policy Gate
 * and the round's utility bar, and ranks them by how close they land to what
 * the buyer has revealed they want.
 */
import { stickerPrice, TIER_REQUIREMENTS } from "../shared/catalog.ts";
import type { BundleAddon, PriceAdjustment, SellerRationale, SettlementRail, Terms } from "../shared/envelope.ts";
import { NET_DAYS } from "../shared/envelope.ts";
import type { DealContext, Evaluation } from "./economics.ts";
import { authorizedDiscount, baseTarget, buyerCost, earlyPayDiscount, loyaltyDiscount, round4, scarcity } from "./economics.ts";
import type { SellerMandate } from "./mandate.ts";
import { checkTerms } from "./policy-gate.ts";

export type CandidateKind = "BUNDLE" | "EARLY_PAY" | "INDEX" | "PREMIUM" | "REPRICE" | "TERMS" | "COMMITMENT" | "VOLUME" | "PRICE" | "HOLD";

/** Highest premium over sticker the agent will quote for tenure risk or a market move. */
const MAX_PREMIUM = 0.15;
/** An index clause is only worth proposing on an index that moves at least this share of unit cost. */
const MIN_INDEX_WEIGHT = 0.1;

export interface Candidate {
  id: string;
  kind: CandidateKind;
  terms: Terms;
  rationale: SellerRationale;
  evaluation: Evaluation;
  utility: number;
  /** Distance from the buyer's last offer, as a share of the anchor's sticker value. Lower = closer. */
  buyer_gap: number;
  /** Ranking score (lower is better): buyer_gap with the nudge preference applied. */
  score: number;
}

const D2C_SINGLE_STEPS = [0, 0.02, 0.04, 0.05, 0.06, 0.075, 0.08, 0.1];
const D2C_BUNDLE_STEPS = [0, 0.04, 0.06, 0.08, 0.1, 0.12, 0.15];

function scale(price: number, discount: number) {
  return Math.max(1, Math.round(price * (1 - discount)));
}

function d2cCandidates(m: SellerMandate, ctx: DealContext, offer: Terms): Terms[] {
  const out: Terms[] = [];
  const base = { net_days: 0 as const, upfront_pct: 1, commitment_months: 0, settlement_rail: d2cRail(ctx, offer) };
  const anchorSticker = stickerPrice(ctx.anchor, offer.quantity);
  for (const d of D2C_SINGLE_STEPS) {
    if (d > m.d2c.single_max_discount_pct + 1e-9) continue;
    out.push({ ...base, unit_price: scale(anchorSticker, d), quantity: offer.quantity, bundle_addon_items: [] });
  }
  const complements = ctx.anchor.complement_ids.filter((id) => ctx.catalog[id] && m.items[id] && ctx.catalog[id]!.inventory > 0);
  const bundles: string[][] = complements.map((id) => [id]);
  if (complements.length > 1) bundles.push(complements);
  for (const ids of bundles) {
    for (const d of D2C_BUNDLE_STEPS) {
      if (d > m.d2c.bundle_max_discount_pct + 1e-9) continue;
      const addons: BundleAddon[] = ids.map((id) => ({
        listing_id: id,
        quantity: 1,
        unit_price: scale(stickerPrice(ctx.catalog[id]!, 1), d),
      }));
      out.push({ ...base, unit_price: scale(anchorSticker, d), quantity: offer.quantity, bundle_addon_items: addons });
    }
  }
  return out;
}

function d2cRail(ctx: DealContext, offer: Terms): SettlementRail {
  if (offer.settlement_rail !== "SCHEDULED_INVOICE" && ctx.anchor.accepted_rails.includes(offer.settlement_rail)) {
    return offer.settlement_rail;
  }
  return ctx.anchor.accepted_rails.find((r) => r !== "SCHEDULED_INVOICE") ?? "INSTANT_WALLET";
}

/** Index clauses worth proposing: published indices that actually move some of this product's inputs. */
function clauseOptions(m: SellerMandate, ctx: DealContext, offer: Terms, commitment: number): Array<PriceAdjustment | undefined> {
  const out: Array<PriceAdjustment | undefined> = [undefined];
  if (commitment === 0) return out;
  const econ = ctx.economics?.[ctx.anchor._id];
  for (const idx of ctx.anchor.price_indices ?? []) {
    const covered = econ?.components.filter((c) => c.index_id === idx.id).reduce((s, c) => s + c.weight, 0) ?? 0;
    if (covered < MIN_INDEX_WEIGHT) continue;
    for (const pass of m.b2b.index_pass_through_levels) out.push({ index_id: idx.id, pass_through_pct: pass, band_pct: m.b2b.index_band_pct });
  }
  // Mirror the buyer's own clause back if it proposed one.
  if (offer.price_adjustment) out.push(offer.price_adjustment);
  return out;
}

/**
 * When these terms don't work at the sticker price (inputs moved since the rate card was set, or a
 * fixed price over a long term carries input risk), the lowest whole-cent price above sticker that
 * clears the gate and the seller's base utility bar. Utility rises with price, so bisection is exact.
 * Null when sticker already works or nothing up to `to` does.
 */
function costJustifiedPrice(m: SellerMandate, ctx: DealContext, base: Terms, sticker: number, to: number): number | null {
  const target = baseTarget(m, ctx);
  const ok = (p: number) => {
    const v = checkTerms(m, ctx, { ...base, unit_price: p });
    return v.pass && v.evaluation.utility.total >= target;
  };
  if (ok(sticker) || !ok(to)) return null;
  let lo = sticker;
  let hi = to;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

function b2bCandidates(m: SellerMandate, ctx: DealContext, offer: Terms): Terms[] {
  const out: Terms[] = [];
  const req = TIER_REQUIREMENTS[ctx.tier];
  const quantities = new Set([offer.quantity]);
  // Volume nudge: if the next rate-card break is within reach, propose it.
  for (const tier of ctx.anchor.rate_card) {
    if (tier.min_qty > offer.quantity && tier.min_qty <= offer.quantity * 1.3 && tier.min_qty <= ctx.anchor.inventory) {
      quantities.add(tier.min_qty);
    }
  }
  // Shared capacity: if the order no longer fits this quarter, propose what does.
  const capacity = m.b2b.capacity_per_quarter[ctx.anchor._id];
  if (capacity && !scarcity(m, ctx, offer.quantity).ok) {
    const room = capacity - (ctx.exposure?.listing_committed_units ?? 0);
    quantities.delete(offer.quantity);
    if (room >= 1) quantities.add(room);
  }
  for (const quantity of quantities) {
    if (!scarcity(m, ctx, quantity).ok) continue;
    const sticker = stickerPrice(ctx.anchor, quantity);
    const ceiling = Math.floor(sticker * Math.min(1 + MAX_PREMIUM, ctx.anchor.offer_band.max_pct));
    for (const net_days of NET_DAYS) {
      if (net_days > req.max_net_days || net_days > m.b2b.standard_net_days) continue;
      for (const upfront_pct of m.b2b.upfront_levels) {
        if (upfront_pct + 1e-9 < req.min_upfront_pct) continue;
        if ((upfront_pct === 1) !== (net_days === 0)) continue;
        for (const commitment_months of m.b2b.commitment_levels) {
          for (const price_adjustment of clauseOptions(m, ctx, offer, commitment_months)) {
            const settlement_rail: SettlementRail = net_days === 0 ? "INSTANT_BANK" : "SCHEDULED_INVOICE";
            const base: Terms = { unit_price: sticker, quantity, bundle_addon_items: [], net_days, upfront_pct, commitment_months, settlement_rail };
            if (price_adjustment) base.price_adjustment = price_adjustment;
            const allowed = authorizedDiscount(m, ctx, base);
            for (const d of new Set([0, allowed, allowed / 2])) {
              // Round the price up to the cent so the discount never exceeds what is authorized.
              out.push({ ...base, unit_price: Math.ceil(sticker * (1 - d)) });
            }
            // Fixed price over a long term, or inputs that moved since the rate card was set: quote what it takes.
            const repriced = costJustifiedPrice(m, ctx, base, sticker, ceiling);
            if (repriced !== null) out.push({ ...base, unit_price: repriced });
          }
        }
      }
    }
  }
  return out;
}

/** What the buyer kept refusing in earlier rounds (see engine `resistedLevers`). */
export interface ResistedLevers {
  /** Highest deposit share the buyer has offered after being asked for more. */
  upfront: number | null;
  /** Commitment length the buyer went back to after the seller proposed another. */
  commitment: number | null;
  /** The buyer stripped an index clause the seller proposed. */
  index_clause: boolean;
}

/** Ranking penalty for leaning on a lever the buyer already refused. */
const RESISTED_PENALTY = 0.015;

/** Why the buyer's own terms can't stand, which decides how a counter is explained. */
export interface OfferPressure {
  /** The buyer's terms break its tier's credit requirements. */
  tierForced: boolean;
  creditForced: boolean;
  capacityForced: boolean;
  loyalty: boolean;
}

export function classify(m: SellerMandate, ctx: DealContext, offer: Terms, t: Terms, p: OfferPressure): { kind: CandidateKind; rationale: SellerRationale } {
  if (t.bundle_addon_items.length > 0) return { kind: "BUNDLE", rationale: "BUNDLE_NUDGE" };
  const sticker = stickerPrice(ctx.anchor, t.quantity);
  const discounted = t.unit_price < sticker;
  const effDays = (1 - t.upfront_pct) * t.net_days;
  const offerEffDays = (1 - offer.upfront_pct) * offer.net_days;
  if (p.capacityForced && t.quantity < offer.quantity) return { kind: "VOLUME", rationale: "CAPACITY_CONSTRAINED" };
  if (t.price_adjustment && t.price_adjustment.index_id !== offer.price_adjustment?.index_id) return { kind: "INDEX", rationale: "INDEX_LINKED_PRICING" };
  if (ctx.mode === "B2B" && discounted && effDays < offerEffDays && earlyPayDiscount(m, ctx, t) > 0) return { kind: "EARLY_PAY", rationale: "EARLY_PAY_INCENTIVE" };
  if (p.tierForced) return { kind: "TERMS", rationale: "ESCROW_REQUIRED" };
  if (p.creditForced && t.upfront_pct > offer.upfront_pct) return { kind: "TERMS", rationale: "CREDIT_LIMIT" };
  if (t.unit_price > sticker) {
    return t.commitment_months > 0 && !t.price_adjustment ? { kind: "PREMIUM", rationale: "TENURE_RISK_PREMIUM" } : { kind: "REPRICE", rationale: "MARKET_REPRICE" };
  }
  if (t.quantity > offer.quantity) return { kind: "VOLUME", rationale: "VOLUME_COMMITMENT" };
  if (t.commitment_months > offer.commitment_months) return { kind: "COMMITMENT", rationale: "VOLUME_COMMITMENT" };
  if (discounted) return { kind: "PRICE", rationale: p.loyalty ? "RELATIONSHIP_PRICING" : "PRICE_CONCESSION" };
  if (t.net_days !== offer.net_days || t.upfront_pct !== offer.upfront_pct) return { kind: "TERMS", rationale: "TERMS_ADJUSTMENT" };
  return { kind: "HOLD", rationale: "MARGIN_FLOOR_BOUND" };
}

export interface NudgeResult {
  candidates: Candidate[];
  considered: number;
  rejected_by_gate: number;
  below_target: number;
}

/**
 * Generate, gate and rank counter-offers. Every returned candidate has
 * already passed the Policy Gate and clears `target` utility.
 */
export function generateCounters(
  m: SellerMandate,
  ctx: DealContext,
  offer: Terms,
  target: number,
  opts: {
    limit?: number;
    declinedAddons?: Set<string>;
    resisted?: ResistedLevers;
    /**
     * Utility bar for counters that keep the contract term the buyer asked for. A buyer requesting a
     * 12-month frame agreement should hear what 12 months costs (index-linked, or fixed at a premium),
     * not only spot quotes that happen to clear an ambitious early-round bar.
     */
    structureTarget?: number;
  } = {},
): NudgeResult {
  const limit = opts.limit ?? 6;
  const declined = opts.declinedAddons ?? new Set<string>();
  let raw = ctx.mode === "D2C" ? d2cCandidates(m, ctx, offer) : b2bCandidates(m, ctx, offer);
  // Revealed preference: once a buyer strips an add-on we proposed, stop pushing it.
  if (declined.size > 0) raw = raw.filter((t) => t.bundle_addon_items.every((a) => !declined.has(a.listing_id)));
  const offerGate = checkTerms(m, ctx, offer);
  const pressure: OfferPressure = {
    tierForced: offerGate.breaches.includes("TERMS_TIER_BREACH"),
    creditForced: offerGate.breaches.includes("CREDIT_LIMIT_BREACH"),
    capacityForced: offerGate.breaches.includes("CAPACITY_BREACH"),
    loyalty: loyaltyDiscount(m, ctx) > 0,
  };
  const offerCost = buyerCost(ctx, offer, offer.commitment_months);
  const resisted = opts.resisted;
  const anchorValue = stickerPrice(ctx.anchor, offer.quantity) * offer.quantity;
  const offerDiscount = 1 - offer.unit_price / stickerPrice(ctx.anchor, offer.quantity);
  const lowball = offerDiscount > 0.15;

  let rejected = 0;
  let below = 0;
  const seen = new Set<string>();
  const valid: Candidate[] = [];
  for (const terms of raw) {
    const key = JSON.stringify(terms);
    if (seen.has(key)) continue;
    seen.add(key);
    const verdict = checkTerms(m, ctx, terms);
    if (!verdict.pass) {
      rejected++;
      continue;
    }
    const keepsTerm = offer.commitment_months > 0 && terms.commitment_months === offer.commitment_months;
    const bar = keepsTerm && opts.structureTarget !== undefined ? Math.min(target, opts.structureTarget) : target;
    if (verdict.evaluation.utility.total < bar) {
      below++;
      continue;
    }
    const { kind, rationale } = classify(m, ctx, offer, terms, pressure);
    const gap = (buyerCost(ctx, terms, offer.commitment_months) - offerCost) / anchorValue;
    // Nudge preference: favour trade-offs over plain price cuts, especially against a lowball.
    let score = gap;
    if (kind === "BUNDLE" || kind === "EARLY_PAY" || kind === "VOLUME" || kind === "INDEX") score -= 0.01;
    if (kind === "PRICE" && lowball) score += 0.02;
    // Revealed preference: don't keep pushing what the buyer already refused (tier-forced deposits excepted).
    if (resisted && !pressure.tierForced && !pressure.creditForced) {
      if (resisted.upfront !== null && terms.upfront_pct > resisted.upfront + 1e-9) score += RESISTED_PENALTY;
      if (resisted.commitment !== null && terms.commitment_months !== resisted.commitment) score += RESISTED_PENALTY;
      if (resisted.index_clause && terms.price_adjustment) score += RESISTED_PENALTY;
    }
    valid.push({
      id: "",
      kind,
      terms,
      rationale,
      evaluation: verdict.evaluation,
      utility: verdict.evaluation.utility.total,
      buyer_gap: round4(gap),
      score: round4(score),
    });
  }
  valid.sort((a, b) => a.score - b.score || b.utility - a.utility);
  // Keep the shortlist diverse: the best candidate of each kind first, then the rest.
  const shortlist: Candidate[] = [];
  const kinds = new Set<CandidateKind>();
  for (const c of valid) {
    if (!kinds.has(c.kind)) {
      kinds.add(c.kind);
      shortlist.push(c);
    }
  }
  for (const c of valid) {
    if (shortlist.length >= limit) break;
    if (!shortlist.includes(c)) shortlist.push(c);
  }
  shortlist.sort((a, b) => a.score - b.score || b.utility - a.utility);
  const candidates = shortlist.slice(0, limit).map((c, i) => ({ ...c, id: `c${i + 1}` }));
  return { candidates, considered: seen.size, rejected_by_gate: rejected, below_target: below };
}
