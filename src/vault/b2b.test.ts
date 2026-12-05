/**
 * B2B v2: partner/market-linked costs, contract tenure pricing, index clauses, relationship tenure,
 * the dependent network (group credit, shared capacity), multi-month quote validity, and memory.
 */
import { describe, expect, it } from "vitest";
import { ACME_PROFILE, FRAME_PROFILE } from "../shared/buyer-agent.ts";
import { daysListed } from "../shared/catalog.ts";
import type { Envelope, Terms } from "../shared/envelope.ts";
import { Envelope as EnvelopeSchema, makeEnvelope } from "../shared/envelope.ts";
import { buildRelationship, ordersFromHistory, quarterOf } from "../shared/relationship.ts";
import { seedListings, SEED_BUYERS, statsFromHistory } from "../shared/seed-data.ts";
import { verifyEd25519 } from "../shared/signing.ts";
import { underwrite } from "../shared/underwriting.ts";
import type { Exposure, Relationship, RoundRequest } from "../shared/vault-api.ts";
import type { DealContext } from "./economics.ts";
import { authorizedDiscount, evaluate, loyaltyDiscount, tenureRisk } from "./economics.ts";
import { decideRound, resistedLevers } from "./engine.ts";
import { defaultMandate } from "./mandate.ts";
import type { MarketBook } from "./market.ts";
import { addObservation, annualizedVol, changeOver, defaultMarket, priceAt, resolveEconomics, resolveItem } from "./market.ts";
import { generateCounters } from "./nudge.ts";
import { checkInbound, checkTerms } from "./policy-gate.ts";
import type { NegotiationMemoryPort, RecallQuery } from "./recall.ts";
import { briefFrom } from "./recall.ts";
import { deterministicModel, negotiate, NOW, testSigner } from "./test-harness.ts";

const DAY = 86_400_000;
const listings = seedListings(NOW);
const gateway = listings.find((l) => l._id === "lst_edge_gateway_eg200")!;
const GW = gateway._id;
const m = defaultMandate();
const market = defaultMarket(NOW);

function relationshipOf(buyerId: string, now = NOW): Relationship {
  const b = SEED_BUYERS.find((x) => x._id === buyerId)!;
  const members = b.group_id ? SEED_BUYERS.filter((x) => x.group_id === b.group_id) : [b];
  return buildRelationship(
    members.flatMap((x) => ordersFromHistory(x.history, "seller_northwind", now)),
    now,
    { group_id: b.group_id ?? null, group_name: b.group_name ?? null },
  );
}

function ctxB2B(opts: { book?: MarketBook | null; tier?: "A" | "B" | "C"; relationship?: Relationship; exposure?: Exposure; mandate?: typeof m } = {}): DealContext {
  const mm = opts.mandate ?? m;
  return {
    mode: "B2B",
    anchor: gateway,
    catalog: { [GW]: gateway },
    days_listed: daysListed(gateway, NOW),
    tier: opts.tier ?? "A",
    economics: resolveEconomics(mm, opts.book === undefined ? market : opts.book, NOW, [GW]),
    ...(opts.relationship ? { relationship: opts.relationship } : {}),
    ...(opts.exposure ? { exposure: opts.exposure } : {}),
  };
}

const b2b = (over: Partial<Terms> = {}): Terms => ({
  unit_price: 1_176_00,
  quantity: 120,
  bundle_addon_items: [],
  net_days: 45,
  upfront_pct: 0,
  commitment_months: 0,
  settlement_rail: "SCHEDULED_INVOICE",
  ...over,
});

/** The market book with every input `pct` more expensive as of `at`. */
function shocked(book: MarketBook, pct: number, at: Date): MarketBook {
  let out = book;
  for (const f of Object.values(book.feeds)) out = addObservation(out, f.id, { at: at.toISOString(), value: priceAt(f, at).value * (1 + pct) });
  return out;
}

const exposure = (over: Partial<Exposure> = {}): Exposure => ({
  quarter: quarterOf(NOW),
  group_open_credit: 0,
  group_members: [],
  listing_committed_units: 0,
  ...over,
});

