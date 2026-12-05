/**
 * Supply-chain world: parties, tenders months ahead of delivery, projections and the autonomous season.
 * Type-only so the console can render a season without pulling vault code. The engine lives in
 * src/vault/world (it negotiates with the vault's round engine and reads every party's private mandate).
 *
 * Company names in the preset world are real, the numbers are illustrative.
 */
import type { NetDays, Terms } from "./envelope.ts";

export type PartyRole = "retailer" | "brand" | "component" | "assembler" | "logistics";
export type Liquidity = "CASH_RICH" | "RUNWAY";

/** Input to a cost model: a market index, or what the party pays under one of its own tenders. */
export type CostInput = { kind: "index"; id: string } | { kind: "tender"; id: string };
export interface CostLine {
  input: CostInput;
  /** Input units per finished unit. */
  qty: number;
}
export interface CostModelDef {
  /** Cost that moves with no input (overhead, licensing, packaging), cents per unit. */
  fixed: number;
  lines: CostLine[];
}

/** A common driver of input prices (the memory cycle, energy, shipping capacity). */
export interface FactorDef {
  id: string;
  name: string;
  /** Annualized volatility of the factor's monthly shocks. */
  vol: number;
}

/**
 * A public price index. Its monthly log move is drift + Σ loading × factor shock (this month) + Σ lagged × factor
 * shock (last month) + its own noise − reversion toward its trend line. Agents never see these parameters: they
 * estimate correlations and lead–lag from the index history like an analyst would.
 */
export interface IndexDef {
  id: string;
  name: string;
  unit: string;
  /** Value at season start, cents per unit. */
  start: number;
  /** Annualized drift of the trend line. */
  drift: number;
  /** Annualized volatility of the index's own (idiosyncratic) noise. */
  vol: number;
  /** Exposure to each factor's shock in the same month. */
  loadings: Record<string, number>;
  /** Exposure to each factor's shock one month later (a lagging market). */
  lagged?: Record<string, number>;
  /** Monthly pull back toward the trend line (0..1). */
  reversion?: number;
}

export interface ProductDef {
  id: string;
  sku: string;
  title: string;
  cost: CostModelDef;
  /** Units per quarter. */
  capacity_per_quarter: number;
  /** Share of capacity already sold to customers outside this world. */
  baseline_load: number;
  /** Rate-card price over projected cost. */
  list_markup: number;
  /** Pilot-run yield the line achieves (a buyer's pilot gate compares against it). */
  quality: number;
  /** Public index a contract price may be linked to. */
  index_id?: string;
}

export interface BuyingPolicy {
  net_days: NetDays;
  max_upfront: number;
  accepts_index: boolean;
  /** Share of the gap to its ceiling conceded by round. */
  concession: number[];
  max_rounds: number;
  /** Annual cost of money. */
  money_rate: number;
  /** Minimum pilot yield before a full award. */
  pilot_yield_min: number;
}

export interface SellingPolicy {
  target_utility: number;
  min_margin: number;
  /** Floor cushion over cost. */
  floor_cushion: number;
  tenure_risk_z: number;
  scarcity_threshold: number;
  scarcity_premium_max: number;
  /** Room below list the supplier gives up when it competes against other bidders. */
  competitive_discount: number;
}

export interface PartyDef {
  id: string;
  name: string;
  role: PartyRole;
  hq: string;
  liquidity: Liquidity;
  products: ProductDef[];
  buying?: BuyingPolicy;
  selling?: SellingPolicy;
}

export interface TenderDef {
  id: string;
  buyer: string;
  title: string;
  bidders: Array<{ party: string; product: string }>;
  /** Fixed volume, or sized from another tender's award (dependent demand). */
  /** Fixed volume, or a share of another tender's awarded volume (dependent demand) plus a buffer. */
  quantity: number | { follows: string; buffer: number; share?: number };
  /** Recurring buys of the same input (quarterly memory contracts, monthly freight): tranches share a series. */
  series?: string;
  issue_month: number;
  /** Tenders that must be awarded before this one is issued. */
  depends_on: string[];
  award_by_month: number;
  delivery: { start_month: number; months: number };
  pilot?: { qty: number; months: number };
  /** The buyer's estimate of what the item costs a supplier to make (public inputs only). */
  should_cost: { fixed: number; lines: CostLine[]; fair_margin: number };
  /** How the buyer's hard budget is set. */
  budget: { kind: "retail"; retail_price: number; margin: number } | { kind: "downstream"; tender: string };
  /** Index the buyer will accept a price link to. */
  index_id?: string;
}

