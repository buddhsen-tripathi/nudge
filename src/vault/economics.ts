/**
 * Deterministic deal economics and the Seller Utility Score.
 *
 * Pure functions, no I/O, no model calls: the same inputs always give the
 * same score. Every number here is computed from the private mandate, so the
 * results stay inside the vault except for the owner-facing audit summary
 * (see `publicEvaluation`), which carries scores and booleans, never floors.
 */
import type { Listing, Tier } from "../shared/catalog.ts";
import { stickerPrice } from "../shared/catalog.ts";
import type { Mode, Terms } from "../shared/envelope.ts";
import type { Exposure, Relationship } from "../shared/vault-api.ts";
import type { SellerMandate } from "./mandate.ts";
import type { ResolvedEconomics } from "./market.ts";
import { resolveItem } from "./market.ts";

export interface DealContext {
  mode: Mode;
  anchor: Listing;
  /** Anchor and its complements, by id (public catalog data). */
  catalog: Record<string, Listing>;
  days_listed: number;
  tier: Tier;
  /** Market-resolved private economics by listing id. Absent: the mandate's static numbers. */
  economics?: Record<string, ResolvedEconomics>;
  /** Desk-verified relationship tenure and quarterly history with this buyer and its group. */
  relationship?: Relationship;
  /** Credit and capacity already drawn by other deals in the network. */
  exposure?: Exposure;
}

/** Private economics of one listing in this deal: market-resolved if available, else static. */
export function econOf(m: SellerMandate, ctx: DealContext, id: string): ResolvedEconomics | null {
  const resolved = ctx.economics?.[id];
  if (resolved) return resolved;
  const item = m.items[id];
  return item ? resolveItem({ floor: item.floor, unit_cost: item.unit_cost }, null) : null;
}

/** Perceived value of a complementary add-on to a buyer, as a share of its sticker price. */
export const ADDON_PERCEIVED_VALUE = 0.9;
/** Days of open credit that count as "slowest" cash for the time-to-cash score. */
const SLOWEST_CASH_DAYS = 45;

export interface UtilityBreakdown {
  total: number;
  margin: number;
  cash: number;
  volume: number;
  weights: { margin: number; cash: number; volume: number };
}

export interface Evaluation {
  gross: number;
  sticker_gross: number;
  rail_fees: number;
  capital_cost: number;
  net_payout: number;
  cost: number;
  contribution: number;
  margin_pct: number;
  effective_days: number;
  /** Combined discount vs the public sticker price of the whole basket. */
  discount_pct: number;
  /** Discount on the anchor item alone. */
  anchor_discount_pct: number;
  floor_ok: boolean;
  margin_ok: boolean;
  min_margin_pct: number;
  /** Premium on the anchor's input cost for carrying a fixed price over the commitment. */
  tenure_risk_pct: number;
  /** Premium on cost for drawing on scarce quarterly capacity. */
  scarcity_pct: number;
  capacity_utilization: number | null;
  capacity_ok: boolean;
  credit_ok: boolean;
  utility: UtilityBreakdown;
}

export const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
export const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

export function capitalRate(m: SellerMandate, mode: Mode): number {
  if (mode === "D2C") return 0;
  return m.b2b.liquidity_mode === "RUNWAY" ? m.b2b.capital_rate_annual : m.b2b.baseline_capital_rate;
}

export function decayRelief(m: SellerMandate, ctx: DealContext): { margin: number; utility: number } {
  if (ctx.mode !== "D2C") return { margin: 0, utility: 0 };
  let margin = 0;
  let utility = 0;
  for (const rule of m.d2c.decay) {
    if (ctx.days_listed >= rule.after_days) {
      margin = Math.max(margin, rule.margin_relax);
      utility = Math.max(utility, rule.utility_relax);
    }
  }
  return { margin, utility };
}

export function utilityWeights(m: SellerMandate, mode: Mode) {
  if (mode === "B2B" && m.b2b.liquidity_mode === "RUNWAY") return { margin: 0.45, cash: 0.4, volume: 0.15 };
  return { margin: 0.7, cash: 0.1, volume: 0.2 };
}

