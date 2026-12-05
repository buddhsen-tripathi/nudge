/**
 * Typed Intent Envelope protocol (nudge/1).
 *
 * This is the ONLY shape a buyer agent can send to a seller. There is no
 * free-text field anywhere in the envelope: every value is a bounded number,
 * an identifier matching a strict pattern, or a member of a closed enum. A
 * prompt-injection payload therefore has nowhere to live, and unknown keys
 * are rejected outright (`.strict()`).
 *
 * Money is always integer minor units (cents) to keep arithmetic exact.
 */
import { z } from "zod";

export const PROTOCOL_VERSION = "nudge/1" as const;

export const ACTIONS = ["OFFER", "COUNTER_OFFER", "ACCEPT", "REJECT", "WALK_AWAY"] as const;
export const Action = z.enum(ACTIONS);
export type Action = z.infer<typeof Action>;

export const MODES = ["D2C", "B2B"] as const;
export const Mode = z.enum(MODES);
export type Mode = z.infer<typeof Mode>;

export const SETTLEMENT_RAILS = ["INSTANT_WALLET", "INSTANT_BANK", "SCHEDULED_INVOICE"] as const;
export const SettlementRail = z.enum(SETTLEMENT_RAILS);
export type SettlementRail = z.infer<typeof SettlementRail>;

export const NET_DAYS = [0, 15, 30, 45] as const;
export const NetDays = z.union([z.literal(0), z.literal(15), z.literal(30), z.literal(45)]);
export type NetDays = z.infer<typeof NetDays>;

/**
 * Rationale codes are strictly enumerated. Seller codes explain a counter in
 * machine terms without revealing private mandate values; buyer codes let a
 * buyer agent signal intent without free text.
 */
export const SELLER_RATIONALES = [
  "BUNDLE_NUDGE",
  "EARLY_PAY_INCENTIVE",
  "VOLUME_COMMITMENT",
  "TERMS_ADJUSTMENT",
  "PRICE_CONCESSION",
  "MARGIN_FLOOR_BOUND",
  "ESCROW_REQUIRED",
  "TERMS_ACCEPTABLE",
  "MANDATE_VIOLATION",
  "NEGOTIATION_EXHAUSTED",
  // B2B v2: long-dated contracts priced against partner and market inputs.
  "INDEX_LINKED_PRICING",
  "TENURE_RISK_PREMIUM",
  "MARKET_REPRICE",
  "RELATIONSHIP_PRICING",
  "CREDIT_LIMIT",
  "CAPACITY_CONSTRAINED",
] as const;
export const BUYER_RATIONALES = ["BUYER_BUDGET_LIMIT", "BUYER_TERMS_PREFERENCE", "BUYER_ACCEPTS"] as const;
export const RationaleCode = z.enum([...SELLER_RATIONALES, ...BUYER_RATIONALES]);
export type RationaleCode = z.infer<typeof RationaleCode>;
export type SellerRationale = (typeof SELLER_RATIONALES)[number];

const Id = z.string().regex(/^[a-z][a-z0-9_]{2,63}$/, "identifier must be lowercase snake_case");
const DealId = z.string().regex(/^deal_[a-z0-9]{8,40}$/, "deal_id must look like deal_<id>");
const Cents = z.number().int().min(1).max(1_000_000_000);

export const BundleAddon = z
  .object({
    listing_id: Id,
    quantity: z.number().int().min(1).max(10_000),
    unit_price: Cents,
  })
  .strict();
export type BundleAddon = z.infer<typeof BundleAddon>;

/**
 * Index-linked price adjustment clause (B2B). Over the contract term, the unit price moves by
 * `pass_through_pct` of the index's change since signing, outside a dead band of `band_pct`.
 * The index must be one the listing publishes in `price_indices`.
 */
export const PriceAdjustment = z
  .object({
    index_id: Id,
    pass_through_pct: z.number().min(0.05).max(1).multipleOf(0.05),
    band_pct: z.number().min(0).max(0.2).multipleOf(0.005),
  })
  .strict();
export type PriceAdjustment = z.infer<typeof PriceAdjustment>;

