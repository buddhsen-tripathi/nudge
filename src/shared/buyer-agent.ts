/**
 * Simulated buyer agents for demos and tests. A buyer agent knows only its
 * own private preferences and the public listing; it talks to the seller
 * exclusively through Intent Envelopes. Deterministic by design so the
 * acceptance scenarios are reproducible.
 */
import type { Listing } from "./catalog.ts";
import type { Envelope, Terms } from "./envelope.ts";
import { grossCents, makeEnvelope } from "./envelope.ts";

export interface D2CPreferences {
  kind: "D2C";
  /** Most this buyer will pay for one unit of each item. Items not listed are worth nothing to them. */
  item_values: Record<string, number>;
}

export interface B2BPreferences {
  kind: "B2B";
  /** Most this buyer will pay per unit, in present value at its own cost of money. */
  max_effective_unit: number;
  money_rate: number;
  max_commitment_months: number;
  max_upfront_pct: number;
  /** Whether procurement may sign an index-linked price (sharing input-cost moves) instead of a fixed price. */
  accepts_index_clause?: boolean;
}

export interface BuyerProfile {
  buyer_id: string;
  listing_id: string;
  opening: Terms;
  prefs: D2CPreferences | B2BPreferences;
  /** Share of the buyer's private limit it offers each round, e.g. [0.75, 0.94, 0.98, 1]. */
  concession: number[];
  max_rounds: number;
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

function effectiveDays(t: Terms) {
  return (1 - t.upfront_pct) * t.net_days;
}

function d2cValue(p: D2CPreferences, listingId: string, t: Terms) {
  return (p.item_values[listingId] ?? 0) * t.quantity + t.bundle_addon_items.reduce((s, a) => s + (p.item_values[a.listing_id] ?? 0) * a.quantity, 0);
}

function b2bEffectiveUnit(p: B2BPreferences, t: Terms) {
  return t.unit_price * (1 - p.money_rate * (effectiveDays(t) / 365));
}

export function buyerAccepts(profile: BuyerProfile, t: Terms): boolean {
  const p = profile.prefs;
  if (p.kind === "D2C") return grossCents(t) <= d2cValue(p, profile.listing_id, t);
  return (
    b2bEffectiveUnit(p, t) <= p.max_effective_unit + 0.5 &&
    t.commitment_months <= p.max_commitment_months &&
    t.upfront_pct <= p.max_upfront_pct + 1e-9 &&
    (!t.price_adjustment || p.accepts_index_clause === true)
  );
}

/**
 * The buyer's next envelope, given the seller's latest message (null on the
 * opening round). Returns null when the buyer has nothing to send (deal over).
 */
export function nextBuyerEnvelope(
  profile: BuyerProfile,
  state: BuyerState,
  listing: Listing,
  dealId: string,
  seller: Envelope | null,
): Envelope | null {
  const round = state.round + 1;
  const base = { deal_id: dealId, mode: listing.mode, round_number: round, sender: "BUYER" as const };

  if (!seller) {
    state.round = round;
    state.lastOffer = profile.opening;
    return makeEnvelope({ ...base, action: "OFFER", terms: profile.opening, rationale_code: "BUYER_BUDGET_LIMIT" });
  }
  if (seller.action !== "COUNTER_OFFER" || !seller.terms) return null;

  const counter = seller.terms;
  state.stalled = state.lastSellerTerms && JSON.stringify(state.lastSellerTerms) === JSON.stringify(counter) ? state.stalled + 1 : 0;
  state.lastSellerTerms = counter;

  if (buyerAccepts(profile, counter)) {
    state.round = round;
    return makeEnvelope({ ...base, action: "ACCEPT", terms: counter, rationale_code: "BUYER_ACCEPTS" });
  }
  if (round > profile.max_rounds || state.stalled >= 2) {
    state.round = round;
    return makeEnvelope({ ...base, action: "WALK_AWAY", terms: null, rationale_code: "BUYER_BUDGET_LIMIT" });
  }

  const share = profile.concession[Math.min(round - 1, profile.concession.length - 1)]!;
  const p = profile.prefs;
  let offer: Terms;
  if (p.kind === "D2C") {
    // Adopt the seller's basket, minus add-ons this buyer doesn't value, and price it at a share of its value.
    const addons = counter.bundle_addon_items.filter((a) => (p.item_values[a.listing_id] ?? 0) > 0);
    const shaped: Terms = { ...counter, bundle_addon_items: addons };
    const totalValue = d2cValue(p, profile.listing_id, shaped);
    // Offer a share of what the basket is worth to us, but never more than the seller asked.
    const budget = Math.min(totalValue * share, grossCents(shaped));
    const anchorValue = (p.item_values[profile.listing_id] ?? 0) * counter.quantity;
    // Split the budget across items in proportion to what each is worth to the buyer.
    offer = {
      ...shaped,
      unit_price: Math.max(1, Math.round((budget * anchorValue) / Math.max(1, totalValue) / counter.quantity)),
      bundle_addon_items: addons.map((a) => ({
        ...a,
        unit_price: Math.max(1, Math.round((budget * (p.item_values[a.listing_id] ?? 0)) / Math.max(1, totalValue))),
      })),
    };
  } else {
    // Keep the buyer's preferred credit terms unless the seller says escrow is required by underwriting.
    const forced = seller.rationale_code === "ESCROW_REQUIRED";
    const terms = forced
      ? { net_days: counter.net_days, upfront_pct: counter.upfront_pct, settlement_rail: counter.settlement_rail }
      : { net_days: profile.opening.net_days, upfront_pct: profile.opening.upfront_pct, settlement_rail: profile.opening.settlement_rail };
    const pv = 1 - p.money_rate * (((1 - terms.upfront_pct) * terms.net_days) / 365);
    const ceiling = p.max_effective_unit / pv;
    const commitment_months = Math.min(counter.commitment_months, p.max_commitment_months);
    offer = {
      ...profile.opening,
      ...terms,
      quantity: counter.quantity,
      commitment_months,
      unit_price: Math.round(Math.min(counter.unit_price, profile.opening.unit_price + (ceiling - profile.opening.unit_price) * share)),
    };
    // Take the seller's index clause if procurement allows it; otherwise insist on a fixed price.
    delete offer.price_adjustment;
    if (p.accepts_index_clause && counter.price_adjustment && commitment_months > 0) offer.price_adjustment = counter.price_adjustment;
  }
  // Never go backwards on price for the same basket.
  if (state.lastOffer && JSON.stringify(state.lastOffer.bundle_addon_items.map((a) => a.listing_id)) === JSON.stringify(offer.bundle_addon_items.map((a) => a.listing_id))) {
    if (grossCents(offer) < grossCents(state.lastOffer)) offer = { ...offer, unit_price: state.lastOffer.unit_price, bundle_addon_items: state.lastOffer.bundle_addon_items };
  }
  state.round = round;
  state.lastOffer = offer;
  return makeEnvelope({ ...base, action: "COUNTER_OFFER", terms: offer, rationale_code: "BUYER_BUDGET_LIMIT" });
}

// ---------------------------------------------------------------------------
// Demo buyer profiles
// ---------------------------------------------------------------------------

export const LENA_PROFILE: BuyerProfile = {
  buyer_id: "buyer_lena",
  listing_id: "lst_m2_camera_body",
  opening: {
    unit_price: 750_00, // 25% below asking
    quantity: 1,
    bundle_addon_items: [],
    net_days: 0,
    upfront_pct: 1,
    commitment_months: 0,
    settlement_rail: "INSTANT_WALLET",
  },
  prefs: { kind: "D2C", item_values: { lst_m2_camera_body: 870_00, lst_35mm_prime_lens: 370_00 } },
  concession: [0.75, 0.94, 0.985, 1],
  max_rounds: 6,
};

export const ACME_PROFILE: BuyerProfile = {
  buyer_id: "buyer_acme_robotics",
  listing_id: "lst_edge_gateway_eg200",
  opening: {
    unit_price: 1_058_40, // 10% off the 100+ unit rate card price, on Net-45
    quantity: 120,
    bundle_addon_items: [],
    net_days: 45,
    upfront_pct: 0,
    commitment_months: 0,
    settlement_rail: "SCHEDULED_INVOICE",
  },
  prefs: { kind: "B2B", max_effective_unit: 1_135_00, money_rate: 0.1, max_commitment_months: 12, max_upfront_pct: 1 },
  concession: [0, 0.55, 0.85, 1],
  max_rounds: 5,
};

export const VOLT_PROFILE: BuyerProfile = {
  buyer_id: "buyer_volt_resale",
  listing_id: "lst_edge_gateway_eg200",
  opening: {
    unit_price: 1_140_00, // 5% off, asking for Net-30 open credit
    quantity: 60,
    bundle_addon_items: [],
    net_days: 30,
    upfront_pct: 0,
    commitment_months: 0,
    settlement_rail: "SCHEDULED_INVOICE",
  },
  prefs: { kind: "B2B", max_effective_unit: 1_210_00, money_rate: 0.12, max_commitment_months: 6, max_upfront_pct: 1 },
  concession: [0, 0.6, 0.9, 1],
  max_rounds: 5,
};

/**
 * A long-term frame agreement: a year of committed volume, Net-30. Procurement would like a fixed price
 * but may accept an index-linked one, which is how a seller exposed to memory and freight prices
 * can offer a year without a large risk premium.
 */
export const FRAME_PROFILE: BuyerProfile = {
  buyer_id: "buyer_acme_automation",
  listing_id: "lst_edge_gateway_eg200",
  opening: {
    unit_price: 1_083_00, // 5% off the 250+ unit rate card price, fixed for 12 months
    quantity: 250,
    bundle_addon_items: [],
    net_days: 30,
    upfront_pct: 0,
    commitment_months: 12,
    settlement_rail: "SCHEDULED_INVOICE",
  },
  prefs: { kind: "B2B", max_effective_unit: 1_140_00, money_rate: 0.09, max_commitment_months: 12, max_upfront_pct: 0.5, accepts_index_clause: true },
  concession: [0, 0.5, 0.8, 1],
  max_rounds: 6,
};