interface Line {
  listing_id: string;
  quantity: number;
  unit_price: number;
}

export function basketLines(ctx: DealContext, t: Terms): Line[] {
  return [
    { listing_id: ctx.anchor._id, quantity: t.quantity, unit_price: t.unit_price },
    ...t.bundle_addon_items.map((a) => ({ listing_id: a.listing_id, quantity: a.quantity, unit_price: a.unit_price })),
  ];
}

/** Share of each unit's price the seller keeps after rail fees and the cost of waiting for the money. */
export function netFactor(m: SellerMandate, ctx: DealContext, t: Terms): number {
  const fee = m.rail_fee_pct[t.settlement_rail];
  const r = capitalRate(m, ctx.mode);
  return 1 - fee - (1 - t.upfront_pct) * r * (t.net_days / 365);
}

/**
 * Input-cost risk the seller carries by fixing the price for `commitment_months`, as a share of
 * unit cost. Per bill-of-materials line: a one-sided `z`-sigma move over the term plus half the
 * current upward drift (deliveries are spread across the term). An index clause on the index a
 * line moves with passes `pass_through_pct` of that move to the buyer; moves inside the clause's
 * dead band stay with the seller.
 */
export function tenureRisk(m: SellerMandate, econ: ResolvedEconomics | null, t: Pick<Terms, "commitment_months" | "price_adjustment">): number {
  if (!econ || t.commitment_months <= 0 || econ.components.length === 0) return 0;
  const years = t.commitment_months / 12;
  const clause = t.price_adjustment;
  let risk = 0;
  for (const c of econ.components) {
    const move = m.b2b.tenure_risk_z * c.vol * Math.sqrt(years) + (c.trend * years) / 2;
    const pass = clause && c.index_id === clause.index_id ? clause.pass_through_pct : 0;
    risk += c.weight * ((1 - pass) * move + pass * Math.min(clause?.band_pct ?? 0, move));
  }
  return risk;
}

/** Shared quarterly capacity: utilization after this order and the scarcity premium it triggers. */
export function scarcity(m: SellerMandate, ctx: DealContext, quantity: number): { utilization: number | null; premium: number; ok: boolean } {
  const capacity = ctx.mode === "B2B" ? m.b2b.capacity_per_quarter[ctx.anchor._id] : undefined;
  if (!capacity) return { utilization: null, premium: 0, ok: true };
  const utilization = ((ctx.exposure?.listing_committed_units ?? 0) + quantity) / capacity;
  const th = m.b2b.scarcity_threshold;
  const premium = utilization <= th ? 0 : m.b2b.scarcity_premium_max * clamp((utilization - th) / Math.max(1e-9, 1 - th)) ** 2;
  return { utilization: round4(utilization), premium, ok: utilization <= 1 + 1e-9 };
}

/** Group credit: open invoices across the buyer's corporate group plus this deal's credit portion. */
export function creditOk(m: SellerMandate, ctx: DealContext, t: Terms, gross: number): boolean {
  if (ctx.mode !== "B2B" || t.net_days === 0) return true;
  const needed = gross * (1 - t.upfront_pct);
  return needed <= 0 || (ctx.exposure?.group_open_credit ?? 0) + needed <= m.b2b.group_credit_limit;
}

/** Relationship pricing: flexibility earned by whole years of clean trading with this seller. */
export function loyaltyDiscount(m: SellerMandate, ctx: DealContext): number {
  const r = ctx.relationship;
  if (ctx.mode !== "B2B" || !r || ctx.tier !== "A" || r.late_rate > m.b2b.loyalty_max_late_rate) return 0;
  return Math.min(m.b2b.loyalty_discount_max, Math.floor(r.tenure_months / 12) * m.b2b.loyalty_discount_per_year);
}

