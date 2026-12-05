/**
 * Owner-only vault endpoints (browser → vault, owner token): market feeds and what-if simulation.
 * Type-only so the web bundle can share them without pulling vault code.
 */
import type { MandatePatch } from "../vault/mandate.ts";
import type { BuyerAgentConfig } from "./buyer-agent.ts";
import type { BuyerStats, Listing, Tier } from "./catalog.ts";
import type { Envelope, Terms } from "./envelope.ts";
import type { DecisionAudit, Relationship } from "./vault-api.ts";

export interface FeedSummary {
  id: string;
  kind: "PARTNER" | "INDEX";
  name: string;
  unit: string;
  partner: string | null;
  tracks: string | null;
  latest: { at: string; value: number };
  change_30d: number;
  change_90d: number;
  vol_annual: number;
  points: number;
}

/** GET /owner/market: feeds plus each SKU's market-resolved private economics. */
export interface MarketView {
  version: number;
  updated_at: string;
  feeds: FeedSummary[];
  economics: Array<{
    listing_id: string;
    unit_cost: number;
    floor: number;
    planning_unit_cost: number;
    cost_drift: number;
    cost_vol: number;
    cost_trend: number;
    components: Array<{ feed_id: string; kind: "PARTNER" | "INDEX"; qty: number; price: number; weight: number; vol: number; trend: number; index_id: string | null }>;
  }>;
}

export type MemoryView =
  | { enabled: true; dataset: string; queued: number; written: number; recent: Array<{ at: string; event: string; detail: string }> }
  | { enabled: false; reason: string };

export interface SimulationRound {
  round: number;
  buyer: Envelope;
  seller: Envelope | null;
  decision: DecisionAudit;
}

/** POST /owner/simulate response. */
export interface SimulationResult {
  buyer_id: string;
  listing_id: string;
  tier: "A" | "B" | "C";
  relationship: Relationship | null;
  outcome: "AGREED" | "CLOSED" | "TERMINATED" | "NEGOTIATING";
  rounds: SimulationRound[];
  final_terms: Terms | null;
  /** What the scenario did to this listing's private economics. */
  economics: {
    unit_cost: number;
    floor: number;
    baseline_unit_cost: number;
    baseline_floor: number;
    cost_vol: number;
    cost_trend: number;
  } | null;
  model_calls: number;
  mandate_version: number;
  elapsed_ms: number;
}

/** POST /owner/simulate body, as the console sends it (the vault validates it with SimulationRequest). */
export interface SimulationInput {
  buyer: { buyer_id: string; config: BuyerAgentConfig };
  listing: Listing;
  underwriting: { tier: Tier; stats: BuyerStats };
  relationship?: Relationship | null;
  group_members?: string[];
  scenario?: {
    mandate?: MandatePatch;
    /** Every partner and index input moves by this share, as of now (0.2 = +20%). */
    input_shock_pct?: number;
    committed_units?: number;
    group_open_credit?: number;
  };
  strategist?: "deterministic" | "llm";
}
