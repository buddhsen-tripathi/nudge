/**
 * Each party's agent: what it decides when a tender opens (its plan, from its own memory) and, for buyers, which
 * move to make each round. Two implementations:
 *  - deterministic: standard plans and the buyer autopilot's default move (instant, reproducible);
 *  - live: the model reasons as that party, from that party's recall (its own Cognee dataset), this season's
 *    facts it has seen, and the market correlations it estimated.
 *
 * Guardrails stay deterministic: the model only picks among plan levels and moves the engine already allows
 * (prices inside the buyer's ceiling, counters already through the seller's policy gate). Its reasoning is kept as
 * a private note per move; nothing it writes is sent to the other party (envelopes carry no text).
 */
import type { AgentSource } from "../../shared/world-api.ts";
import { GovernedModel } from "../governance.ts";
import type { SeasonMemory } from "./season-memory.ts";

export interface BuyerPlan {
  anchor: "firm" | "standard" | "soft";
  pace: "slow" | "standard" | "fast";
  exclude: string[];
  note: string;
  source: AgentSource;
}
export interface SellerPlan {
  stance: "hold" | "standard" | "sharpen";
  concede: "none" | "standard" | "eager";
  note: string;
  source: AgentSource;
}

export interface PlanContext {
  run: string;
  month: number;
  month_label: string;
  party: { id: string; name: string };
  tender: { id: string; title: string; quantity: number; delivery: string; pilot: string | null; award_by_month: number; retenders: number };
  recall: string | null;
  season_notes: string[];
  market_notes: string[];
}
export interface BuyerPlanInput extends PlanContext {
  bidders: Array<{ id: string; name: string }>;
  /** Dollars. */
  range: { low: number; fair: number; high: number; autopilot_limit: number; budget: number };
  can_exclude: boolean;
}
export interface SellerPlanInput extends PlanContext {
  buyer: { id: string; name: string };
  competitors: number;
  /** Dollars. */
  projected_cost: { p10: number; p50: number; p90: number };
  list_price: number;
  liquidity: string;
  capacity_load: number;
}
export interface BuyerOption {
  id: string;
  action: "OFFER" | "COUNTER_OFFER" | "ACCEPT" | "WALK_AWAY";
  /** Dollars per unit, null for walk-away. */
  price: number | null;
  label: string;
}
export interface BuyerMoveInput {
  run: string;
  deal: string;
  party: { id: string; name: string };
  seller: { id: string; name: string };
  tender: string;
  round: number;
  max_rounds: number;
  plan: BuyerPlan;
  /** Dollars. */
  autopilot_limit: number;
  history: Array<{ round: number; buyer: number | null; seller: number | null; seller_terms: string | null }>;
  seller_last: string | null;
  options: BuyerOption[];
  recall: string | null;
}
export interface BuyerMove {
  id: string;
  note: string;
  source: AgentSource;
}

export interface Brain {
  readonly mode: "deterministic" | "live";
  /** Model the seller vaults' strategists use (disabled in deterministic mode). */
  readonly model: GovernedModel;
  readonly modelName: string | null;
  readonly memory: SeasonMemory | null;
  planBuyer(i: BuyerPlanInput): Promise<BuyerPlan>;
  planSeller(i: SellerPlanInput): Promise<SellerPlan>;
  buyerMove(i: BuyerMoveInput): Promise<BuyerMove>;
  readonly calls: { model: number };
}

