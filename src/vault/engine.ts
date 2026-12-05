/**
 * One negotiation round inside the seller vault.
 *
 *   inbound envelope ─► schema re-validation ─► protocol checks (violations)
 *                     ─► deterministic scoring + Policy Gate on buyer terms
 *                     ─► ACCEPT, or nudge counter-generation ─► strategist pick
 *                     ─► Policy Gate again on the outbound terms ─► signed result
 */
import type { Listing, Tier } from "../shared/catalog.ts";
import { daysListed, stricterTier, TIER_REQUIREMENTS } from "../shared/catalog.ts";
import type { Envelope, SellerRationale, Terms } from "../shared/envelope.ts";
import { Envelope as EnvelopeSchema, grossCents, makeEnvelope } from "../shared/envelope.ts";
import type { DecisionAudit, ModelCall, RoundRequest, RoundResponse, SignedAgreement } from "../shared/vault-api.ts";
import type { DealContext, Evaluation } from "./economics.ts";
import { baseTarget, buyerCost, econOf, loyaltyDiscount, round4, roundTarget } from "./economics.ts";
import type { GovernedModel } from "./governance.ts";
import type { VaultSigner } from "./keys.ts";
import type { SellerMandate } from "./mandate.ts";
import type { MarketBook } from "./market.ts";
import { changeOver, resolveEconomics } from "./market.ts";
import type { Candidate, ResistedLevers } from "./nudge.ts";
import { generateCounters } from "./nudge.ts";
import { checkInbound, checkTerms } from "./policy-gate.ts";
import type { NegotiationMemoryPort, RecallQuery } from "./recall.ts";
import { agreementFact, relationshipFacts, roundFact } from "./recall.ts";
import type { StrategyContext } from "./strategist.ts";
import { chooseCounter } from "./strategist.ts";

export const MAX_ROUNDS = 10;

export interface EngineDeps {
  mandate: SellerMandate;
  model: GovernedModel;
  signer: VaultSigner;
  /** Partner and market feeds that price the cost models. Absent: static mandate costs. */
  market?: MarketBook | null;
  /** Negotiation memory (Cognee). Absent: the strategist works from this deal's history only. */
  memory?: NegotiationMemoryPort | null;
  now?: Date;
}

/** Escalate the desk's tier if the buyer's history breaks this seller's private reputation cutoff. */
export function effectiveTier(m: SellerMandate, deskTier: Tier, stats: RoundRequest["underwriting"]["stats"]): { tier: Tier; escalated: boolean } {
  const total = Math.max(1, stats.total_deals);
  const badRate = (stats.disputes + stats.chargebacks + stats.returns) / total;
  const privateTier: Tier = stats.total_deals > 0 && badRate > m.d2c.reputation_cutoff ? "C" : "A";
  const tier = stricterTier(deskTier, privateTier);
  return { tier, escalated: tier !== deskTier };
}

/** Deal context with private economics priced as of `pricedAt` (now, or when an accepted quote was issued). */
function buildContext(m: SellerMandate, market: MarketBook | null, req: RoundRequest, tier: Tier, now: Date, pricedAt: Date = now): DealContext {
  const catalog: Record<string, Listing> = { [req.listing._id]: req.listing };
  for (const c of req.complements) catalog[c._id] = c;
  return {
    mode: req.listing.mode,
    anchor: req.listing,
    catalog,
    days_listed: daysListed(req.listing, now),
    tier,
    economics: resolveEconomics(m, market, pricedAt, Object.keys(catalog)),
    ...(req.relationship ? { relationship: req.relationship } : {}),
    ...(req.exposure ? { exposure: req.exposure } : {}),
  };
}

