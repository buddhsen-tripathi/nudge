/**
 * Presentation metadata for protocol enums. Records are keyed by the shared types so a new code in the contract
 * fails the typecheck here until it gets a label. Colour is not decided here: status colour comes from StatusPill.
 */
import type { DealStatus, EscrowState } from "@shared/desk-api";
import type { Tier } from "@shared/catalog";
import type { Action, Mode, RationaleCode, SettlementRail } from "@shared/envelope";

export const ACTION_META: Record<Action, { desc: string }> = {
  OFFER: { desc: "Propose a full term sheet." },
  COUNTER_OFFER: { desc: "Answer with a different term sheet." },
  ACCEPT: { desc: "Accept the counterparty's last terms verbatim." },
  REJECT: { desc: "Decline this round; the deal stays open." },
  WALK_AWAY: { desc: "End the negotiation." },
};

export const RATIONALE_META: Record<RationaleCode, { label: string; desc: string; side: "SELLER" | "BUYER" }> = {
  BUNDLE_NUDGE: { side: "SELLER", label: "Bundle nudge", desc: "Adds complementary items at a combined discount instead of cutting the anchor price." },
  EARLY_PAY_INCENTIVE: { side: "SELLER", label: "Early-pay incentive", desc: "Discount in exchange for faster cash (Runway mode, capped at D_max)." },
  VOLUME_COMMITMENT: { side: "SELLER", label: "Volume / commitment", desc: "Better unit price for a rate-card break or a multi-month commitment." },
  TERMS_ADJUSTMENT: { side: "SELLER", label: "Terms adjustment", desc: "Same price, different payment terms or settlement rail." },
  PRICE_CONCESSION: { side: "SELLER", label: "Price concession", desc: "A straight price move, used only when no nudge clears the bar." },
  MARGIN_FLOOR_BOUND: { side: "SELLER", label: "Floor bound", desc: "The seller is at its limit. No value of the limit is disclosed." },
  ESCROW_REQUIRED: { side: "SELLER", label: "Escrow required", desc: "Counterparty tier requires an upfront lock or full pre-funding." },
  TERMS_ACCEPTABLE: { side: "SELLER", label: "Terms acceptable", desc: "The buyer's terms clear the mandate; seller accepts." },
  MANDATE_VIOLATION: { side: "SELLER", label: "Mandate violation", desc: "The request breaks a guardrail or the protocol. The deal terminates; the code is the whole reply." },
  NEGOTIATION_EXHAUSTED: { side: "SELLER", label: "Exhausted", desc: "Round budget used up without convergence." },
  INDEX_LINKED_PRICING: { side: "SELLER", label: "Index-linked price", desc: "A term price that follows a published index, instead of a fixed price that carries a risk premium." },
  TENURE_RISK_PREMIUM: { side: "SELLER", label: "Tenure premium", desc: "A fixed price over a long commitment, priced for input-cost risk over the term." },
  MARKET_REPRICE: { side: "SELLER", label: "Market reprice", desc: "Input costs moved, or the last quote expired: terms re-priced at today's market." },
  RELATIONSHIP_PRICING: { side: "SELLER", label: "Relationship pricing", desc: "Flexibility earned by years of clean trading with this seller." },
  CREDIT_LIMIT: { side: "SELLER", label: "Group credit limit", desc: "The buyer's corporate group is near its open-credit limit: more paid up front." },
  CAPACITY_CONSTRAINED: { side: "SELLER", label: "Capacity constrained", desc: "This quarter's shared production capacity can't fit the full order." },
  BUYER_BUDGET_LIMIT: { side: "BUYER", label: "Budget limit", desc: "Buyer signals it is at its budget." },
  BUYER_TERMS_PREFERENCE: { side: "BUYER", label: "Terms preference", desc: "Buyer prefers different payment terms." },
  BUYER_ACCEPTS: { side: "BUYER", label: "Buyer accepts", desc: "Buyer accepts the last counter." },
};

export const TIER_LABEL: Record<Tier, string> = {
  A: "Verified low-risk",
  B: "New / unverified",
  C: "High-risk / flagged",
};

export const STATUS_LABEL: Record<DealStatus, string> = {
  NEGOTIATING: "Negotiating",
  AGREED: "Agreed",
  CLOSED: "Closed",
  TERMINATED: "Terminated",
};

export const ESCROW_LABEL: Record<EscrowState, string> = {
  PROPOSED: "Proposed",
  POLICY_VERIFIED: "Policy verified",
  FUNDS_LOCKED: "Funds locked",
  DELIVERY_CONFIRMED: "Delivery confirmed",
  MILESTONE_ATTESTED: "Milestone attested",
  SETTLED: "Settled",
  CANCELLED: "Cancelled",
};

export const ESCROW_PATH: Record<Mode, EscrowState[]> = {
  D2C: ["PROPOSED", "POLICY_VERIFIED", "FUNDS_LOCKED", "DELIVERY_CONFIRMED", "SETTLED"],
  B2B: ["PROPOSED", "POLICY_VERIFIED", "FUNDS_LOCKED", "MILESTONE_ATTESTED", "SETTLED"],
};

export const RAIL_LABEL: Record<SettlementRail, string> = {
  INSTANT_WALLET: "Instant wallet",
  INSTANT_BANK: "Instant bank",
  SCHEDULED_INVOICE: "Scheduled invoice",
};

export const MODEL_ROUTE_META: Record<string, { label: string; desc: string }> = {
  "coder-ai-gateway": { label: "Coder AI Gateway", desc: "Every model call is governed by Coder: allowlist, per-deal budgets and audit." },
  "archil-brokered": { label: "Archil-brokered → Coder", desc: "Sandbox egress forwards model traffic to the Coder gateway and injects the credential." },
  openrouter: { label: "OpenRouter (direct)", desc: "Local development route; no central governance." },
  disabled: { label: "Deterministic", desc: "No model in the loop; the strategist is a deterministic ranker." },
};

export function routeMeta(route: string | undefined) {
  return MODEL_ROUTE_META[route ?? ""] ?? { label: route ?? "unknown", desc: "" };
}

/** Audit / activity record type → tone class (EventLog style). */
export function auditToneClass(type: string): string {
  const t = type.toUpperCase();
  if (t.includes("VIOLATION") || t.includes("REJECT") || t.includes("TERMINAT") || t.includes("BLOCK") || t.includes("MALFORMED")) return "text-red-600 dark:text-red-400";
  if (t.includes("AGREE") || t.includes("SIGN") || t.includes("SETTLE") || t.includes("RELEASE")) return "text-emerald-600 dark:text-emerald-400";
  if (t.includes("ESCROW") || t.includes("FUND") || t.includes("LOCK")) return "text-sky-600 dark:text-sky-400";
  return "text-muted-foreground";
}
