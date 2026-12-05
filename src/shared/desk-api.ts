/**
 * Request and response shapes of the desk's HTTP API (Cloudflare Worker), shared with the web app.
 *
 *  Buyer agents (public protocol), `Authorization: Bearer <buyer api key>`:
 *    GET    /api/v1/listings
 *    POST   /api/v1/deals                  { listing_id }  → DealOpened
 *    POST   /api/v1/deals/:id/envelopes    Envelope        → EnvelopeReply
 *    GET    /api/v1/deals/:id                              → BuyerDealView
 *
 *  Seller console, `x-owner-key: <owner key>`:
 *    GET    /api/owner/status                              → DeskStatus
 *    GET    /api/owner/listings                            → Listing[]
 *    GET    /api/owner/buyers                              → BuyerPersona[]
 *    POST   /api/owner/buyers              PersonaInput    → PersonaCreated
 *    PATCH  /api/owner/buyers/:id          PersonaPatch    → BuyerPersona
 *    DELETE /api/owner/buyers/:id                          → { ok: true }
 *    GET    /api/owner/network                             → NetworkView
 *    GET    /api/owner/deals                               → DealSummary[]
 *    GET    /api/owner/deals/:id                           → DealDetail
 *    GET    /api/owner/audit                               → AuditView
 */
import { z } from "zod";
import { BuyerAgentConfig } from "./buyer-agent.ts";
import type { BuyerStats, Listing, Tier, TierRequirement, UnderwritingResult } from "./catalog.ts";
import type { Envelope, Terms } from "./envelope.ts";
import type { DecisionAudit, Exposure, ModelCall, Relationship, SignedAgreement, VaultInfo } from "./vault-api.ts";

export type DealStatus = "NEGOTIATING" | "AGREED" | "CLOSED" | "TERMINATED";

export interface DealOpened {
  deal_id: string;
  listing: Listing;
  enforcement_tier: Tier;
  tier_requirements: TierRequirement;
}

export interface EnvelopeReply {
  status: DealStatus;
  envelope: Envelope | null;
}

export interface BuyerDealView {
  deal_id: string;
  status: DealStatus;
  listing_id: string;
  enforcement_tier: Tier;
  envelopes: Envelope[];
}

export interface DealSummary {
  deal_id: string;
  listing_id: string;
  listing_title: string;
  buyer_id: string;
  buyer_name: string;
  group_id: string | null;
  status: DealStatus;
  tier: Tier;
  rounds: number;
  opening: Terms | null;
  latest: Terms | null;
  gross: number | null;
  violation: string | null;
  /** The seller's latest quote is firm until then; null once the deal is over. */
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
  audit: AuditRow[];
  audit_chain_valid: boolean;
  model_calls: ModelCall[];
  violations: ViolationRow[];
}

// ---------------------------------------------------------------------------
// Buyer personas
// ---------------------------------------------------------------------------

export const PersonaInput = z
  .object({
    name: z.string().trim().min(2).max(80),
    /** Corporate group (shares relationship history and one credit line); null for a standalone buyer. */
    group_name: z.string().trim().min(2).max(80).nullable(),
    agent: BuyerAgentConfig,
  })
  .strict();
export type PersonaInput = z.infer<typeof PersonaInput>;

export const PersonaPatch = PersonaInput.partial().strict();
export type PersonaPatch = z.infer<typeof PersonaPatch>;

export interface BuyerPersona {
  _id: string;
  name: string;
  group_id: string | null;
  group_name: string | null;
  agent: BuyerAgentConfig;
  /** Network reputation: verified outcomes only, not editable from the console. */
  stats: BuyerStats;
  underwriting: UnderwritingResult;
  /** Tenure and quarter-over-quarter history with this seller, group-wide. */
  relationship: Relationship;
  /** Group credit in use and this quarter's capacity on the persona's listing. */
  exposure: Exposure;
  deals: { total: number; agreed: number; open: number; gross_agreed: number };
}

export interface PersonaCreated {
  persona: BuyerPersona;
  /** Shown once: the desk stores only its SHA-256. */
  api_key: string;
}

// ---------------------------------------------------------------------------
// Network, status, audit
// ---------------------------------------------------------------------------

export interface NetworkView {
  quarter: string;
  /** Units agreed this quarter per listing, across all buyers. */
  committed_units: Record<string, number>;
  groups: Array<{ group_id: string; group_name: string; members: string[]; open_credit: number }>;
  /** Buyer → listing trade on this desk. */
  edges: Array<{ buyer_id: string; listing_id: string; agreed_units: number; agreed_gross: number; open_deals: number }>;
}

export interface DeskStatus {
  seller_id: string;
  vault: (VaultInfo & { reachable: true; url: string }) | { reachable: false; url: string; error: string };
  database: { ok: boolean; name: string; collections: Record<string, number> };
}

export interface ActivityRow extends AuditRow {
  deal_id: string;
}

export interface AuditView {
  activity: ActivityRow[];
  /** Hash-chain check for the most recently active deals. */
  chains: Array<{ deal_id: string; records: number; valid: boolean }>;
  violations: ViolationRow[];
  model_calls: ModelCall[];
  totals: {
    deals: number;
    agreed: number;
    gross_agreed: number;
    violations: number;
    model_calls: number;
    model_tokens: number;
    avg_gate_latency_ms: number;
  };
}