export interface WorldDef {
  id: string;
  name: string;
  /** ISO date of month 0. */
  start: string;
  horizon_months: number;
  /** Months of index history before month 0 (generated from a fixed seed, the same in every scenario). */
  history_months: number;
  history_seed: number;
  factors: FactorDef[];
  indices: IndexDef[];
  parties: PartyDef[];
  tenders: TenderDef[];
}

export interface ShockEvent {
  month: number;
  index: string;
  pct: number;
  label: string;
}

export interface SeasonScenario {
  seed: number;
  shocks: ShockEvent[];
  /** Tenders the operator approved after an escalation. */
  approvals: string[];
  liquidity: Record<string, Liquidity>;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export interface Band {
  p10: number;
  p50: number;
  p90: number;
}

/** The buyer's view of a tender when it is issued. */
export interface TenderRange {
  /** Fair price band: projected should-cost plus a fair supplier margin. */
  low: number;
  fair: number;
  high: number;
  /** Hard maximum (from the downstream contract or retail price). */
  budget: number;
  /** The buyer agent's walk-away price this round (budget when single-sourced). */
  ceiling: number;
  single_source: boolean;
}

export type AgentSource = "llm" | "deterministic";
export type MoveAction = "OFFER" | "COUNTER_OFFER" | "ACCEPT" | "WALK_AWAY" | "REJECT" | "CONFIRM";

export interface BidRound {
  round: number;
  buyer: number | null;
  seller: number | null;
  seller_terms: string | null;
  buyer_action?: MoveAction;
  seller_action?: MoveAction | null;
  /** Each agent's private reasoning for its move (never sent to the other side: envelopes carry no text). */
  buyer_note?: string;
  seller_note?: string;
  buyer_source?: AgentSource;
  seller_source?: AgentSource;
}

/** What one party's agent decided when a tender opened: its memory recall and its plan. */
export interface AgentPlan {
  month: number;
  tender: string;
  party: string;
  role: "buyer" | "seller";
  /** Long-term memory recalled from the party's own Cognee dataset (prior seasons). */
  recall: string | null;
  /** This season's facts the party has seen so far (working memory). */
  season_notes: string[];
  /** Buyer: anchor, pace, exclude. Seller: stance, concede. */
  plan: Record<string, string | string[]>;
  note: string;
  source: AgentSource;
}

export interface Bid {
  month: number;
  bidder: string;
  product: string;
  outcome: "AGREED" | "CLOSED" | "TERMINATED" | "NEGOTIATING";
  rounds: BidRound[];
  terms: Terms | null;
  /** Buyer's present-value unit price for the agreed terms. */
  effective: number | null;
  /** Seller's projected unit cost at delivery when it quoted. */
  seller_cost: Band;
}

export type TenderStatus = "PLANNED" | "BLOCKED" | "OPEN" | "ESCALATED" | "PILOT" | "AWARDED" | "DELIVERING" | "DELIVERED" | "FAILED";

export interface Award {
  bidder: string;
  product: string;
  month: number;
  terms: Terms;
  effective: number;
  by: "autopilot" | "operator";
  pilot: { month: number; until: number; qty: number; yield: number | null; passed: boolean | null } | null;
}

export interface Settlement {
  unit_price: number;
  index_adjustment_pct: number;
  gross: number;
}

export interface TenderRun {
  id: string;
  buyer: string;
  title: string;
  /** Suppliers invited to quote. */
  bidders: Array<{ party: string; product: string }>;
  quantity: number | null;
  /** Recurring series this tender is a tranche of (e.g. quarterly memory contracts). */
  series: string | null;
  status: TenderStatus;
  issued_month: number | null;
  range: TenderRange | null;
  bids: Bid[];
  award: Award | null;
  /** Bidders ruled out (failed pilot). */
  excluded: string[];
  settlement: Settlement | null;
  delivery: { start_month: number; months: number };
  pilot: { qty: number; months: number } | null;
  depends_on: string[];
  escalation: { month: number; reason: string; quote: number | null } | null;
  /** Status at the end of each month (index = month). */
  status_by_month: TenderStatus[];
  /** The buyer's projected range each month it quoted the tender. */
  range_history: Array<TenderRange & { month: number }>;
  /** Every agent's plan each time the tender was quoted. */
  plans: AgentPlan[];
}

export type EventKind =
  | "SHOCK"
  | "SPILLOVER"
  | "EXCLUDED"
  | "ISSUED"
  | "QUOTED"
  | "NO_DEAL"
  | "RETENDER"
  | "ESCALATED"
  | "APPROVED"
  | "PILOT_BOOKED"
  | "PILOT_PASSED"
  | "PILOT_FAILED"
  | "AWARDED"
  | "CAPACITY_RESERVED"
  | "BLOCKED"
  | "REPRICED"
  | "DELIVERED";

export interface SeasonEvent {
  month: number;
  kind: EventKind;
  party: string;
  tender: string | null;
  /** The other side of the event (supplier on an award, buyer on a quote). */
  counterparty?: string;
  /** Unit price the event is about, cents. */
  price?: number;
  summary: string;
}

/** One party's month-by-month projection of a product it sells. */
export interface ProductOutlook {
  product: string;
  title: string;
  /** Unit cost projected for the delivery window, as seen each month. */
  cost: Array<Band & { month: number }>;
  /** Forward fan as seen from each month: forward[m] projects unit cost for months m..horizon. */
  forward: Array<Array<Band & { month: number }>>;
  /** Contracted unit price once a sale is awarded. */
  price: number | null;
  units: number | null;
  /** Projected margin each month once contracted (price vs projected cost). */
  margin: Array<{ month: number; p50: number }>;
  realized_margin: number | null;
}

export interface PartyOutlook {
  party: string;
  selling: ProductOutlook[];
  /** Committed spend under awarded tenders (cents). */
  committed_spend: number;
  /** Committed revenue under awarded tenders (cents). */
  committed_revenue: number;
}

/** A real-world web/news result (You.com search). */
export interface WebHeadline {
  title: string;
  url: string;
  source: string;
  date: string | null;
  text: string;
}
/** Recent real-world headlines per input index. */
export interface IndexHeadlines {
  fetched_at: string;
  indices: Record<string, WebHeadline[]>;
}

export interface SeasonResult {
  world: { id: string; name: string; start: string; horizon_months: number };
  months: string[];
  scenario: SeasonScenario;
  indices: Array<{ id: string; name: string; unit: string; history: number[]; path: number[]; projection_at_start: Band[] }>;
  /** What the agents estimate from the market as the season goes (they never see the generating model). */
  market: MarketStats;
  /** Share of each product's projected cost that comes from each index (directly or through a bought input). */
  exposures: Array<{ party: string; product: string; index: string; share: number }>;
  parties: Array<{ id: string; name: string; role: PartyRole; hq: string; liquidity: Liquidity; products: Array<{ id: string; title: string; sku: string }> }>;
  tenders: TenderRun[];
  events: SeasonEvent[];
  outlooks: PartyOutlook[];
  decisions: Array<{ tender: string; buyer: string; month: number; reason: string; quote: number | null; range: TenderRange | null }>;
  /** Deterministic replay, or a run where each party's agent reasoned with the model and its memory. */
  mode: "deterministic" | "live";
  run?: { id: string; started_at: string; model: string | null; memory: "cognee" | "none"; recalls: number; facts_written: number; model_calls: number; headlines?: IndexHeadlines };
  elapsed_ms: number;
}

/** Correlations estimated from trailing monthly log moves, as seen at a month. */
export interface MarketEstimateView {
  month: number;
  window_months: number;
  /** Annualized volatility per index. */
  vol: Record<string, number>;
  /** Same-month correlation for every index pair (a < b). */
  pairs: Array<{ a: string; b: string; rho: number }>;
  /** Lead–lag: `lead`'s move this month predicts `lag`'s move next month (beta, correlation). */
  leads: Array<{ lead: string; lag: string; beta: number; rho: number }>;
}

export interface MarketStats {
  factors: FactorDef[];
  by_month: MarketEstimateView[];
  /** How each shock spilled into other indices (same month and the month after). */
  spillovers: Array<{ month: number; source: string; target: string; pct_now: number; pct_next: number }>;
}

/** Streamed while a season runs (live agents), so the console can show the negotiation room as it happens. */
export type LiveEvent =
  | { t: "start"; run_id: string; mode: "deterministic" | "live"; model: string | null; memory: "cognee" | "none" }
  | { t: "month"; month: number }
  | { t: "plan"; plan: AgentPlan }
  | { t: "round"; tender: string; month: number; bidder: string; round: BidRound }
  | { t: "bid"; tender: string; bid: Bid }
  | { t: "event"; event: SeasonEvent }
  | { t: "memory"; detail: string }
  | { t: "result"; result: SeasonResult }
  | { t: "error"; message: string };