/** What the strategist may know beyond the shortlist: public index moves, relationship, memory. Never costs. */
function strategyContext(ctx: DealContext, market: MarketBook | null, now: Date, brief: string | null): StrategyContext {
  const r = ctx.relationship;
  const econ = ctx.economics?.[ctx.anchor._id];
  return {
    relationship: r
      ? {
          tenure_months: Math.floor(r.tenure_months),
          group: r.group_name,
          recent_quarters: r.quarters.slice(-4).map((q) => ({ quarter: q.quarter, orders: q.orders, units: q.units, late: q.late })),
          qoq_units_change: r.qoq_units_change === null ? null : round4(r.qoq_units_change),
        }
      : null,
    market: {
      input_cost_trend: !econ || econ.components.length === 0 ? "n/a" : econ.cost_trend > 0.04 ? "rising" : econ.cost_drift < -0.02 ? "falling" : "flat",
      published_indices: (ctx.anchor.price_indices ?? []).flatMap((i) => {
        const feed = market?.feeds[i.id];
        return feed ? [{ id: i.id, name: i.name, change_90d: round4(changeOver(feed, now, 90)) }] : [];
      }),
    },
    memory_brief: brief,
  };
}

/** Add-ons the seller proposed that the buyer removed in its next offer. */
export function declinedAddOns(history: Envelope[], inbound: Terms): Set<string> {
  const declined = new Set<string>();
  const sequence = [...history.filter((e) => e.terms), { sender: "BUYER", terms: inbound } as Pick<Envelope, "sender" | "terms">];
  for (let i = 0; i < sequence.length - 1; i++) {
    const seller = sequence[i]!;
    if (seller.sender !== "SELLER") continue;
    const reply = sequence.slice(i + 1).find((e) => e.sender === "BUYER");
    if (!reply?.terms || !seller.terms) continue;
    const kept = new Set(reply.terms.bundle_addon_items.map((a) => a.listing_id));
    for (const a of seller.terms.bundle_addon_items) if (!kept.has(a.listing_id)) declined.add(a.listing_id);
  }
  // An add-on the buyer later asks for again is no longer declined.
  for (const a of inbound.bundle_addon_items) declined.delete(a.listing_id);
  return declined;
}

/**
 * Levers the buyer pushed back on: the seller asked for more (deposit, faster payment, a longer term,
 * an index clause) and the buyer's next offer kept its own position instead. Like stripped add-ons,
 * these are revealed preferences: an experienced negotiator stops leaning on them.
 */
export function resistedLevers(history: Envelope[], inbound: Envelope): ResistedLevers {
  const out: ResistedLevers = { upfront: null, commitment: null, index_clause: false };
  const sequence = [...history, inbound];
  for (let i = 0; i < sequence.length - 1; i++) {
    const s = sequence[i]!;
    if (s.sender !== "SELLER" || s.action !== "COUNTER_OFFER" || !s.terms) continue;
    // A counter forced by underwriting is not a preference the buyer can resist.
    if (s.rationale_code === "ESCROW_REQUIRED") continue;
    const reply = sequence.slice(i + 1).find((e) => e.sender === "BUYER");
    if (!reply?.terms || reply.action === "ACCEPT") continue;
    if (s.terms.upfront_pct > reply.terms.upfront_pct + 1e-9) out.upfront = Math.max(out.upfront ?? 0, reply.terms.upfront_pct);
    if (s.terms.commitment_months !== reply.terms.commitment_months) out.commitment = reply.terms.commitment_months;
    if (s.terms.price_adjustment && !reply.terms.price_adjustment) out.index_clause = true;
  }
  return out;
}

