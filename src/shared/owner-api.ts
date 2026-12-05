/**
 * Owner-only vault endpoints (browser → vault, owner token): market feeds and what-if simulation.
 * Type-only so the web bundle can share them without pulling vault code.
 */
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

export interface MemoryView {
  enabled: boolean;
  dataset?: string;
  reason?: string;
  recent?: Array<{ at: string; event: string; detail: string }>;
}

export type SimPersona = "acme_spot" | "frame_12m" | "volt_credit";

export interface SimulationRound {
  round: number;
  buyer: Envelope;
  seller: Envelope | null;
  decision: DecisionAudit;
}

/** POST /owner/simulate response. */
export interface SimulationResult {
  persona: SimPersona;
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