export function evaluate(m: SellerMandate, ctx: DealContext, t: Terms): Evaluation {
  const lines = basketLines(ctx, t);
  const fee = m.rail_fee_pct[t.settlement_rail];
  const r = capitalRate(m, ctx.mode);
  const factor = netFactor(m, ctx, t);
  const anchorEcon = econOf(m, ctx, ctx.anchor._id);
  const tenure = ctx.mode === "B2B" ? tenureRisk(m, anchorEcon, t) : 0;
  const scarce = scarcity(m, ctx, t.quantity);

  let gross = 0;
  let stickerGross = 0;
  let cost = 0;
  let refContribution = 0;
  let floorOk = true;
  for (const line of lines) {
    const listing = ctx.catalog[line.listing_id];
    const econ = econOf(m, ctx, line.listing_id);
    if (!listing || !econ) {
      floorOk = false;
      continue;
    }
    const sticker = stickerPrice(listing, line.quantity);
    // Risk and scarcity raise the effective cost of the anchor line, and its walk-away floor by the same dollars.
    const uplift = line.listing_id === ctx.anchor._id ? tenure + scarce.premium : 0;
    const unitCost = econ.unit_cost * (1 + uplift);
    const floor = econ.floor + econ.unit_cost * uplift;
    gross += line.unit_price * line.quantity;
    stickerGross += sticker * line.quantity;
    cost += unitCost * line.quantity;
    // Margin is scored against the margin the owner planned for at sticker price and planning cost.
    refContribution += (sticker - econ.base_unit_cost) * line.quantity;
    // Hard floor: every unit, after fees and cost of capital, must net at least the floor.
    if (line.unit_price * factor < floor) floorOk = false;
  }
  cost = Math.round(cost);

  const railFees = gross * fee;
  const capitalCost = gross * (1 - t.upfront_pct) * r * (t.net_days / 365);
  const netPayout = gross - railFees - capitalCost;
  const contribution = netPayout - cost;
  const marginPct = gross > 0 ? contribution / gross : 0;
  const relief = decayRelief(m, ctx);
  const minMargin = Math.max(0, m.min_margin_pct - relief.margin);
  const effectiveDays = (1 - t.upfront_pct) * t.net_days;

  const anchorSticker = stickerPrice(ctx.anchor, t.quantity);
  const weights = utilityWeights(m, ctx.mode);
  const marginScore = refContribution > 0 ? clamp(contribution / refContribution) : 0;
  const cashScore = clamp(1 - effectiveDays / SLOWEST_CASH_DAYS);
  const volumeScore =
    ctx.mode === "D2C"
      ? clamp(gross / (anchorSticker * t.quantity * 1.6))
      : 0.6 * clamp(t.quantity / m.b2b.volume_target) + 0.4 * clamp(t.commitment_months / 12);
  const total = weights.margin * marginScore + weights.cash * cashScore + weights.volume * volumeScore;

  return {
    gross,
    sticker_gross: stickerGross,
    rail_fees: Math.round(railFees),
    capital_cost: Math.round(capitalCost),
    net_payout: Math.round(netPayout),
    cost,
    contribution: Math.round(contribution),
    margin_pct: round4(marginPct),
    effective_days: round4(effectiveDays),
    discount_pct: stickerGross > 0 ? round4(1 - gross / stickerGross) : 0,
    anchor_discount_pct: round4(1 - t.unit_price / anchorSticker),
    floor_ok: floorOk,
    margin_ok: marginPct >= minMargin - 1e-9,
    min_margin_pct: round4(minMargin),
    tenure_risk_pct: round4(tenure),
    scarcity_pct: round4(scarce.premium),
    capacity_utilization: scarce.utilization,
    capacity_ok: scarce.ok,
    credit_ok: creditOk(m, ctx, t, gross),
    utility: {
      total: round4(total),
      margin: round4(marginScore),
      cash: round4(cashScore),
      volume: round4(volumeScore),
      weights,
    },
  };
}