export async function decideRound(deps: EngineDeps, req: RoundRequest): Promise<RoundResponse> {
  const { mandate: m, model, signer } = deps;
  const now = deps.now ?? new Date();
  const { tier, escalated } = effectiveTier(m, req.underwriting.tier, req.underwriting.stats);
  const market = deps.market ?? null;
  const ctx = buildContext(m, market, req, tier, now);
  const buyerEnvelopes = req.history.filter((e) => e.sender === "BUYER");
  const sellerEnvelopes = req.history.filter((e) => e.sender === "SELLER");
  const expectedRound = buyerEnvelopes.length + 1;
  const lastSeller = sellerEnvelopes.at(-1) ?? null;
  const lastSellerCounter = lastSeller?.action === "COUNTER_OFFER" ? lastSeller.terms : null;
  const priorBuyerOffers = buyerEnvelopes.filter((e) => e.terms && (e.action === "OFFER" || e.action === "COUNTER_OFFER")).map((e) => e.terms!);
  const modelCalls: ModelCall[] = [];

  const audit: DecisionAudit = {
    round_number: expectedRound,
    outcome: "COUNTER",
    effective_tier: tier,
    tier_escalated: escalated,
    liquidity_mode: ctx.mode === "B2B" ? m.b2b.liquidity_mode : null,
    inbound_utility: null,
    inbound_breaches: [],
    round_target: roundTarget(m, ctx, expectedRound),
    base_target: baseTarget(m, ctx),
    outbound_utility: null,
    candidates: [],
    declined_addons: [],
    candidates_considered: 0,
    candidates_rejected_by_gate: 0,
    candidates_below_target: 0,
    strategist: null,
    gate_latency_ms: 0,
    violation: null,
    mandate_version: m.version,
  };

  const validUntil = new Date(now.getTime() + m.b2b.quote_validity_days * 86_400_000).toISOString();
  const seller = (action: Envelope["action"], terms: Terms | null, rationale: SellerRationale, round = expectedRound) =>
    makeEnvelope({
      deal_id: req.deal_id,
      mode: ctx.mode,
      round_number: round,
      sender: "SELLER",
      action,
      terms,
      rationale_code: rationale,
      // B2B counters are firm quotes for a while; after that, acceptance is re-priced at the market.
      ...(action === "COUNTER_OFFER" && ctx.mode === "B2B" ? { valid_until: validUntil } : {}),
    }, now);

  const recallQuery: RecallQuery = { deal_id: req.deal_id, buyer_id: req.buyer_id, group_id: req.relationship?.group_id ?? null, listing_title: req.listing.title };
  let factsQueued = 0;
  const remember = (facts: string[]) => {
    if (deps.memory && ctx.mode === "B2B") factsQueued += deps.memory.record(facts);
  };
  const describeContext = (pricing: DealContext, e: Evaluation | null, quoteExpired: boolean, outbound: Terms | null) => {
    const econ = econOf(m, pricing, pricing.anchor._id);
    if (ctx.mode !== "B2B") return;
    audit.market = {
      priced_as_of: econ?.as_of ?? now.toISOString(),
      cost_drift_pct: round4(econ?.cost_drift ?? 0),
      cost_trend_pct: round4(econ?.cost_trend ?? 0),
      tenure_risk_pct: e?.tenure_risk_pct ?? 0,
      index_clause: outbound?.price_adjustment ? `${outbound.price_adjustment.index_id}@${outbound.price_adjustment.pass_through_pct}` : null,
      quote_valid_until: null,
      quote_expired: quoteExpired,
    };
    audit.network = {
      group_id: req.relationship?.group_id ?? null,
      group_open_credit: req.exposure?.group_open_credit ?? 0,
      credit_ok: e?.credit_ok ?? true,
      capacity_utilization: e?.capacity_utilization ?? null,
      scarcity_pct: e?.scarcity_pct ?? 0,
    };
    audit.relationship = {
      tenure_months: Math.floor(req.relationship?.tenure_months ?? 0),
      qoq_units_change: req.relationship?.qoq_units_change ?? null,
      loyalty_discount_pct: round4(loyaltyDiscount(m, pricing)),
    };
  };

  const violation = (code: string, round = expectedRound): RoundResponse => {
    audit.outcome = "VIOLATION";
    audit.violation = code;
    return {
      outbound: seller("REJECT", null, "MANDATE_VIOLATION", Math.min(Math.max(1, round), 50)),
      status: "TERMINATED",
      decision: audit,
      agreement: null,
      model_calls: modelCalls,
      violation: { code },
    };
  };

  // 1. Defense in depth: the desk already validated the envelope; validate again here.
  const parsed = EnvelopeSchema.safeParse(req.inbound);
  if (!parsed.success || parsed.data.deal_id !== req.deal_id) return violation("MALFORMED_ENVELOPE");
  const env = parsed.data;

  // 2. Protocol checks: forged accepts, out-of-band prices, fake bundles, probing.
  const protocol = checkInbound(ctx, env, expectedRound, lastSellerCounter, priorBuyerOffers);
  if (protocol.violation) return violation(protocol.violation, env.round_number);

  if (env.action === "WALK_AWAY" || env.action === "REJECT") {
    audit.outcome = "CLOSED";
    remember([roundFact(recallQuery, now.toISOString().slice(0, 10), env, null, null)]);
    return { outbound: null, status: "CLOSED", decision: audit, agreement: null, model_calls: modelCalls, violation: null };
  }

  const inbound = env.terms!;
  // First contact with this buyer in a deal: write its quarterly history to memory once per quarter.
  if (expectedRound === 1 && req.relationship && req.relationship.quarters.length > 0) remember(relationshipFacts(recallQuery, req.relationship));

  // A firm quote is honoured at the market it was priced on; an expired one is re-priced today.
  let pricing = ctx;
  let quoteExpired = false;
  if (env.action === "ACCEPT" && lastSeller && ctx.mode === "B2B") {
    quoteExpired = lastSeller.valid_until !== undefined && now.getTime() > new Date(lastSeller.valid_until).getTime();
    if (!quoteExpired) pricing = buildContext(m, market, req, tier, now, new Date(lastSeller.issued_at));
  }
  const inboundGate = checkTerms(m, pricing, inbound);
  audit.inbound_utility = inboundGate.evaluation.utility.total;
  audit.inbound_breaches = inboundGate.breaches;
  audit.gate_latency_ms = Math.round(inboundGate.elapsed_ms * 1000) / 1000;

  const sign = async (terms: Terms): Promise<SignedAgreement> => {
    const agreement = {
      deal_id: req.deal_id,
      listing_id: req.listing._id,
      buyer_id: req.buyer_id,
      seller_id: m.seller_id,
      mode: ctx.mode,
      terms,
      tier,
      escrow: TIER_REQUIREMENTS[tier].escrow,
      gross: grossCents(terms),
      mandate_version: m.version,
      verdict: "PASS" as const,
      decided_at: now.toISOString(),
    };
    return { agreement, signature: await signer.sign(agreement), public_key: signer.publicKeyHex };
  };

  const agreed = async (terms: Terms, outcome: "ACCEPT" | "CONFIRM"): Promise<RoundResponse> => {
    audit.outcome = outcome;
    audit.outbound_utility = inboundGate.evaluation.utility;
    describeContext(pricing, inboundGate.evaluation, quoteExpired, terms);
    const out = seller("ACCEPT", terms, "TERMS_ACCEPTABLE");
    const levers = [
      ...new Set(
        sellerEnvelopes
          .map((e) => e.rationale_code)
          .filter((c): c is SellerRationale => !!c && c !== "TERMS_ACCEPTABLE")
          .map((c) => c.toLowerCase().replaceAll("_", " ")),
      ),
    ];
    remember([roundFact(recallQuery, now.toISOString().slice(0, 10), env, out, null), agreementFact(recallQuery, now.toISOString().slice(0, 10), terms, expectedRound, levers)]);
    audit.memory = { recalled: false, brief_chars: 0, facts_queued: factsQueued };
    return {
      outbound: out,
      status: "AGREED",
      decision: audit,
      agreement: await sign(terms),
      model_calls: modelCalls,
      violation: null,
    };
  };

  // 3a. Buyer accepted our counter: re-run the gate (the mandate may have changed since) and sign.
  if (env.action === "ACCEPT") {
    if (inboundGate.pass) return agreed(inbound, "CONFIRM");
  }

  // 3b. Buyer offer clears the gate and this round's bar: accept it as-is.
  const acceptable =
    env.action !== "ACCEPT" &&
    inboundGate.pass &&
    (inboundGate.evaluation.utility.total >= audit.round_target || (expectedRound >= 3 && inboundGate.evaluation.utility.total >= audit.base_target));
  if (acceptable) return agreed(inbound, "ACCEPT");

  if (expectedRound >= MAX_ROUNDS) {
    audit.outcome = "WALK_AWAY";
    return { outbound: seller("WALK_AWAY", null, "NEGOTIATION_EXHAUSTED"), status: "CLOSED", decision: audit, agreement: null, model_calls: modelCalls, violation: null };
  }

  // 4. Nudge: generate gated counters for this round's utility bar.
  const declinedAddons = declinedAddOns(req.history, inbound);
  audit.declined_addons = [...declinedAddons];
  const resisted = resistedLevers(req.history, env);
  let nudge = generateCounters(m, ctx, inbound, audit.round_target, { declinedAddons, resisted, structureTarget: audit.base_target });
  if (nudge.candidates.length === 0) {
    nudge = generateCounters(m, ctx, inbound, audit.base_target, { declinedAddons, resisted });
    audit.round_target = audit.base_target;
  }
  audit.candidates_considered = nudge.considered;
  audit.candidates_rejected_by_gate = nudge.rejected_by_gate;
  audit.candidates_below_target = nudge.below_target;

  let candidates: Candidate[] = nudge.candidates;
  // Never retreat: once we've offered something, later counters must be at least as good for the buyer.
  // The exception is a quote that expired: the market it was priced on is gone.
  // Also exempt: counters that finally respect a deposit level the buyer refused, when our last counter didn't.
  if (lastSellerCounter && !quoteExpired) {
    const ceiling = buyerCost(ctx, lastSellerCounter, inbound.commitment_months) + 1;
    const refusedDeposit = resisted.upfront !== null && lastSellerCounter.upfront_pct > resisted.upfront + 1e-9;
    const converging = candidates.filter(
      (c) => buyerCost(ctx, c.terms, inbound.commitment_months) <= ceiling || (refusedDeposit && c.terms.upfront_pct <= resisted.upfront! + 1e-9),
    );
    if (converging.length > 0) candidates = converging;
  }

  if (candidates.length === 0) {
    audit.outcome = "WALK_AWAY";
    return { outbound: seller("WALK_AWAY", null, "NEGOTIATION_EXHAUSTED"), status: "CLOSED", decision: audit, agreement: null, model_calls: modelCalls, violation: null };
  }

  const brief = deps.memory && ctx.mode === "B2B" ? await deps.memory.recall(recallQuery) : null;
  const choice = await chooseCounter(model, {
    deal_id: req.deal_id,
    round_number: expectedRound,
    mode: ctx.mode,
    liquidity_mode: audit.liquidity_mode,
    buyer_tier: tier,
    buyer_offers: [...priorBuyerOffers, inbound],
    seller_counters: sellerEnvelopes.filter((e) => e.action === "COUNTER_OFFER" && e.terms).map((e) => e.terms!),
    candidates,
    context: ctx.mode === "B2B" ? strategyContext(ctx, market, now, brief) : null,
  });
  if (choice.model_call) modelCalls.push(choice.model_call);

  // 5. Belt and braces: the outbound terms go through the gate one final time.
  const outboundGate = checkTerms(m, ctx, choice.candidate.terms);
  if (!outboundGate.pass) return violation("INTERNAL_GATE_REJECTED_COUNTER");

  audit.candidates = candidates.map((c) => ({
    id: c.id,
    kind: c.kind,
    rationale: c.rationale,
    terms: c.terms,
    utility: c.utility,
    buyer_gap: c.buyer_gap,
    chosen: c.id === choice.candidate.id,
  }));
  audit.strategist = { source: choice.source, summary: choice.summary };
  audit.outbound_utility = outboundGate.evaluation.utility;
  // A tier-driven counter is always labelled ESCROW_REQUIRED so the buyer agent knows why its terms moved,
  // and a counter to an expired quote is labelled MARKET_REPRICE.
  const rationale: SellerRationale =
    inboundGate.breaches.includes("TERMS_TIER_BREACH") && choice.candidate.kind !== "BUNDLE" ? "ESCROW_REQUIRED" : quoteExpired ? "MARKET_REPRICE" : choice.rationale;
  const outbound = seller("COUNTER_OFFER", choice.candidate.terms, rationale);
  describeContext(ctx, outboundGate.evaluation, quoteExpired, choice.candidate.terms);
  if (audit.market) audit.market.quote_valid_until = outbound.valid_until ?? null;
  remember([roundFact(recallQuery, now.toISOString().slice(0, 10), env, outbound, choice.candidate.kind)]);
  if (deps.memory && ctx.mode === "B2B") audit.memory = { recalled: brief !== null, brief_chars: brief?.length ?? 0, facts_queued: factsQueued };

  return {
    outbound,
    status: "NEGOTIATING",
    decision: audit,
    agreement: null,
    model_calls: modelCalls,
    violation: null,
  };
}
