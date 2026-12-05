/**
 * Response shapes of the desk's HTTP API (Cloudflare Worker), shared with
 * the web app.
 *
 *  Buyer agents (public protocol), `Authorization: Bearer <buyer api key>`:
 *    GET  /api/v1/listings
 *    POST /api/v1/deals                      { listing_id }        → DealOpened
 *    POST /api/v1/deals/:id/envelopes        Envelope              → EnvelopeReply
 *    GET  /api/v1/deals/:id                                        → BuyerDealView
 *    POST /api/v1/deals/:id/escrow/fund      { amount }            → EscrowView
 *    POST /api/v1/deals/:id/escrow/confirm   (delivery / milestone)→ EscrowView
 *    POST /api/v1/deals/:id/escrow/pay-balance                     → EscrowView
 *
 *  Seller owner console, `x-owner-key: <owner key>`:
 *    GET  /api/owner/overview                                      → Overview
 *    GET  /api/owner/deals/:id                                     → DealDetail
 *    POST /api/owner/deals/:id/escrow/advance                      → EscrowView
 *    POST /api/owner/demo/:scenario                                → DemoRun
 *    POST /api/owner/demo/reset                                    → { ok: true }
 */
import type { Listing, Tier, TierRequirement, UnderwritingResult } from "./catalog.ts";
import type { Envelope, Mode, Terms } from "./envelope.ts";
import type { DecisionAudit, ModelCall, Relationship, SignedAgreement, VaultInfo } from "./vault-api.ts";

export type DealStatus = "NEGOTIATING" | "AGREED" | "CLOSED" | "TERMINATED";

export const ESCROW_STATES = ["PROPOSED", "POLICY_VERIFIED", "FUNDS_LOCKED", "DELIVERY_CONFIRMED", "MILESTONE_ATTESTED", "SETTLED"] as const;
export type EscrowState = (typeof ESCROW_STATES)[number] | "CANCELLED";

export interface DealOpened {
  deal_id: string;
  mode: Mode;
  listing: Listing;
  enforcement_tier: Tier;
  tier_requirements: TierRequirement;
}

export interface EnvelopeReply {
  status: DealStatus;
  envelope: Envelope | null;
  escrow_state: EscrowState | null;
}

export interface EscrowLedgerEntry {
  type: "LOCK" | "RELEASE" | "BALANCE_PAYMENT" | "REFUND";
  amount: number;
  rail: string;
  at: string;
}

export interface EscrowView {
  deal_id: string;
  state: EscrowState;
  requirement: "STANDARD" | "SPLIT_MILESTONE" | "PREFUNDED_100";
  mode: Mode;
  gross: number;
  /** Amount that must be locked before fulfilment. */
  required_lock: number;
  locked: number;
  /** Remaining balance invoiced on net terms (0 when fully pre-funded). */
  balance_due: number;
  balance_due_at: string | null;
  released: number;
  ledger: EscrowLedgerEntry[];
  /** Next allowed transition, if any. */
  next: EscrowState | null;
  history: Array<{ from: EscrowState | null; to: EscrowState; at: string; actor: string }>;
}

export interface BuyerDealView {
  deal_id: string;
  status: DealStatus;
  mode: Mode;
  listing_id: string;
  enforcement_tier: Tier;
  envelopes: Envelope[];
  escrow: EscrowView | null;
}

export interface DealSummary {
  deal_id: string;
  listing_id: string;
  listing_title: string;
  buyer_id: string;
  buyer_name: string;
  mode: Mode;
  status: DealStatus;
  tier: Tier;
  rounds: number;
  /** Opening buyer offer and final/last terms, for the deal list. */
  opening: Terms | null;
  latest: Terms | null;
  gross: number | null;
  escrow_state: EscrowState | null;
  violation: string | null;
  scenario: string | null;
  /** B2B: the seller's latest quote is firm until then; null once agreed or for D2C. */
  quote_valid_until: string | null;
  quote_expired: boolean;
  created_at: string;
  updated_at: string;
}

export interface RoundRow {
  round_number: number;
  inbound: Envelope | null;
  /** Raw payload hash for inbound envelopes rejected before parsing. */
  rejected_payload_sha256: string | null;
  outbound: Envelope | null;
  decision: DecisionAudit | null;
  latency_ms: number;
  at: string;
}

export interface AuditRow {
  seq: number;
  type: string;
  summary: string;
  hash: string;
  prev_hash: string;
  at: string;
}

export interface ViolationRow {
  deal_id: string | null;
  buyer_id: string;
  code: string;
  stage: "ENVELOPE_FIREWALL" | "POLICY_GATE";
  detail: string;
  at: string;
}

export interface DealDetail {
  deal: DealSummary;
  listing: Listing;
  underwriting: UnderwritingResult;
  rounds: RoundRow[];
  agreement: SignedAgreement | null;
  agreement_verified: boolean;
  escrow: EscrowView | null;
  audit: AuditRow[];
  audit_chain_valid: boolean;
  model_calls: ModelCall[];
  violations: ViolationRow[];
}

export interface BuyerSummary {
  _id: string;
  name: string;
  kind: string;
  group_id: string | null;
  group_name: string | null;
  underwriting: UnderwritingResult;
  /** Tenure and quarter-over-quarter history with this seller, group-wide. */
  relationship: Relationship;
}

export interface ActivityRow extends AuditRow {
  deal_id: string;
}

export interface Overview {
  seller_id: string;
  vault: (VaultInfo & { reachable: true; url: string }) | { reachable: false; url: string; error: string };
  database: { ok: boolean; name: string; collections: Record<string, number> };
  listings: Listing[];
  buyers: BuyerSummary[];
  deals: DealSummary[];
  violations: ViolationRow[];
  /** Latest audit-chain records across all deals, newest first: what the desk is doing right now. */
  activity: ActivityRow[];
  /** Escrows that still need a step (not SETTLED or CANCELLED), oldest first. */
  open_escrows: EscrowView[];
  totals: {
    deals: number;
    agreed: number;
    gross_agreed: number;
    violations_blocked: number;
    model_calls: number;
    model_tokens: number;
    avg_gate_latency_ms: number;
  };
}

export const DEMO_SCENARIOS = ["d2c-bundle", "b2b-liquidity", "underwriting", "adversarial"] as const;
export type DemoScenario = (typeof DEMO_SCENARIOS)[number];

export interface DemoRun {
  scenario: DemoScenario;
  deal_ids: string[];
  headline: string;
  steps: Array<{ label: string; ok: boolean; detail: string; deal_id?: string }>;
}