/** Commercial terms carried by OFFER / COUNTER_OFFER / ACCEPT. */
export const Terms = z
  .object({
    unit_price: Cents,
    quantity: z.number().int().min(1).max(100_000),
    bundle_addon_items: z.array(BundleAddon).max(5).default([]),
    net_days: NetDays,
    upfront_pct: z.number().min(0).max(1).multipleOf(0.05),
    commitment_months: z.number().int().min(0).max(36),
    settlement_rail: SettlementRail,
    /** Optional index clause; without one, the price is fixed for the whole commitment. */
    price_adjustment: PriceAdjustment.optional(),
  })
  .strict();
export type Terms = z.infer<typeof Terms>;

export const Envelope = z
  .object({
    protocol: z.literal(PROTOCOL_VERSION),
    envelope_id: z.string().uuid(),
    deal_id: DealId,
    mode: Mode,
    round_number: z.number().int().min(1).max(50),
    sender: z.enum(["BUYER", "SELLER"]),
    action: Action,
    terms: Terms.nullable(),
    rationale_code: RationaleCode.nullable(),
    issued_at: z.string().datetime(),
    /** Seller counters only: the quote is binding until then; later acceptance is re-priced at the market. */
    valid_until: z.string().datetime().optional(),
  })
  .strict()
  .superRefine((env, ctx) => {
    const needsTerms = env.action === "OFFER" || env.action === "COUNTER_OFFER" || env.action === "ACCEPT";
    if (needsTerms && env.terms === null) {
      ctx.addIssue({ code: "custom", path: ["terms"], message: `${env.action} requires terms` });
    }
    if (!needsTerms && env.terms !== null) {
      ctx.addIssue({ code: "custom", path: ["terms"], message: `${env.action} must not carry terms` });
    }
    if (env.valid_until !== undefined && !(env.sender === "SELLER" && env.action === "COUNTER_OFFER")) {
      ctx.addIssue({ code: "custom", path: ["valid_until"], message: "only seller counters carry a validity" });
    }
    if (env.rationale_code) {
      const sellerCode = (SELLER_RATIONALES as readonly string[]).includes(env.rationale_code);
      if (env.sender === "BUYER" && sellerCode) {
        ctx.addIssue({ code: "custom", path: ["rationale_code"], message: "seller-only rationale code" });
      }
      if (env.sender === "SELLER" && !sellerCode) {
        ctx.addIssue({ code: "custom", path: ["rationale_code"], message: "buyer-only rationale code" });
      }
    }
  });
export type Envelope = z.infer<typeof Envelope>;

/** Buyer agents may only send these actions; COUNTER_OFFER is accepted as an alias of OFFER after round 1. */
export const BUYER_ACTIONS: readonly Action[] = ["OFFER", "COUNTER_OFFER", "ACCEPT", "REJECT", "WALK_AWAY"];

export function makeEnvelope(fields: Omit<Envelope, "protocol" | "envelope_id" | "issued_at">, issuedAt: Date = new Date()): Envelope {
  return Envelope.parse({
    protocol: PROTOCOL_VERSION,
    envelope_id: crypto.randomUUID(),
    issued_at: issuedAt.toISOString(),
    ...fields,
  });
}

/** Two term sheets are identical (used to verify a buyer ACCEPT matches the seller's last counter). */
export function termsEqual(a: Terms, b: Terms): boolean {
  if (
    a.unit_price !== b.unit_price ||
    a.quantity !== b.quantity ||
    a.net_days !== b.net_days ||
    Math.abs(a.upfront_pct - b.upfront_pct) > 1e-9 ||
    a.commitment_months !== b.commitment_months ||
    a.settlement_rail !== b.settlement_rail ||
    !clauseEqual(a.price_adjustment, b.price_adjustment) ||
    a.bundle_addon_items.length !== b.bundle_addon_items.length
  ) {
    return false;
  }
  const key = (x: BundleAddon) => `${x.listing_id}:${x.quantity}:${x.unit_price}`;
  const as = a.bundle_addon_items.map(key).sort();
  const bs = b.bundle_addon_items.map(key).sort();
  return as.every((v, i) => v === bs[i]);
}

function clauseEqual(a: PriceAdjustment | undefined, b: PriceAdjustment | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.index_id === b.index_id && Math.abs(a.pass_through_pct - b.pass_through_pct) < 1e-9 && Math.abs(a.band_pct - b.band_pct) < 1e-9;
}

export function grossCents(t: Terms): number {
  return t.unit_price * t.quantity + t.bundle_addon_items.reduce((s, x) => s + x.unit_price * x.quantity, 0);
}