describe("market feeds and the dynamic cost model", () => {
  it("prices the bill of materials from partner and index feeds, moving the floor with cost", () => {
    const econ = resolveItem(m.items[GW]!, market, NOW);
    const variable = econ.components.reduce((s, c) => s + c.qty * c.price, 0);
    expect(econ.unit_cost).toBe(Math.round(m.items[GW]!.cost_model!.fixed + variable));
    expect(econ.unit_cost).toBeGreaterThan(m.items[GW]!.unit_cost); // inputs rose since planning
    expect(econ.floor / econ.unit_cost).toBeCloseTo(m.items[GW]!.floor / m.items[GW]!.unit_cost, 3);
    expect(econ.components.reduce((s, c) => s + c.weight, 0)).toBeLessThan(1); // fixed cost is the rest
    // Partner feeds carry the index they track; index feeds track themselves.
    expect(econ.components.find((c) => c.feed_id === "ptr_kestrel_som")!.index_id).toBe("idx_semis_ppi");
    expect(econ.components.find((c) => c.feed_id === "idx_dram_contract")!.index_id).toBe("idx_dram_contract");
  });

  it("uses only observations up to the pricing date (history is replayable)", () => {
    const earlier = new Date(NOW.getTime() - 200 * DAY);
    expect(resolveItem(m.items[GW]!, market, earlier).unit_cost).toBeLessThan(resolveItem(m.items[GW]!, market, NOW).unit_cost);
    const dram = market.feeds.idx_dram_contract!;
    expect(annualizedVol(dram, NOW)).toBeGreaterThan(annualizedVol(market.feeds.idx_semis_ppi!, NOW));
    expect(changeOver(dram, NOW, 90)).toBeGreaterThan(0);
  });

  it("keeps observations sorted and replaces a same-timestamp point", () => {
    const at = new Date(NOW.getTime() - 15 * DAY).toISOString();
    const once = addObservation(market, "idx_dram_contract", { at, value: 50_00 });
    const twice = addObservation(once, "idx_dram_contract", { at, value: 51_00 });
    const obs = twice.feeds.idx_dram_contract!.observations;
    expect(obs.filter((o) => o.at === at)).toEqual([{ at, value: 51_00 }]);
    expect([...obs].sort((a, b) => a.at.localeCompare(b.at))).toEqual(obs);
    expect(twice.version).toBe(market.version + 2);
  });

  it("falls back to the static mandate economics without a market book", () => {
    const econ = resolveItem(m.items[GW]!, null, NOW);
    expect(econ).toMatchObject({ unit_cost: 760_00, floor: 1_010_17, cost_vol: 0, components: [] });
  });
});