/** Early-pay discount the mandate authorizes for these payment terms (0 outside Runway mode), capped at D_max. */
export function earlyPayDiscount(m: SellerMandate, ctx: DealContext, t: Pick<Terms, "net_days" | "upfront_pct">): number {
  if (ctx.mode !== "B2B" || m.b2b.liquidity_mode !== "RUNWAY") return 0;
  const effectiveDays = (1 - t.upfront_pct) * t.net_days;
  const daysPulledIn = Math.max(0, m.b2b.standard_net_days - effectiveDays);
  return Math.min(m.b2b.max_early_pay_discount_pct, m.b2b.capital_rate_annual * (daysPulledIn / 365));
}

/**
 * Largest discount off the sticker price the mandate authorizes for these terms: early pay (Runway
 * mode, capped at D_max) plus relationship-tenure pricing.
 *
 * An index clause earns no discount below sticker: what it saves the buyer is the tenure premium a
 * fixed price over the same term would carry (see `tenureRisk`), not a cut to the spot price.
 */
export function authorizedDiscount(m: SellerMandate, ctx: DealContext, t: Pick<Terms, "net_days" | "upfront_pct">): number {
  if (ctx.mode !== "B2B") return 0;
  return earlyPayDiscount(m, ctx, t) + loyaltyDiscount(m, ctx);
}

/** Seller's utility bar for a given round: start ambitious, converge to the mandate target. */
export function roundTarget(m: SellerMandate, ctx: DealContext, round: number): number {
  const premium = round <= 1 ? 0.1 : round === 2 ? 0.05 : round === 3 ? 0.02 : 0;
  return round4(m.target_utility - decayRelief(m, ctx).utility + premium);
}

export function baseTarget(m: SellerMandate, ctx: DealContext): number {
  return round4(m.target_utility - decayRelief(m, ctx).utility);
}

/**
 * Buyer-side cost of a term sheet, as the buyer agent likely sees it: price,
 * minus what complements are worth to them, minus the float they keep by
 * paying later, plus the cost of being locked in. Used to rank counters by how
 * close they land to the buyer's revealed preference.
 */
export function buyerCost(ctx: DealContext, t: Terms, preferredCommitment = 0): number {
  const gross = t.unit_price * t.quantity + t.bundle_addon_items.reduce((s, a) => s + a.unit_price * a.quantity, 0);
  const addonValue = t.bundle_addon_items.reduce((s, a) => {
    const l = ctx.catalog[a.listing_id];
    return s + (l ? stickerPrice(l, a.quantity) * a.quantity * ADDON_PERCEIVED_VALUE : 0);
  }, 0);
  const floatValue = gross * (1 - t.upfront_pct) * 0.1 * (t.net_days / 365);
  // Lock-in costs the buyer beyond the term it wants; a buyer that asked for a term (supply security) loses value below it.
  const lockIn = gross * (0.0015 * Math.max(0, t.commitment_months - preferredCommitment) + 0.001 * Math.max(0, preferredCommitment - t.commitment_months));
  // An index clause hands the buyer price risk on the inputs it covers (valued at a one-sigma move, half-weighted).
  let indexRisk = 0;
  const econ = ctx.economics?.[ctx.anchor._id];
  if (t.price_adjustment && econ && t.commitment_months > 0) {
    const years = t.commitment_months / 12;
    const covered = econ.components.filter((c) => c.index_id === t.price_adjustment!.index_id);
    const costShare = econ.unit_cost / t.unit_price;
    indexRisk = t.unit_price * t.quantity * t.price_adjustment.pass_through_pct * costShare * covered.reduce((s, c) => s + c.weight * (c.vol * Math.sqrt(years) + (c.trend * years) / 2), 0) * 0.5;
  }
  return gross - addonValue - floatValue + lockIn + indexRisk;
}

/** The subset of an evaluation that is safe to store in the owner's audit log. No floors, no costs. */
export function publicEvaluation(e: Evaluation) {
  return {
    utility: e.utility,
    discount_pct: e.discount_pct,
    effective_days: e.effective_days,
    floor_ok: e.floor_ok,
    margin_ok: e.margin_ok,
    credit_ok: e.credit_ok,
    capacity_ok: e.capacity_ok,
  };
}