const usd = (d: number) => `$${d.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ---------------------------------------------------------------------------
// Deterministic
// ---------------------------------------------------------------------------

export class DeterministicBrain implements Brain {
  readonly mode = "deterministic" as const;
  readonly model = new GovernedModel({ NUDGE_STRATEGIST: "deterministic" });
  readonly modelName = null;
  readonly memory = null;
  readonly calls = { model: 0 };

  async planBuyer(i: BuyerPlanInput): Promise<BuyerPlan> {
    return { anchor: "standard", pace: "standard", exclude: [], source: "deterministic", note: `Standard plan: open near the low end of the ${usd(i.range.low)}–${usd(i.range.high)} range and concede on the usual schedule.` };
  }
  async planSeller(i: SellerPlanInput): Promise<SellerPlan> {
    return { stance: "standard", concede: "standard", source: "deterministic", note: i.competitors > 1 ? `Quote list and give up competitive room round by round against ${i.competitors - 1} rival(s).` : "Single source: quote list and hold." };
  }
  async buyerMove(i: BuyerMoveInput): Promise<BuyerMove> {
    const o = i.options.find((x) => x.id === "default") ?? i.options[0]!;
    return { id: o.id, source: "deterministic", note: o.label };
  }
}

// ---------------------------------------------------------------------------
// Live (model + memory)
// ---------------------------------------------------------------------------

const COMMON = `You are the autonomous procurement or sales agent of one company in a multi-tier supply chain on Nudge, \
negotiating tenders months ahead of delivery. Company names are real, numbers illustrative. You act only for your own \
company and see only what it could know: its own memory of past seasons (recalled from its private knowledge graph), \
what happened so far this season, market correlations it estimated from public price indices, and (when present) \
recent real-world news on those inputs with its source. Ground your choice in that evidence; cite specifics (years, prices, suppliers, rounds) in your note. Never invent history. \
Your note is private reasoning for your own operator, 1–2 sentences, first person plural ("we").`;

const BUYER_PLAN = `${COMMON}
You are the BUYER's agent and a tender is opening. Choose a plan:
- anchor: where we open. firm = well under fair (tests suppliers; slower deals), standard, soft = near fair (fast close).
- pace: how fast we concede toward our autopilot limit. slow, standard, fast.
- exclude: supplier ids to leave out of this tender (e.g. one that repeatedly failed our pilot gate or reneged). Leaving
  a supplier out removes competition: suppliers only concede when competing, so only exclude with real evidence.
Autopilot books a quote inside the limit; anything above the range in the award month escalates to the human operator.`;

const SELLER_PLAN = `${COMMON}
You are the SUPPLIER's sales agent and a buyer's tender is opening. Choose a plan:
- stance on list price: hold (+3% over standard list; when we are scarce, a single source, or the buyer always pays),
  standard, sharpen (−3%; when we must win or lost last time on price).
- concede: how much competitive room we give up round by round when competing. none, standard, eager (1.5×).
Your policy gate still enforces floors, margins and credit terms whatever you choose.`;

const BUYER_MOVE = `${COMMON}
You are the BUYER's agent in a live negotiation round. Pick exactly one of the offered moves by id. Accepting books
the quote (autopilot only books inside the limit). Walking away ends this supplier's bid this month. Weigh the
supplier's concession so far, our memory of how far it moved before, the rounds left and competition.`;

const planSchema = (props: Record<string, unknown>, required: string[]) => ({ type: "object", additionalProperties: false, required: [...required, "note"], properties: { ...props, note: { type: "string" } } });

export class LiveBrain implements Brain {
  readonly mode = "live" as const;
  readonly model: GovernedModel;
  readonly modelName: string;
  readonly memory: SeasonMemory | null;
  readonly calls = { model: 0 };

  constructor(model: GovernedModel, memory: SeasonMemory | null) {
    this.model = model;
    this.modelName = model.model;
    this.memory = memory;
  }

  private async ask<T>(key: string, round: number, system: string, user: unknown, name: string, schema: Record<string, unknown>): Promise<T | null> {
    this.calls.model += 1;
    const { value } = await this.model.structured({ deal_id: key, round_number: round, system, user: JSON.stringify(user, null, 1), schema_name: name, schema });
    return (value as T | null) ?? null;
  }