describe("contract tenure pricing", () => {
  const econ = resolveItem(m.items[GW]!, market, NOW);
  const dram = { index_id: "idx_dram_contract", pass_through_pct: 1, band_pct: 0.02 };

  it("charges more input risk the longer the price is fixed", () => {
    const r0 = tenureRisk(m, econ, { commitment_months: 0 });
    const r6 = tenureRisk(m, econ, { commitment_months: 6 });
    const r12 = tenureRisk(m, econ, { commitment_months: 12 });
    expect(r0).toBe(0);
    expect(r6).toBeGreaterThan(0);
    expect(r12).toBeGreaterThan(r6);
  });

  it("an index clause takes the covered inputs' risk off the seller, except inside the dead band", () => {
    const fixed = tenureRisk(m, econ, { commitment_months: 12 });
    const full = tenureRisk(m, econ, { commitment_months: 12, price_adjustment: dram });
    const half = tenureRisk(m, econ, { commitment_months: 12, price_adjustment: { ...dram, pass_through_pct: 0.5 } });
    const noBand = tenureRisk(m, econ, { commitment_months: 12, price_adjustment: { ...dram, band_pct: 0 } });
    expect(full).toBeLessThan(half);
    expect(half).toBeLessThan(fixed);
    expect(noBand).toBeLessThan(full);
  });

  it("lowers seller utility for a fixed long-term price, and the clause recovers most of it", () => {
    const ctx = ctxB2B();
    const spot = evaluate(m, ctx, b2b()).utility.total;
    const fixed12 = evaluate(m, ctx, b2b({ commitment_months: 12 })).utility.total;
    const indexed12 = evaluate(m, ctx, b2b({ commitment_months: 12, price_adjustment: { index_id: "idx_semis_ppi", pass_through_pct: 1, band_pct: 0.02 } })).utility.total;
    expect(fixed12).toBeLessThan(spot);
    expect(indexed12).toBeGreaterThan(fixed12);
  });

  it("gate: clauses only on published indices, only over a term, only in B2B", () => {
    const ctx = ctxB2B();
    const bad = checkTerms(m, ctx, b2b({ commitment_months: 6, price_adjustment: { index_id: "idx_unpublished", pass_through_pct: 1, band_pct: 0 } }));
    expect(bad.breaches).toContain("TERMS_INCOHERENT");
    const spot = checkTerms(m, ctx, b2b({ price_adjustment: { index_id: "idx_dram_contract", pass_through_pct: 1, band_pct: 0 } }));
    expect(spot.breaches).toContain("TERMS_INCOHERENT");
    // Aluminium is a cost input but not published as a contract index: a buyer naming it breaks protocol.
    const env = makeEnvelope({
      deal_id: "deal_test0000001",
      mode: "B2B",
      round_number: 1,
      sender: "BUYER",
      action: "OFFER",
      terms: b2b({ commitment_months: 6, price_adjustment: { index_id: "idx_aluminium", pass_through_pct: 1, band_pct: 0 } }),
      rationale_code: null,
    });
    expect(checkInbound(ctx, env, 1, null, []).violation).toBe("INVALID_PRICE_INDEX");
  });

  it("a market spike above the rate card produces a MARKET_REPRICE counter above sticker", () => {
    const ctx = ctxB2B({ book: shocked(market, 0.45, NOW) });
    expect(checkTerms(m, ctx, b2b({ net_days: 0, upfront_pct: 1, settlement_rail: "INSTANT_BANK" })).pass).toBe(false);
    const res = generateCounters(m, ctx, b2b({ unit_price: 1_100_00 }), 0.78);
    const reprice = res.candidates.find((c) => c.kind === "REPRICE");
    expect(reprice).toBeDefined();
    expect(reprice!.rationale).toBe("MARKET_REPRICE");
    expect(reprice!.terms.unit_price).toBeGreaterThan(1_176_00);
    for (const c of res.candidates) expect(checkTerms(m, ctx, c.terms).pass).toBe(true);
  });
});

describe("relationship tenure", () => {
  it("rolls verified orders up by quarter, group-wide, with QoQ change", () => {
    const r = relationshipOf("buyer_acme_automation");
    expect(r.group_id).toBe("grp_acme");
    // The subsidiary inherits the group's ~2.4 years of history.
    expect(r.tenure_months).toBeGreaterThan(24);
    expect(r.quarters.length).toBe(8);
    expect(r.quarters.at(-1)!.quarter).toBe(quarterOf(NOW));
    const complete = r.quarters.slice(0, -1);
    expect(r.qoq_units_change).toBeCloseTo(complete.at(-1)!.units / complete.at(-2)!.units - 1, 4);
    expect(r.lifetime_gross).toBeGreaterThan(0);
  });

  it("earns relationship pricing for clean, long-standing tier-A accounts only", () => {
    const acme = relationshipOf("buyer_acme_robotics");
    expect(loyaltyDiscount(m, ctxB2B({ relationship: acme }))).toBeCloseTo(0.01, 6); // 2 full years × 0.5%
    expect(loyaltyDiscount(m, ctxB2B({ relationship: acme, tier: "B" }))).toBe(0);
    expect(loyaltyDiscount(m, ctxB2B({ relationship: { ...acme, late_rate: 0.3 } }))).toBe(0);
    expect(loyaltyDiscount(m, ctxB2B())).toBe(0);
    // Loyalty adds to (not replaces) the early-pay authorization.
    const runway = { ...m, b2b: { ...m.b2b, liquidity_mode: "RUNWAY" as const } };
    const net0 = { net_days: 0 as const, upfront_pct: 1 };
    expect(authorizedDiscount(runway, ctxB2B({ relationship: acme, mandate: runway }), net0)).toBeCloseTo(authorizedDiscount(runway, ctxB2B({ mandate: runway }), net0) + 0.01, 6);
  });

  it("new buyers have no relationship with this seller even with network history", () => {
    const volt = relationshipOf("buyer_volt_resale");
    expect(volt).toMatchObject({ tenure_months: 0, quarters: [], qoq_units_change: null, first_order_at: null });
  });
});

