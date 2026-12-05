/**
 * Buyer agent personas. A persona is a procurement agent's private brief (opening ask, budget, terms it
 * will sign) stored with the buyer in the desk database and edited from the owner console. The agent
 * knows only its own brief and the public listing, and talks to the seller exclusively through Intent
 * Envelopes. Deterministic, so simulations are reproducible.
 */
import { z } from "zod";
import type { Listing } from "./catalog.ts";
import type { Envelope, Terms } from "./envelope.ts";
import { makeEnvelope, NetDays } from "./envelope.ts";

const Cents = z.number().int().min(1).max(1_000_000_000);
const Share = z.number().min(0).max(1);

/** Editable brief for one buyer agent. */
export const BuyerAgentConfig = z.object({
  listing_id: z.string(),
  /** Opening ask. */
  quantity: z.number().int().min(1).max(50_000_000),
  unit_price: Cents,
  net_days: NetDays,
  upfront_pct: Share.multipleOf(0.05),
  commitment_months: z.number().int().min(0).max(36),
  /** Most it will pay per unit, in present value at its own cost of money. */
  max_effective_unit: Cents,
  money_rate: z.number().min(0).max(0.5),
  max_commitment_months: z.number().int().min(0).max(36),
  max_upfront_pct: Share,
  /** Procurement may sign an index-linked price instead of a fixed one. */
  accepts_index_clause: z.boolean(),
  /** Share of the gap to its limit it concedes by round, e.g. [0, 0.5, 0.8, 1]. */
  concession: z.array(Share).min(1).max(10),
  max_rounds: z.number().int().min(1).max(10),
  /**
   * Tender behaviour: don't take the first quote under the limit while the seller is still moving.
   * Accept once its own next offer would meet the quote, the seller stops conceding, or rounds run out.
   */
  patient: z.boolean().optional(),
});
export type BuyerAgentConfig = z.infer<typeof BuyerAgentConfig>;

export interface BuyerProfile {
  buyer_id: string;
  config: BuyerAgentConfig;
}

export interface BuyerState {
  round: number;
  lastOffer: Terms | null;
  lastSellerTerms: Terms | null;
  stalled: number;
}

export function newBuyerState(): BuyerState {
  return { round: 0, lastOffer: null, lastSellerTerms: null, stalled: 0 };
}

export function openingTerms(c: BuyerAgentConfig): Terms {
  return {
    unit_price: c.unit_price,
    quantity: c.quantity,
    net_days: c.net_days,
    upfront_pct: c.net_days === 0 ? 1 : c.upfront_pct,
    commitment_months: c.commitment_months,
    settlement_rail: c.net_days === 0 ? "INSTANT_BANK" : "SCHEDULED_INVOICE",
  };
}

function effectiveUnit(c: BuyerAgentConfig, t: Terms) {
  return t.unit_price * (1 - c.money_rate * (((1 - t.upfront_pct) * t.net_days) / 365));
}

export function buyerAccepts(c: BuyerAgentConfig, t: Terms): boolean {
  return (
    effectiveUnit(c, t) <= c.max_effective_unit + 0.5 &&
    t.commitment_months <= c.max_commitment_months &&
    t.upfront_pct <= c.max_upfront_pct + 1e-9 &&
    (!t.price_adjustment || c.accepts_index_clause)
  );
}

/**
 * The buyer's next envelope, given the seller's latest message (null on the opening round). Returns
 * null when the buyer has nothing to send (deal over).
 */
export function nextBuyerEnvelope(profile: BuyerProfile, state: BuyerState, _listing: Listing, dealId: string, seller: Envelope | null): Envelope | null {
  const c = profile.config;
  const opening = openingTerms(c);
  const round = state.round + 1;
  const base = { deal_id: dealId, round_number: round, sender: "BUYER" as const };

  if (!seller) {
    state.round = round;
    state.lastOffer = opening;
    return makeEnvelope({ ...base, action: "OFFER", terms: opening, rationale_code: "BUYER_BUDGET_LIMIT" });
  }
  if (seller.action !== "COUNTER_OFFER" || !seller.terms) return null;

  const counter = seller.terms;
  state.stalled = state.lastSellerTerms && JSON.stringify(state.lastSellerTerms) === JSON.stringify(counter) ? state.stalled + 1 : 0;
  state.lastSellerTerms = counter;

  const share = c.concession[Math.min(round - 1, c.concession.length - 1)]!;
  if (buyerAccepts(c, counter)) {
    const nextBid = opening.unit_price + (c.max_effective_unit - opening.unit_price) * share;
    const settle = !c.patient || state.stalled >= 1 || round >= c.max_rounds || counter.unit_price <= nextBid;
    if (settle) {
      state.round = round;
      return makeEnvelope({ ...base, action: "ACCEPT", terms: counter, rationale_code: "BUYER_ACCEPTS" });
    }
  }
  if (round > c.max_rounds || state.stalled >= 2) {
    state.round = round;
    return makeEnvelope({ ...base, action: "WALK_AWAY", terms: null, rationale_code: "BUYER_BUDGET_LIMIT" });
  }

  // Keep its own credit terms unless underwriting forces prepayment.
  const forced = seller.rationale_code === "PREPAYMENT_REQUIRED";
  const terms = forced
    ? { net_days: counter.net_days, upfront_pct: counter.upfront_pct, settlement_rail: counter.settlement_rail }
    : { net_days: opening.net_days, upfront_pct: opening.upfront_pct, settlement_rail: opening.settlement_rail };
  const pv = 1 - c.money_rate * (((1 - terms.upfront_pct) * terms.net_days) / 365);
  const ceiling = c.max_effective_unit / pv;
  const commitment_months = Math.min(counter.commitment_months, c.max_commitment_months);
  let offer: Terms = {
    ...opening,
    ...terms,
    quantity: counter.quantity,
    commitment_months,
    unit_price: Math.round(Math.min(counter.unit_price, opening.unit_price + (ceiling - opening.unit_price) * share)),
  };
  // Take the seller's index clause if procurement allows it; otherwise insist on a fixed price.
  if (c.accepts_index_clause && counter.price_adjustment && commitment_months > 0) offer.price_adjustment = counter.price_adjustment;
  // Never go backwards on price.
  if (state.lastOffer && offer.unit_price < state.lastOffer.unit_price) offer = { ...offer, unit_price: state.lastOffer.unit_price };
  state.round = round;
  state.lastOffer = offer;
  return makeEnvelope({ ...base, action: "COUNTER_OFFER", terms: offer, rationale_code: "BUYER_BUDGET_LIMIT" });
}