  async planBuyer(i: BuyerPlanInput): Promise<BuyerPlan> {
    const ids = i.bidders.map((b) => b.id);
    const v = await this.ask<{ anchor: BuyerPlan["anchor"]; pace: BuyerPlan["pace"]; exclude: string[]; note: string }>(
      `${i.run}:plan:${i.party.id}:${i.tender.id}:${i.month}`,
      i.month,
      BUYER_PLAN,
      { you: i.party, tender: i.tender, month: i.month_label, invited: i.bidders, our_range_usd: i.range, can_exclude: i.can_exclude, memory_recall: i.recall ?? "no history", this_season: i.season_notes.slice(-12), market: i.market_notes },
      "buyer_plan",
      planSchema(
        {
          anchor: { type: "string", enum: ["firm", "standard", "soft"] },
          pace: { type: "string", enum: ["slow", "standard", "fast"] },
          exclude: { type: "array", items: { type: "string", enum: ids } },
        },
        ["anchor", "pace", "exclude"],
      ),
    );
    if (!v) return { ...(await new DeterministicBrain().planBuyer(i)), note: "Model unavailable; standard plan." };
    const exclude = i.can_exclude ? [...new Set(v.exclude.filter((x) => ids.includes(x)))].slice(0, Math.max(0, ids.length - 1)) : [];
    return { anchor: v.anchor, pace: v.pace, exclude, note: v.note.slice(0, 400), source: "llm" };
  }

  async planSeller(i: SellerPlanInput): Promise<SellerPlan> {
    const v = await this.ask<{ stance: SellerPlan["stance"]; concede: SellerPlan["concede"]; note: string }>(
      `${i.run}:plan:${i.party.id}:${i.tender.id}:${i.month}`,
      i.month,
      SELLER_PLAN,
      {
        you: i.party,
        buyer: i.buyer,
        tender: i.tender,
        month: i.month_label,
        competing_suppliers: i.competitors - 1,
        our_projected_cost_usd: i.projected_cost,
        standard_list_price_usd: i.list_price,
        liquidity: i.liquidity,
        capacity_already_committed: `${Math.round(i.capacity_load * 100)}%`,
        memory_recall: i.recall ?? "no history",
        this_season: i.season_notes.slice(-12),
        market: i.market_notes,
      },
      "seller_plan",
      planSchema({ stance: { type: "string", enum: ["hold", "standard", "sharpen"] }, concede: { type: "string", enum: ["none", "standard", "eager"] } }, ["stance", "concede"]),
    );
    if (!v) return { ...(await new DeterministicBrain().planSeller(i)), note: "Model unavailable; standard plan." };
    return { stance: v.stance, concede: v.concede, note: v.note.slice(0, 400), source: "llm" };
  }

  async buyerMove(i: BuyerMoveInput): Promise<BuyerMove> {
    if (i.options.length < 2) return new DeterministicBrain().buyerMove(i);
    const v = await this.ask<{ move: string; note: string }>(
      `${i.run}:buyer:${i.deal}`,
      i.round,
      BUYER_MOVE,
      {
        you: i.party,
        supplier: i.seller,
        tender: i.tender,
        round: `${i.round} of at most ${i.max_rounds}`,
        our_plan: { anchor: i.plan.anchor, pace: i.plan.pace },
        autopilot_limit_usd: i.autopilot_limit,
        rounds_so_far_usd: i.history,
        supplier_last_offer: i.seller_last,
        memory_recall: i.recall ?? "no history",
        moves: i.options.map((o) => ({ id: o.id, action: o.action, price_usd: o.price, what: o.label })),
      },
      "buyer_move",
      planSchema({ move: { type: "string", enum: i.options.map((o) => o.id) } }, ["move"]),
    );
    const picked = v && i.options.find((o) => o.id === v.move);
    if (!picked) return { ...(await new DeterministicBrain().buyerMove(i)), note: "Model unavailable; autopilot default." };
    return { id: picked.id, note: v!.note.slice(0, 400), source: "llm" };
  }
}