describe("dependent network", () => {
  it("group credit: open invoices across the group cap new credit, deposits restore it", () => {
    const tight = ctxB2B({ exposure: exposure({ group_open_credit: m.b2b.group_credit_limit - 50_000_00 }) });
    expect(checkTerms(m, tight, b2b()).breaches).toContain("CREDIT_LIMIT_BREACH");
    expect(checkTerms(m, tight, b2b({ net_days: 0, upfront_pct: 1, settlement_rail: "INSTANT_BANK" })).breaches).not.toContain("CREDIT_LIMIT_BREACH");
    const res = generateCounters(m, tight, b2b(), 0.7);
    expect(res.candidates.length).toBeGreaterThan(0);
    for (const c of res.candidates) expect(c.evaluation.credit_ok).toBe(true);
    expect(res.candidates.some((c) => c.rationale === "CREDIT_LIMIT")).toBe(true);
  });

  it("shared capacity: a scarcity premium as the quarter fills, and a smaller counter when it's full", () => {
    const cap = m.b2b.capacity_per_quarter[GW]!;
    const calm = evaluate(m, ctxB2B({ exposure: exposure({ listing_committed_units: 0 }) }), b2b());
    const busy = evaluate(m, ctxB2B({ exposure: exposure({ listing_committed_units: Math.round(cap * 0.85) }) }), b2b());
    expect(calm.scarcity_pct).toBe(0);
    expect(busy.scarcity_pct).toBeGreaterThan(0);
    expect(busy.utility.total).toBeLessThan(calm.utility.total);

    const full = ctxB2B({ exposure: exposure({ listing_committed_units: cap - 80 }) });
    expect(checkTerms(m, full, b2b()).breaches).toContain("CAPACITY_BREACH");
    const res = generateCounters(m, full, b2b(), 0.6);
    expect(res.candidates.length).toBeGreaterThan(0);
    for (const c of res.candidates) expect(c.terms.quantity).toBeLessThanOrEqual(80);
    expect(res.candidates[0]!.rationale).toBe("CAPACITY_CONSTRAINED");
  });
});

