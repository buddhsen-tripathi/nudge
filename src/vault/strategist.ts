/**
 * Strategic trade-off reasoning.
 *
 * The model never invents terms. It receives a shortlist of counter-offers
 * that have ALREADY passed the deterministic Policy Gate and the round's
 * utility bar, plus the buyer's structured offer history (numbers and enums
 * only: buyers cannot send text). It picks one candidate by id and a rationale
 * code from a closed set. Anything else falls back to the deterministic choice.
 *
 * The model is also never shown the floor, costs or margins: least privilege
 * means a compromised or confused model has nothing private to repeat.
 */
import type { Mode, SellerRationale, Terms } from "../shared/envelope.ts";
import type { GovernedModel, ModelCallRecord } from "./governance.ts";
import type { Candidate } from "./nudge.ts";

/** Context beyond this deal's envelopes. Built so that it carries no cost, floor, margin or partner price. */
export interface StrategyContext {
  relationship: {
    tenure_months: number;
    group: string | null;
    recent_quarters: Array<{ quarter: string; orders: number; units: number; late: number }>;
    qoq_units_change: number | null;
  } | null;
  market: {
    input_cost_trend: "rising" | "flat" | "falling" | "n/a";
    published_indices: Array<{ id: string; name: string; change_90d: number }>;
  };
  /** Advisory recall from negotiation memory (Cognee); may be stale or incomplete. */
  memory_brief: string | null;
}

export interface StrategyInput {
  deal_id: string;
  round_number: number;
  mode: Mode;
  liquidity_mode: "CASH_RICH" | "RUNWAY" | null;
  buyer_tier: string;
  buyer_offers: Terms[];
  seller_counters: Terms[];
  candidates: Candidate[];
  context?: StrategyContext | null;
}

export interface StrategyChoice {
  candidate: Candidate;
  rationale: SellerRationale;
  source: "llm" | "deterministic";
  summary: string;
  model_call: ModelCallRecord | null;
}

const SYSTEM_PROMPT = `You are the negotiation strategist for a seller on Nudge, an agent-to-agent deal desk.
Each round you choose ONE counter-offer from a shortlist. Every candidate is already approved by the seller's deterministic policy gate, so you are choosing strategy, not checking rules.

How to choose:
- Read the buyer's revealed preferences from their offer history: which fields they keep pushing on (price, payment days, deposit, quantity, add-ons) and which they concede.
- Prefer trade-offs that give the buyer what they care about in exchange for something the seller values: bundles of complementary items instead of price cuts, early-pay discounts in exchange for faster settlement, volume or commitment in exchange for price.
- Avoid plain price cuts when the buyer opened far below the sticker price; a trade-off keeps the seller's price anchored.
- Higher seller utility is better when two candidates are similarly attractive to the buyer. "buyer_gap" is how far a candidate sits above the buyer's last offer as a share of sticker value: lower means easier for the buyer to accept.
- Converge: later rounds should move toward a candidate the buyer can accept.
- B2B contracts run for months. A fixed price over a commitment exposes the seller to its input costs; an index clause ("price_adjustment") shares market moves with the buyer in exchange for a lower base price. When input costs are rising or the published indices are volatile, prefer index-linked or shorter-term candidates; when they are calm, a fixed price is a fair thing to give a long-standing buyer.
- Use the relationship (tenure, quarter-over-quarter volumes, late payments) and the memory brief like an experienced account manager would: reward growing, reliable accounts with the trade-offs they have accepted before, and don't repeat levers they consistently rejected. The memory brief is advisory and may be stale; the buyer's offers in this deal take precedence.

Return the candidate id, a rationale code that describes the candidate you picked, and a one-sentence summary for the seller's audit log.`;

function describe(t: Terms) {
  return {
    unit_price_usd: t.unit_price / 100,
    quantity: t.quantity,
    addons: t.bundle_addon_items.map((a) => ({ listing_id: a.listing_id, quantity: a.quantity, unit_price_usd: a.unit_price / 100 })),
    net_days: t.net_days,
    upfront_pct: t.upfront_pct,
    commitment_months: t.commitment_months,
    settlement_rail: t.settlement_rail,
    ...(t.price_adjustment ? { price_adjustment: t.price_adjustment } : {}),
  };
}

export function deterministicChoice(input: StrategyInput): StrategyChoice {
  const best = input.candidates[0]!;
  return {
    candidate: best,
    rationale: best.rationale,
    source: "deterministic",
    summary: `Closest gated ${best.kind.toLowerCase()} counter to the buyer's last offer (utility ${best.utility.toFixed(3)}).`,
    model_call: null,
  };
}

export async function chooseCounter(model: GovernedModel, input: StrategyInput): Promise<StrategyChoice> {
  const fallback = deterministicChoice(input);
  if (!model.enabled || input.candidates.length < 2) return fallback;

  const ids = input.candidates.map((c) => c.id);
  const allowedRationales = [...new Set(input.candidates.map((c) => c.rationale))];
  const user = JSON.stringify(
    {
      round_number: input.round_number,
      mode: input.mode,
      seller_liquidity_mode: input.liquidity_mode,
      buyer_tier: input.buyer_tier,
      buyer_offer_history: input.buyer_offers.map(describe),
      seller_counter_history: input.seller_counters.map(describe),
      ...(input.context ? { context: input.context } : {}),
      shortlist: input.candidates.map((c) => ({
        id: c.id,
        kind: c.kind,
        default_rationale: c.rationale,
        seller_utility: c.utility,
        buyer_gap: c.buyer_gap,
        terms: describe(c.terms),
      })),
    },
    null,
    1,
  );

  const { value, record } = await model.structured({
    deal_id: input.deal_id,
    round_number: input.round_number,
    system: SYSTEM_PROMPT,
    user,
    schema_name: "counter_choice",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["candidate_id", "rationale_code", "summary"],
      properties: {
        candidate_id: { type: "string", enum: ids },
        rationale_code: { type: "string", enum: allowedRationales },
        summary: { type: "string" },
      },
    },
  });

  const parsed = value as { candidate_id?: unknown; rationale_code?: unknown; summary?: unknown } | null;
  const picked = input.candidates.find((c) => c.id === parsed?.candidate_id);
  if (!picked || typeof parsed?.rationale_code !== "string" || !allowedRationales.includes(parsed.rationale_code as SellerRationale)) {
    const outcome = record.outcome === "ok" ? "invalid_output" : record.outcome;
    return { ...fallback, model_call: { ...record, outcome } };
  }
  return {
    candidate: picked,
    // The code on the wire always describes the picked candidate, whatever label the model chose.
    rationale: picked.rationale,
    source: "llm",
    summary: typeof parsed.summary === "string" ? parsed.summary.slice(0, 280) : "",
    model_call: record,
  };
}
