/**
 * Contract between the desk (Cloudflare Worker) and a seller vault (Archil
 * sandbox). The desk sends public context; the vault answers with an
 * envelope and an owner-audit summary. No mandate value crosses this line.
 */
import { z } from "zod";
import { BuyerStats, Listing, Tier } from "./catalog.ts";
import { Envelope, Terms } from "./envelope.ts";

/** One calendar quarter of a buyer's verified order history with this seller (desk-computed). */
export const QuarterStat = z.object({
  quarter: z.string().regex(/^\d{4}-Q[1-4]$/),
  orders: z.number().int().min(0),
  units: z.number().int().min(0),
  gross: z.number().int().min(0),
  late: z.number().int().min(0),
  disputes: z.number().int().min(0),
});
export type QuarterStat = z.infer<typeof QuarterStat>;

/**
 * Relationship tenure: how long and how well this buyer (and its corporate group) has traded with
 * the seller. Computed by the desk from verified outcomes, never from anything the buyer says.
 */
export const Relationship = z.object({
  group_id: z.string().nullable(),
  group_name: z.string().nullable(),
  first_order_at: z.string().nullable(),
  tenure_months: z.number().min(0),
  /** Oldest first, up to the last 8 quarters, current quarter included. */
  quarters: z.array(QuarterStat),
  /** Units this quarter-to-date vs the previous full quarter (null without history). */
  qoq_units_change: z.number().nullable(),
  late_rate: z.number().min(0).max(1),
  lifetime_gross: z.number().int().min(0),
});
export type Relationship = z.infer<typeof Relationship>;

/** Dependent network: what other deals already draw on the same credit and capacity. */
export const Exposure = z.object({
  quarter: z.string(),
  /** Invoiced, unpaid balance across every member of the buyer's corporate group. */
  group_open_credit: z.number().int().min(0),
  group_members: z.array(z.string()),
  /** Units of this listing already agreed this quarter, across all buyers. */
  listing_committed_units: z.number().int().min(0),
});
export type Exposure = z.infer<typeof Exposure>;

export const RoundRequest = z.object({
  deal_id: z.string(),
  buyer_id: z.string(),
  listing: Listing,
  complements: z.array(Listing),
  underwriting: z.object({ tier: Tier, stats: BuyerStats }),
  inbound: z.unknown(),
  history: z.array(Envelope),
  relationship: Relationship.optional(),
  exposure: Exposure.optional(),
});
export type RoundRequest = z.infer<typeof RoundRequest>;

export const Agreement = z.object({
  deal_id: z.string(),
  listing_id: z.string(),
  buyer_id: z.string(),
  seller_id: z.string(),
  mode: z.enum(["D2C", "B2B"]),
  terms: Terms,
  tier: Tier,
  escrow: z.enum(["STANDARD", "SPLIT_MILESTONE", "PREFUNDED_100"]),
  gross: z.number().int(),
  mandate_version: z.number().int(),
  verdict: z.literal("PASS"),
  decided_at: z.string(),
});
export type Agreement = z.infer<typeof Agreement>;

export const SignedAgreement = z.object({
  agreement: Agreement,
  signature: z.string(),
  public_key: z.string(),
});
export type SignedAgreement = z.infer<typeof SignedAgreement>;

export interface CandidateSummary {
  id: string;
  kind: string;
  rationale: string;
  terms: Terms;
  utility: number;
  buyer_gap: number;
  chosen: boolean;
}

export interface DecisionAudit {
  round_number: number;
  outcome: "COUNTER" | "ACCEPT" | "CONFIRM" | "REJECT" | "WALK_AWAY" | "VIOLATION" | "CLOSED";
  effective_tier: Tier;
  tier_escalated: boolean;
  liquidity_mode: "CASH_RICH" | "RUNWAY" | null;
  /** Utility of the buyer's inbound terms, if any. */
  inbound_utility: number | null;
  inbound_breaches: string[];
  round_target: number;
  base_target: number;
  /** Utility breakdown of the outbound terms. */
  outbound_utility: { total: number; margin: number; cash: number; volume: number } | null;
  candidates: CandidateSummary[];
  /** Add-ons the buyer stripped from an earlier counter (revealed preference). */
  declined_addons: string[];
  candidates_considered: number;
  candidates_rejected_by_gate: number;
  candidates_below_target: number;
  strategist: { source: "llm" | "deterministic"; summary: string } | null;
  gate_latency_ms: number;
  violation: string | null;
  mandate_version: number;
  /** Market-linked pricing context. Percentages only: no costs, prices of inputs or floors. */
  market?: {
    /** When the economics were priced: now, or the quote's issue time for an accepted valid quote. */
    priced_as_of: string;
    /** Resolved input cost vs the owner's planning cost. */
    cost_drift_pct: number;
    /** Annualized upward drift of input prices over the last quarter. */
    cost_trend_pct: number;
    /** Tenure risk premium on cost for the outbound (or accepted) terms. */
    tenure_risk_pct: number;
    index_clause: string | null;
    quote_valid_until: string | null;
    quote_expired: boolean;
  };
  network?: {
    group_id: string | null;
    group_open_credit: number;
    credit_ok: boolean;
    capacity_utilization: number | null;
    scarcity_pct: number;
  };
  relationship?: {
    tenure_months: number;
    qoq_units_change: number | null;
    loyalty_discount_pct: number;
  };
  /** Negotiation memory use. The recalled brief itself is seller strategy and stays in the vault. */
  memory?: {
    recalled: boolean;
    brief_chars: number;
    facts_queued: number;
  };
}

export interface ModelCall {
  deal_id: string;
  round_number: number;
  route: string;
  model: string;
  prompt_sha256: string;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  outcome: string;
  detail?: string;
  at: string;
}

export interface RoundResponse {
  outbound: Envelope | null;
  status: "NEGOTIATING" | "AGREED" | "CLOSED" | "TERMINATED";
  decision: DecisionAudit;
  agreement: SignedAgreement | null;
  model_calls: ModelCall[];
  violation: { code: string } | null;
}

export interface VaultInfo {
  seller_id: string;
  public_key: string;
  runtime: "archil-sandbox" | "local";
  sandbox_id: string | null;
  model_route: string;
  model: string;
  mandate_version: number;
  liquidity_mode: "CASH_RICH" | "RUNWAY";
  /** Negotiation memory (Cognee). Host only; never keys or contents. */
  memory?: { enabled: true; provider: "cognee-cloud"; host: string } | { enabled: false; reason: string };
  /** Partner/market feeds the cost models are priced on (counts only). */
  market?: { version: number; feeds: number; updated_at: string };
}