describe("multi-month quotes", () => {
  async function round(req: Omit<RoundRequest, "listing" | "complements" | "underwriting" | "buyer_id" | "deal_id">, now: Date, book: MarketBook) {
    const uw = underwrite(statsFromHistory(SEED_BUYERS.find((b) => b._id === "buyer_acme_robotics")!.history));
    return decideRound(
      { mandate: m, model: deterministicModel(), signer: await testSigner(), now, market: book },
      { deal_id: "deal_quote000001", buyer_id: "buyer_acme_robotics", listing: gateway, complements: [], underwriting: { tier: uw.tier, stats: uw.stats }, ...req },
    );
  }
  const offer = makeEnvelope(
    { deal_id: "deal_quote000001", mode: "B2B", round_number: 1, sender: "BUYER", action: "OFFER", terms: b2b({ unit_price: 1_100_00 }), rationale_code: null },
    NOW,
  );

  it("seller counters are firm quotes with a validity; buyers can't set one", async () => {
    const r1 = await round({ inbound: offer, history: [] }, NOW, market);
    expect(r1.outbound?.action).toBe("COUNTER_OFFER");
    expect(new Date(r1.outbound!.valid_until!).getTime()).toBe(NOW.getTime() + m.b2b.quote_validity_days * DAY);
    expect(r1.decision.market?.quote_valid_until).toBe(r1.outbound!.valid_until);
    expect(EnvelopeSchema.safeParse({ ...offer, valid_until: NOW.toISOString() }).success).toBe(false);
  });

  it("a valid quote is honoured at the prices it was issued on, even after a market spike", async () => {
    const r1 = await round({ inbound: offer, history: [] }, NOW, market);
    const later = new Date(NOW.getTime() + 3 * DAY);
    const spiked = shocked(market, 0.45, new Date(NOW.getTime() + DAY));
    const accept = makeEnvelope({ deal_id: offer.deal_id, mode: "B2B", round_number: 2, sender: "BUYER", action: "ACCEPT", terms: r1.outbound!.terms, rationale_code: "BUYER_ACCEPTS" }, later);
    const r2 = await round({ inbound: accept, history: [offer, r1.outbound!] }, later, spiked);
    expect(r2.status).toBe("AGREED");
    expect(r2.decision.market?.priced_as_of).toBe(r1.outbound!.issued_at);
    expect(r2.decision.market?.quote_expired).toBe(false);
  });

  it("an expired quote is re-priced at today's market instead of signed", async () => {
    const r1 = await round({ inbound: offer, history: [] }, NOW, market);
    const later = new Date(NOW.getTime() + (m.b2b.quote_validity_days + 5) * DAY);
    const spiked = shocked(market, 0.45, new Date(NOW.getTime() + DAY));
    const accept = makeEnvelope({ deal_id: offer.deal_id, mode: "B2B", round_number: 2, sender: "BUYER", action: "ACCEPT", terms: r1.outbound!.terms, rationale_code: "BUYER_ACCEPTS" }, later);
    const r2 = await round({ inbound: accept, history: [offer, r1.outbound!] }, later, spiked);
    expect(r2.status).toBe("NEGOTIATING");
    expect(r2.agreement).toBeNull();
    expect(r2.outbound?.rationale_code).toBe("MARKET_REPRICE");
    expect(r2.outbound!.terms!.unit_price).toBeGreaterThan(r1.outbound!.terms!.unit_price);
    expect(r2.decision.market?.quote_expired).toBe(true);
  });

  it("an expired quote the market hasn't moved against is still signed", async () => {
    const r1 = await round({ inbound: offer, history: [] }, NOW, market);
    const later = new Date(NOW.getTime() + (m.b2b.quote_validity_days + 5) * DAY);
    const accept = makeEnvelope({ deal_id: offer.deal_id, mode: "B2B", round_number: 2, sender: "BUYER", action: "ACCEPT", terms: r1.outbound!.terms, rationale_code: "BUYER_ACCEPTS" }, later);
    const r2 = await round({ inbound: accept, history: [offer, r1.outbound!] }, later, market);
    expect(r2.status).toBe("AGREED");
  });
});

describe("negotiations with the market, relationship and network", () => {
  it("a 12-month frame agreement closes on an index-linked price, and the signature covers the clause", async () => {
    const { last, history, signer } = await negotiate(FRAME_PROFILE, m, { market, relationship: relationshipOf(FRAME_PROFILE.buyer_id) });
    expect(last.status).toBe("AGREED");
    const terms = last.agreement!.agreement.terms;
    expect(terms.commitment_months).toBe(12);
    expect(terms.price_adjustment).toBeDefined();
    expect((gateway.price_indices ?? []).map((i) => i.id)).toContain(terms.price_adjustment!.index_id);
    expect(history.some((e) => e.sender === "SELLER" && e.rationale_code === "INDEX_LINKED_PRICING")).toBe(true);
    expect(await verifyEd25519(signer.publicKeyHex, last.agreement!.agreement, last.agreement!.signature)).toBe(true);
    // Tampering with the clause breaks the signature.
    const tampered = { ...last.agreement!.agreement, terms: { ...terms, price_adjustment: { ...terms.price_adjustment!, pass_through_pct: 0.05 } } };
    expect(await verifyEd25519(signer.publicKeyHex, tampered, last.agreement!.signature)).toBe(false);
    expect(last.decision.market?.index_clause).toContain(terms.price_adjustment!.index_id);
  });

  it("a long-standing account gets relationship pricing in a cash-rich mandate", async () => {
    const { history } = await negotiate(ACME_PROFILE, m, { market, relationship: relationshipOf("buyer_acme_robotics") });
    const firstCounter = history.find((e) => e.sender === "SELLER")!;
    expect(firstCounter.rationale_code).toBe("RELATIONSHIP_PRICING");
    expect(firstCounter.terms!.unit_price).toBeLessThan(1_176_00);
  });

  it("revealed preference: levers the buyer pushed back on", () => {
    const seller = (terms: Terms, round: number, rationale: Envelope["rationale_code"] = "EARLY_PAY_INCENTIVE") =>
      makeEnvelope({ deal_id: "deal_test0000001", mode: "B2B", round_number: round, sender: "SELLER", action: "COUNTER_OFFER", terms, rationale_code: rationale });
    const buyer = (terms: Terms, round: number) => makeEnvelope({ deal_id: "deal_test0000001", mode: "B2B", round_number: round, sender: "BUYER", action: "COUNTER_OFFER", terms, rationale_code: null });
    const clause = { index_id: "idx_dram_contract", pass_through_pct: 1, band_pct: 0.02 };
    const hist = [buyer(b2b({ commitment_months: 12 }), 1), seller(b2b({ net_days: 0, upfront_pct: 1, commitment_months: 12, price_adjustment: clause }), 1)];
    const r = resistedLevers(hist, buyer(b2b({ commitment_months: 12 }), 2));
    expect(r).toEqual({ upfront: 0, commitment: null, index_clause: true });
    // Deposits demanded by underwriting are not a preference the buyer can resist.
    const forced = resistedLevers([buyer(b2b(), 1), seller(b2b({ net_days: 0, upfront_pct: 1 }), 1, "ESCROW_REQUIRED")], buyer(b2b(), 2));
    expect(forced.upfront).toBeNull();
  });
});

describe("negotiation memory", () => {
  class FakeMemory implements NegotiationMemoryPort {
    facts: string[] = [];
    queries: RecallQuery[] = [];
    async recall(q: RecallQuery) {
      this.queries.push(q);
      return "- Acme Group conceded commitment length before price in past deals.\n- Volumes grew quarter over quarter.";
    }
    record(facts: string[]) {
      this.facts.push(...facts);
      return facts.length;
    }
  }

  it("recalls a brief for the strategist and writes structured facts with no private numbers", async () => {
    const memory = new FakeMemory();
    const relationship = relationshipOf(FRAME_PROFILE.buyer_id);
    const { responses } = await negotiate(FRAME_PROFILE, m, { market, relationship, memory });
    expect(memory.queries[0]).toMatchObject({ buyer_id: FRAME_PROFILE.buyer_id, group_id: "grp_acme" });
    const counter = responses.find((r) => r.decision.outcome === "COUNTER")!;
    expect(counter.decision.memory).toMatchObject({ recalled: true });
    expect(counter.decision.memory!.brief_chars).toBeGreaterThan(0);

    // Quarterly rollups (once), each round, and the signed agreement.
    expect(memory.facts.some((f) => f.includes(relationship.quarters.at(-2)!.quarter))).toBe(true);
    expect(memory.facts.some((f) => f.includes("signed deal"))).toBe(true);
    const econ = resolveItem(m.items[GW]!, market, NOW);
    const privateNumbers = [m.items[GW]!.floor, m.items[GW]!.unit_cost, econ.unit_cost, econ.floor, m.b2b.group_credit_limit].map((c) => (c / 100).toFixed(2));
    for (const f of memory.facts) for (const n of privateNumbers) expect(f, f).not.toContain(n.replace(/\B(?=(\d{3})+(?!\d))/g, ","));
    for (const f of memory.facts) for (const feed of Object.values(market.feeds)) expect(f).not.toContain(feed.partner ?? "\u0000");
  });

  it("parses the shapes Cognee search returns and drops empty answers", () => {
    expect(briefFrom([{ search_result: ["- grew 16% QoQ", "- accepts index clauses"] }])).toBe("- grew 16% QoQ\n- accepts index clauses");
    expect(briefFrom(["no history"])).toBeNull();
    expect(briefFrom([])).toBeNull();
    expect(briefFrom("x".repeat(5_000))!.length).toBe(1_200);
  });
});
