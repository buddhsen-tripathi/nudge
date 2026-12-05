/**
 * The autonomous season: every party's agent working its tenders month by month, from the first
 * retail order to delivery.
 *
 * Each month:
 *   - realized index prices move (seeded path plus scenario shocks); every agent sees only the past
 *   - planned tenders whose dependencies are awarded get issued, sized from the award they follow
 *   - each open tender is quoted by its bidders: a full negotiation between the buyer's agent (briefed
 *     from its projected should-cost range and budget) and the supplier's vault engine (pricing the
 *     contract term's input drift and volatility, capacity, liquidity)
 *   - the buyer's autopilot books the best quote if it lands inside the projected range (as a pilot
 *     order first when the tender asks for one), escalates to the operator if it is above the range but
 *     within budget, and re-tenders otherwise
 *   - pilots complete; a failed pilot falls back to the next-best bid
 *   - index-linked contracts re-price on shocks; deliveries settle
 *
 * Deterministic for a given world and scenario, and fast: no artificial delays, the clock is simulated.
 */
import { buyerAccepts, newBuyerState, nextBuyerEnvelope, type BuyerAgentConfig, type BuyerState } from "../../shared/buyer-agent.ts";
import type { Listing } from "../../shared/catalog.ts";
import { makeEnvelope, type Envelope, type Terms } from "../../shared/envelope.ts";
import { quarterOf } from "../../shared/relationship.ts";
import { canonicalJson, toHex } from "../../shared/signing.ts";
import type {
  AgentPlan,
  Award,
  Band,
  Bid,
  CostLine,
  PartyDef,
  PartyOutlook,
  ProductDef,
  ProductOutlook,
  SeasonEvent,
  SeasonResult,
  SeasonScenario,
  TenderDef,
  TenderRange,
  TenderRun,
  WorldDef,
  LiveEvent,
  IndexHeadlines,
} from "../../shared/world-api.ts";
import { headlineNotes } from "./headlines.ts";
import { DeterministicBrain, type Brain, type BuyerOption, type BuyerPlan, type SellerPlan } from "./brains.ts";
import { recallQuestion, visibleTo } from "./season-memory.ts";
import { decideRound } from "../engine.ts";
import type { VaultSigner } from "../keys.ts";
import type { SellerMandate } from "../mandate.ts";
import { defaultMandate } from "../mandate.ts";
import type { Feed, MarketBook, Observation } from "../market.ts";
import { resolveItem } from "../market.ts";
import { z } from "zod";
import { marketPaths } from "./market-model.ts";
import { estimate, estimateView, projectCost, projectFeed, roundBand, type MarketEstimate } from "./projection.ts";

/** A scenario as the console sends it: shocks to replay, operator approvals, liquidity overrides. */
export const SeasonRequest = z.object({
  seed: z.number().int().min(1).max(1_000_000),
  shocks: z
    .array(z.object({ month: z.number().int().min(1).max(24), index: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/), pct: z.number().min(-0.8).max(3), label: z.string().min(1).max(160) }))
    .max(12),
  approvals: z.array(z.string().regex(/^[a-z][a-z0-9_]{2,63}$/)).max(32),
  liquidity: z.record(z.string(), z.enum(["CASH_RICH", "RUNWAY"])),
});

/** Quotes this close above the range top still count as in range (rounding). */
const RANGE_SLACK = 0.005;
const RETENDER_STEP = 0.03;

// ---------------------------------------------------------------------------
// Clock and market path
// ---------------------------------------------------------------------------

function monthDate(start: Date, k: number): Date {
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k, 1));
}

// ---------------------------------------------------------------------------
// Season state
// ---------------------------------------------------------------------------

interface TenderState {
  def: TenderDef;
  run: TenderRun;
  retenders: number;
  /** Agreed quotes from the latest round of bids, best first (pilot fallbacks come from here). */
  standby: Bid[];
  blockedReported: boolean;
}

interface Ctx {
  world: WorldDef;
  scenario: SeasonScenario;
  start: Date;
  /** Months of history before month 0. */
  H: number;
  paths: Map<string, { values: number[] }>;
  spillovers: SeasonResult["market"]["spillovers"];
  books: Map<number, MarketBook>;
  estimates: Map<number, MarketEstimate>;
  parties: Map<string, PartyDef>;
  tenders: Map<string, TenderState>;
  events: SeasonEvent[];
  brain: Brain;
  runId: string;
  onEvent: (e: LiveEvent) => void;
  /** Long-term recall per party and tender (asked once per run). */
  recalls: Map<string, Promise<string | null>>;
  recallCount: number;
  strategistCalls: number;
  signer: VaultSigner;
  dealSeq: number;
  /** Real-world headlines per index (live runs only). */
  headlines: IndexHeadlines | null;
}

const fmt = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pctFmt = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;

function party(ctx: Ctx, id: string): PartyDef {
  const p = ctx.parties.get(id);
  if (!p) throw new Error(`unknown party ${id}`);
  return p;
}
function product(p: PartyDef, id: string): ProductDef {
  const x = p.products.find((q) => q.id === id);
  if (!x) throw new Error(`${p.id} has no product ${id}`);
  return x;
}
const tenderFeedId = (tenderId: string) => `tnd_${tenderId}`.replace(/[^a-z0-9_]/g, "_");
const feedOf = (input: CostLine["input"]) => (input.kind === "index" ? input.id : tenderFeedId(input.id));
const isLive = (s: TenderRun["status"]) => s === "AWARDED" || s === "DELIVERING" || s === "DELIVERED";

function emit(ctx: Ctx, e: SeasonEvent) {
  ctx.events.push(e);
  ctx.onEvent({ t: "event", event: e });
}

/** Index-clause price factor for a contract signed at `from` and settled at `to`. */
function clauseFactor(ctx: Ctx, t: Terms, from: number, to: number): number {
  const c = t.price_adjustment;
  if (!c) return 1;
  const path = ctx.paths.get(c.index_id);
  if (!path) return 1;
  const move = path.values[to + ctx.H]! / path.values[from + ctx.H]! - 1;
  const outside = Math.sign(move) * Math.max(0, Math.abs(move) - c.band_pct);
  return 1 + c.pass_through_pct * outside;
}

// ---------------------------------------------------------------------------
// Market books: what a party can see at month m
// ---------------------------------------------------------------------------

function indexBook(ctx: Ctx, m: number): MarketBook {
  const hit = ctx.books.get(m);
  if (hit) return hit;
  const feeds: Record<string, Feed> = {};
  for (const def of ctx.world.indices) {
    const path = ctx.paths.get(def.id)!;
    const observations: Observation[] = [];
    for (let k = -ctx.H; k <= m; k++) observations.push({ at: monthDate(ctx.start, k).toISOString(), value: path.values[k + ctx.H]! });
    feeds[def.id] = { id: def.id, kind: "INDEX", name: def.name, unit: def.unit, observations };
  }
  const book = { version: 1, updated_at: monthDate(ctx.start, m).toISOString(), feeds };
  ctx.books.set(m, book);
  return book;
}

/** The market as estimated from public index prices up to month m (same for every party). */
function indexEstimate(ctx: Ctx, m: number): MarketEstimate {
  let e = ctx.estimates.get(m);
  if (!e) {
    e = estimate(indexBook(ctx, m), monthDate(ctx.start, m));
    ctx.estimates.set(m, e);
  }
  return e;
}

const deliveryMid = (d: TenderDef["delivery"]) => d.start_month + (d.months - 1) / 2;

/** The buyer's should-cost band for a tender, priced for its delivery window as seen at month k. */
function shouldCost(ctx: Ctx, def: TenderDef, k: number): Band {
  const lines = def.should_cost.lines.map((l) => ({ feed: feedOf(l.input), qty: l.qty }));
  const sc = projectCost(indexEstimate(ctx, k), def.should_cost.fixed, lines, Math.max(0, deliveryMid(def.delivery) - k));
  const f = 1 + def.should_cost.fair_margin;
  return { p10: sc.p10 * f, p50: sc.p50 * f, p90: sc.p90 * f };
}

/**
 * Index feeds plus one PARTNER feed per tender this party buys under: the contracted price once
 * awarded (index-adjusted), otherwise the party's own fair-price projection for it as of each month.
 * That history is what gives an unbought input a trend and a volatility.
 */
function partyBook(ctx: Ctx, partyId: string, m: number): MarketBook {
  const base = indexBook(ctx, m);
  const feeds = { ...base.feeds };
  for (const ts of ctx.tenders.values()) {
    if (ts.def.buyer !== partyId) continue;
    const observations: Observation[] = [];
    for (let k = -ctx.H; k <= m; k++) {
      const at = monthDate(ctx.start, k).toISOString();
      const award = ts.run.award;
      if (award && isLive(ts.run.status) && award.month <= k) {
        observations.push({ at, value: award.terms.unit_price * clauseFactor(ctx, award.terms, award.month, k) });
      } else {
        observations.push({ at, value: shouldCost(ctx, ts.def, Math.max(k, -ctx.H + 1)).p50 });
      }
    }
    const id = tenderFeedId(ts.def.id);
    feeds[id] = { id, kind: "PARTNER", name: ts.def.title, unit: "unit", partner: ts.run.award?.bidder ?? "unawarded", observations };
  }
  return { ...base, feeds };
}

/** A party's market estimate at month k: the indices plus its own contract prices. */
const partyEstimate = (ctx: Ctx, partyId: string, k: number) => estimate(partyBook(ctx, partyId, k), monthDate(ctx.start, k));

function productCost(p: ProductDef, est: MarketEstimate, horizon: number) {
  return projectCost(
    est,
    p.cost.fixed,
    p.cost.lines.map((l) => ({ feed: feedOf(l.input), qty: l.qty })),
    horizon,
  );
}

// ---------------------------------------------------------------------------
// One negotiation: buyer agent ↔ supplier vault engine
// ---------------------------------------------------------------------------

async function throwawaySigner(): Promise<VaultSigner> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    publicKeyHex: toHex((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    sign: async (p) => toHex(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(canonicalJson(p)))),
  };
}

function committedUnits(ctx: Ctx, sellerId: string, productId: string): number {
  let units = 0;
  for (const ts of ctx.tenders.values()) {
    const a = ts.run.award;
    if (a && a.bidder === sellerId && a.product === productId && (isLive(ts.run.status) || ts.run.status === "PILOT")) units += ts.run.quantity ?? 0;
  }
  return units;
}

function sellerMandate(ctx: Ctx, s: PartyDef, p: ProductDef, listingId: string, spotCost: number, qty: number, term: number): SellerMandate {
  const sell = s.selling!;
  const base = defaultMandate(s.id);
  return {
    ...base,
    target_utility: sell.target_utility,
    min_margin_pct: sell.min_margin,
    liquidity_mode: ctx.scenario.liquidity[s.id] ?? s.liquidity,
    standard_net_days: 30,
    upfront_levels: [0, 0.25, 0.5, 1],
    // The tender fixes the delivery term: suppliers price it, they can't shorten it away.
    commitment_levels: [term],
    volume_target: qty,
    quote_validity_days: 30,
    tenure_risk_z: sell.tenure_risk_z,
    group_credit_limit: 10_000_000_000_000,
    capacity_per_quarter: { [listingId]: p.capacity_per_quarter },
    scarcity_threshold: sell.scarcity_threshold,
    scarcity_premium_max: sell.scarcity_premium_max,
    loyalty_discount_per_year: 0,
    loyalty_discount_max: 0,
    competitive_discount_max: sell.competitive_discount,
    items: {
      [listingId]: {
        unit_cost: spotCost,
        floor: Math.round(spotCost * (1 + sell.floor_cushion)),
        cost_model: { fixed: p.cost.fixed, components: p.cost.lines.map((l) => ({ feed_id: feedOf(l.input), qty: l.qty })) },
      },
    },
    rail_fee_pct: { INSTANT_BANK: 0, SCHEDULED_INVOICE: 0 },
  };
}

const effectiveUnit = (b: PartyDef, t: Terms) => t.unit_price * (1 - b.buying!.money_rate * (((1 - t.upfront_pct) * t.net_days) / 365));

function termsLine(t: Terms): string {
  const pay = t.net_days === 0 ? "prepaid" : `Net-${t.net_days}${t.upfront_pct > 0 ? ` · ${Math.round(t.upfront_pct * 100)}% up` : ""}`;
  const clause = t.price_adjustment ? ` · ${Math.round(t.price_adjustment.pass_through_pct * 100)}% ${t.price_adjustment.index_id.replace(/^idx_/, "").replaceAll("_", " ")}-linked` : "";
  return `${fmt(t.unit_price)} · ${pay}${clause}`;
}

interface TenderPlans {
  buyer: BuyerPlan;
  sellers: Map<string, SellerPlan>;
  recall: Map<string, string | null>;
}

const STANCE = { hold: 0.03, standard: 0, sharpen: -0.03 } as const;
const CONCEDE = { none: 0, standard: 1, eager: 1.5 } as const;
const PACE = { slow: (s: number) => s * 0.75, standard: (s: number) => s, fast: (s: number) => Math.min(1, s * 1.25 + 0.05) } as const;

const dollars = (c: number) => Math.round(c) / 100;

/** The buyer's possible moves this round: the autopilot default plus faster/slower concessions, accept, walk. */
function buyerOptions(config: BuyerAgentConfig, state: BuyerState, listing: Listing, dealId: string, buyerId: string, sellerEnv: Envelope | null) {
  const out: Array<{ option: BuyerOption; env: Envelope | null; state: BuyerState }> = [];
  const variant = (id: string, label: string, cfg: BuyerAgentConfig) => {
    const st: BuyerState = { ...state };
    const env = nextBuyerEnvelope({ buyer_id: buyerId, config: cfg }, st, listing, dealId, sellerEnv);
    if (!env) return;
    const price = env.terms ? dollars(env.terms.unit_price) : null;
    if (out.some((o) => o.option.action === env.action && o.option.price === price)) return;
    out.push({ option: { id, action: env.action as BuyerOption["action"], price, label }, env, state: st });
  };
  variant("default", "Autopilot's scheduled move", config);
  if (!sellerEnv) return out;
  variant("small_step", "Concede less than scheduled (hold firmer)", { ...config, concession: config.concession.map((x) => x * 0.6) });
  variant("big_step", "Concede more than scheduled (close the gap faster)", { ...config, concession: config.concession.map((x) => Math.min(1, x * 1.4 + 0.05)) });
  const counter = sellerEnv.action === "COUNTER_OFFER" ? sellerEnv.terms : null;
  const round = state.round + 1;
  if (counter && buyerAccepts(config, counter) && !out.some((o) => o.option.action === "ACCEPT")) {
    const env = makeEnvelope({ deal_id: dealId, round_number: round, sender: "BUYER", action: "ACCEPT", terms: counter, rationale_code: "BUYER_ACCEPTS" });
    out.push({ option: { id: "accept", action: "ACCEPT", price: dollars(counter.unit_price), label: "Accept the supplier's offer now (inside the autopilot limit)" }, env, state: { ...state, round, lastSellerTerms: counter } });
  }
  if (counter && round >= 2 && !out.some((o) => o.option.action === "WALK_AWAY")) {
    const env = makeEnvelope({ deal_id: dealId, round_number: round, sender: "BUYER", action: "WALK_AWAY", terms: null, rationale_code: "BUYER_BUDGET_LIMIT" });
    out.push({ option: { id: "walk", action: "WALK_AWAY", price: null, label: "Walk away from this supplier this month" }, env, state: { ...state, round } });
  }
  return out;
}

async function negotiate(ctx: Ctx, ts: TenderState, bidder: { party: string; product: string }, m: number, plans: TenderPlans): Promise<Bid> {
  const def = ts.def;
  const range = ts.run.range!;
  const qty = ts.run.quantity!;
  const buyer = party(ctx, def.buyer);
  const seller = party(ctx, bidder.party);
  const prod = product(seller, bidder.product);
  const now = monthDate(ctx.start, m);
  const book = partyBook(ctx, seller.id, m);
  const horizon = Math.max(0, deliveryMid(def.delivery) - m);
  const projected = productCost(prod, estimate(book, now), horizon);
  const listingId = `lst_${seller.id}_${prod.id}`;
  const spot = resolveItem({ unit_cost: 1, floor: 1, cost_model: { fixed: prod.cost.fixed, components: prod.cost.lines.map((l) => ({ feed_id: feedOf(l.input), qty: l.qty })) } }, book, now).unit_cost;
  const sp = plans.sellers.get(seller.id)!;
  const bp = plans.buyer;
  const sticker = Math.round(projected.p50 * (1 + prod.list_markup + STANCE[sp.stance]));
  const indexDef = prod.index_id ? ctx.world.indices.find((i) => i.id === prod.index_id) : undefined;
  const listing: Listing = {
    _id: listingId,
    seller_id: seller.id,
    title: prod.title,
    sku: prod.sku,
    category: seller.role,
    currency: "USD",
    list_price: sticker,
    rate_card: [{ min_qty: 1, unit_price: sticker }],
    inventory: prod.capacity_per_quarter * 4,
    listed_at: now.toISOString(),
    accepted_rails: ["INSTANT_BANK", "SCHEDULED_INVOICE"],
    offer_band: { min_pct: 0.3, max_pct: 1.6 },
    price_indices: indexDef ? [{ id: indexDef.id, name: indexDef.name }] : [],
  };
  const term = Math.min(36, Math.max(1, def.delivery.start_month + def.delivery.months - m));
  const base = sellerMandate(ctx, seller, prod, listingId, spot, qty, term);
  const mandate: SellerMandate = { ...base, competitive_discount_max: Math.min(0.5, (base.competitive_discount_max ?? 0) * CONCEDE[sp.concede]) };
  const buy = buyer.buying!;
  const standardOpen = Math.max(Math.round(sticker * 0.32), Math.round(Math.min(range.low, range.ceiling * 0.9)));
  const opening = bp.anchor === "firm" ? Math.round(standardOpen * 0.94) : bp.anchor === "soft" ? Math.max(standardOpen, Math.round(range.fair * 0.97)) : standardOpen;
  const config: BuyerAgentConfig = {
    listing_id: listingId,
    quantity: qty,
    unit_price: Math.min(opening, range.ceiling),
    net_days: buy.net_days,
    upfront_pct: buy.net_days === 0 ? 1 : 0,
    commitment_months: term,
    max_effective_unit: range.ceiling,
    money_rate: buy.money_rate,
    max_commitment_months: 36,
    max_upfront_pct: buy.max_upfront,
    accepts_index_clause: buy.accepts_index && !!def.index_id && def.index_id === prod.index_id,
    concession: buy.concession.map(PACE[bp.pace]),
    max_rounds: buy.max_rounds,
    patient: true,
  };

  ctx.dealSeq += 1;
  const dealId = `deal_season${ctx.dealSeq.toString().padStart(4, "0")}${m.toString().padStart(2, "0")}`;
  const history: Envelope[] = [];
  let state = newBuyerState();
  const rounds: Bid["rounds"] = [];
  let sellerEnv: Envelope | null = null;
  let outcome: Bid["outcome"] = "NEGOTIATING";
  let terms: Terms | null = null;
  const committed = Math.round(prod.baseline_load * prod.capacity_per_quarter) + committedUnits(ctx, seller.id, prod.id);
  const sellerRecall = plans.recall.get(seller.id) ?? null;
  const memoryPort = sellerRecall ? { recall: async () => sellerRecall, record: () => 0 } : null;
  for (let i = 0; i < 12; i++) {
    const options = buyerOptions(config, state, listing, dealId, buyer.id, sellerEnv);
    if (!options.length) break;
    let pick = options[0]!;
    let buyerNote: string;
    let buyerSource: AgentPlan["source"] = "deterministic";
    if (!sellerEnv) {
      buyerNote = `We open at ${fmt(pick.env!.terms!.unit_price)} (${bp.anchor} anchor; fair is ${fmt(range.fair)}, autopilot limit ${fmt(range.ceiling)}).`;
    } else {
      const move = await ctx.brain.buyerMove({
        run: ctx.runId,
        deal: dealId,
        party: { id: buyer.id, name: buyer.name },
        seller: { id: seller.id, name: seller.name },
        tender: def.title,
        round: state.round + 1,
        max_rounds: config.max_rounds,
        plan: bp,
        autopilot_limit: dollars(range.ceiling),
        history: rounds.map((r) => ({ round: r.round, buyer: r.buyer === null ? null : dollars(r.buyer), seller: r.seller === null ? null : dollars(r.seller), seller_terms: r.seller_terms })),
        seller_last: sellerEnv.terms ? termsLine(sellerEnv.terms) : sellerEnv.action,
        options: options.map((o) => o.option),
        recall: plans.recall.get(buyer.id) ?? null,
      });
      pick = options.find((o) => o.option.id === move.id) ?? pick;
      buyerNote = move.note;
      buyerSource = move.source;
    }
    state = pick.state;
    const inbound = pick.env!;
    const res = await decideRound(
      { mandate, model: ctx.brain.model, signer: ctx.signer, market: book, memory: memoryPort, now },
      {
        deal_id: dealId,
        buyer_id: buyer.id,
        listing,
        underwriting: { tier: "A", stats: { completed_deals: 40, late_invoices: 0, returns: 0, disputes: 0, chargebacks: 0, total_deals: 40 } },
        inbound,
        history: [...history],
        exposure: { quarter: quarterOf(monthDate(ctx.start, def.delivery.start_month)), group_open_credit: 0, group_members: [], listing_committed_units: committed },
        tender: { bidders: def.bidders.filter((b) => !ts.run.excluded.includes(b.party)).length },
      },
    );
    ctx.strategistCalls += res.model_calls.length;
    history.push(inbound);
    if (res.outbound) history.push(res.outbound);
    const strategist = res.decision.strategist;
    const sellerNote =
      strategist?.summary && strategist.source === "llm"
        ? strategist.summary
        : res.status === "AGREED"
          ? inbound.action === "ACCEPT"
            ? "Confirmed: the buyer accepted our counter."
            : "Accepted: the offer clears our policy gate and this round's target."
          : res.outbound?.action === "WALK_AWAY"
            ? "Nothing left that clears our gate; we stop here."
            : res.status !== "NEGOTIATING"
              ? "Closed."
              : (strategist?.summary ?? "Counter from our gated shortlist.");
    const round: Bid["rounds"][number] = {
      round: inbound.round_number,
      buyer: inbound.terms?.unit_price ?? null,
      seller: res.outbound?.terms?.unit_price ?? null,
      seller_terms: res.outbound?.terms ? termsLine(res.outbound.terms) : null,
      buyer_action: inbound.action,
      seller_action: res.outbound?.action ?? null,
      buyer_note: buyerNote,
      seller_note: sellerNote,
      buyer_source: buyerSource,
      seller_source: strategist?.source === "llm" ? "llm" : "deterministic",
    };
    rounds.push(round);
    ctx.onEvent({ t: "round", tender: def.id, month: m, bidder: seller.id, round });
    outcome = res.status;
    if (res.agreement) terms = res.agreement.agreement.terms;
    if (res.status !== "NEGOTIATING") break;
    sellerEnv = res.outbound;
  }
  return {
    month: m,
    bidder: seller.id,
    product: prod.id,
    outcome,
    rounds,
    terms,
    effective: terms ? Math.round(effectiveUnit(buyer, terms)) : null,
    seller_cost: roundBand(projected),
  };
}

// ---------------------------------------------------------------------------
// Tender lifecycle
// ---------------------------------------------------------------------------

function budgetFor(ctx: Ctx, def: TenderDef, fair: number, m: number): number {
  const b = def.budget;
  if (b.kind === "retail") return Math.round(b.retail_price * (1 - b.margin));
  // Downstream: what the buyer can afford for this input given the contract it sells under. Any
  // margin above its own minimum is headroom it can spend.
  const down = ctx.tenders.get(b.tender)?.run;
  const buyer = party(ctx, def.buyer);
  const sold = down?.award && down.award.bidder === buyer.id ? down.award : null;
  if (!sold) return Math.round(fair * 1.1);
  const prod = product(buyer, sold.product);
  const cost = productCost(prod, partyEstimate(ctx, buyer.id, m), Math.max(0, deliveryMid(down!.delivery) - m)).p50;
  const headroom = (sold.terms.unit_price * (1 - (buyer.selling?.min_margin ?? 0))) / cost - 1;
  return Math.round(fair * (1 + Math.max(0.02, headroom)));
}

function computeRange(ctx: Ctx, ts: TenderState, m: number): TenderRange {
  const def = ts.def;
  const sc = shouldCost(ctx, def, m);
  const fair = Math.round(sc.p50);
  const budget = budgetFor(ctx, def, fair, m);
  const active = def.bidders.filter((b) => !ts.run.excluded.includes(b.party));
  const single = active.length <= 1;
  const high = Math.round(sc.p90);
  // Autopilot's authority starts at the top of the projected range and widens with each re-tender;
  // in the award month the agent makes a best-and-final up to the hard budget (anything it agrees
  // above the range then needs the operator).
  // An operator approval also authorizes going 10% past budget in that best-and-final.
  const final = m >= def.award_by_month;
  const hardMax = ctx.scenario.approvals.includes(def.id) ? Math.round(budget * 1.1) : budget;
  const ceiling = final ? hardMax : Math.min(budget, Math.round(high * (1 + RETENDER_STEP) ** ts.retenders));
  return { low: Math.round(sc.p10), fair, high, budget, ceiling, single_source: single };
}

/** What autopilot may book without the operator: the widened ceiling before the award month, the range top in it. */
function autopilotLimit(ts: TenderState, m: number): number {
  const r = ts.run.range!;
  return Math.max(r.high, m < ts.def.award_by_month ? r.ceiling : 0) * (1 + RANGE_SLACK);
}

function issue(ctx: Ctx, ts: TenderState, m: number) {
  const def = ts.def;
  const q = def.quantity;
  if (typeof q === "number") ts.run.quantity = q;
  else {
    const src = ctx.tenders.get(q.follows)!.run;
    ts.run.quantity = Math.round((src.quantity ?? 0) * (q.share ?? 1) * (1 + q.buffer));
  }
  ts.run.status = "OPEN";
  ts.run.issued_month = m;
  ts.run.range = computeRange(ctx, ts, m);
  const r = ts.run.range;
  const buyer = party(ctx, def.buyer);
  emit(ctx, {
    month: m,
    kind: "ISSUED",
    party: def.buyer,
    tender: def.id,
    summary: `${buyer.name} tenders ${ts.run.quantity.toLocaleString("en-US")} × ${def.title} for delivery M${def.delivery.start_month}–M${def.delivery.start_month + def.delivery.months - 1}; projects a fair ${fmt(r.fair)} (range ${fmt(r.low)}–${fmt(r.high)})${r.single_source ? ", single source" : ""}`,
  });
}

function award(ctx: Ctx, ts: TenderState, bid: Bid, m: number, by: Award["by"]) {
  const def = ts.def;
  const seller = party(ctx, bid.bidder);
  const prev = ts.run.award?.pilot;
  ts.run.award = { bidder: bid.bidder, product: bid.product, month: m, terms: bid.terms!, effective: bid.effective!, by, pilot: prev ?? null };
  ts.run.status = "AWARDED";
  emit(ctx, {
    month: m,
    kind: "AWARDED",
    party: def.buyer,
    tender: def.id,
    counterparty: bid.bidder,
    price: bid.terms!.unit_price,
    summary: `${party(ctx, def.buyer).name} awards ${def.title} to ${seller.name} at ${termsLine(bid.terms!)}${by === "operator" ? " (approved by operator)" : ""}`,
  });
  emit(ctx, {
    month: m,
    kind: "CAPACITY_RESERVED",
    party: seller.id,
    tender: def.id,
    counterparty: def.buyer,
    summary: `${seller.name} reserves ${(ts.run.quantity ?? 0).toLocaleString("en-US")} units of ${quarterOf(monthDate(ctx.start, def.delivery.start_month))} capacity`,
  });
}

function bookOrAward(ctx: Ctx, ts: TenderState, bid: Bid, m: number, by: Award["by"]) {
  const def = ts.def;
  const seller = party(ctx, bid.bidder);
  if (def.pilot) {
    ts.run.status = "PILOT";
    ts.run.award = {
      bidder: bid.bidder,
      product: bid.product,
      month: m,
      terms: bid.terms!,
      effective: bid.effective!,
      by,
      pilot: { month: m, until: m + def.pilot.months, qty: def.pilot.qty, yield: null, passed: null },
    };
    emit(ctx, {
      month: m,
      kind: "PILOT_BOOKED",
      party: def.buyer,
      tender: def.id,
      counterparty: bid.bidder,
      price: bid.terms!.unit_price,
      summary: `Autopilot books a ${def.pilot.qty.toLocaleString("en-US")}-unit pilot with ${seller.name} at ${termsLine(bid.terms!)}; full award after the pilot`,
    });
  } else award(ctx, ts, bid, m, by);
}

/** What a party's analyst would note about the market for these inputs (from its own estimate). */
function marketNotes(ctx: Ctx, m: number, indexIds: string[]): string[] {
  const est = indexEstimate(ctx, m);
  const name = (id: string) => ctx.world.indices.find((i) => i.id === id)?.name ?? id;
  const notes: string[] = [];
  for (const id of indexIds) {
    const vol = (est.sd.get(id) ?? 0) * Math.sqrt(12);
    const peers = ctx.world.indices.filter((i) => i.id !== id && Math.abs(est.corr(id, i.id)) >= 0.4).map((i) => `${i.name} (ρ ${est.corr(id, i.id).toFixed(2)})`);
    const leads = (est.leads.get(id) ?? []).map((l) => `${name(l.lead)} last month ${pctFmt(Math.exp(est.last.get(l.lead) ?? 0) - 1)} (β ${l.beta.toFixed(2)})`);
    const p = projectFeed(est, id, 3);
    notes.push(
      `${name(id)}: ${fmt(est.spot.get(id)!)} now, ${(vol * 100).toFixed(0)}%/yr vol, 3-month P50 ${fmt(p.p50)}${peers.length ? `; moves with ${peers.join(", ")}` : ""}${leads.length ? `; follows ${leads.join(", ")}` : ""}.`,
    );
  }
  for (const sp of ctx.spillovers.filter((x) => x.month <= m && indexIds.includes(x.target)))
    notes.push(`M${sp.month}: ${name(sp.source)} shock spilled into ${name(sp.target)} (${pctFmt(sp.pct_now)} same month, ${pctFmt(sp.pct_next)} next).`);
  return [...notes.slice(0, 10), ...headlineNotes(ctx.headlines, indexIds, name)];
}

function inputIndices(ctx: Ctx, lines: CostLine[]): string[] {
  const out = new Set<string>();
  for (const l of lines) {
    if (l.input.kind === "index") out.add(l.input.id);
    else for (const x of ctx.tenders.get(l.input.id)!.def.should_cost.lines) if (x.input.kind === "index") out.add(x.input.id);
  }
  return [...out];
}

function seasonNotes(ctx: Ctx, partyId: string, m: number): string[] {
  const buyerOf = (t: string) => ctx.tenders.get(t)?.def.buyer;
  return ctx.events.filter((e) => e.month <= m && e.kind !== "CAPACITY_RESERVED" && visibleTo(e, partyId, buyerOf)).slice(-14).map((e) => `M${e.month}: ${e.summary}`);
}

function recallFor(ctx: Ctx, partyId: string, ts: TenderState, role: "buyer" | "seller"): Promise<string | null> {
  const mem = ctx.brain.memory;
  if (!mem) return Promise.resolve(null);
  const key = `${partyId}|${ts.def.id}`;
  let p = ctx.recalls.get(key);
  if (!p) {
    const me = party(ctx, partyId).name;
    const others = role === "buyer" ? ts.def.bidders.map((b) => party(ctx, b.party).name) : [party(ctx, ts.def.buyer).name];
    ctx.recallCount += 1;
    p = mem.recall(partyId, recallQuestion(role, me, others, ts.def.title));
    ctx.recalls.set(key, p);
  }
  return p;
}

/** Every agent on the tender recalls its memory and plans (in parallel); the buyer may leave suppliers out. */
async function planTender(ctx: Ctx, ts: TenderState, m: number): Promise<TenderPlans> {
  const def = ts.def;
  const range = ts.run.range!;
  const buyer = party(ctx, def.buyer);
  const active = def.bidders.filter((b) => !ts.run.excluded.includes(b.party));
  const base = {
    run: ctx.runId,
    month: m,
    month_label: monthDate(ctx.start, m).toISOString().slice(0, 7),
    tender: {
      id: def.id,
      title: def.title,
      quantity: ts.run.quantity ?? 0,
      delivery: `M${def.delivery.start_month}–M${def.delivery.start_month + def.delivery.months - 1}`,
      pilot: def.pilot ? `${def.pilot.qty} units over ${def.pilot.months} month(s), yield gate ${(buyer.buying!.pilot_yield_min * 100).toFixed(1)}%` : null,
      award_by_month: def.award_by_month,
      retenders: ts.retenders,
    },
  };
  const ids = [def.buyer, ...active.map((b) => b.party)];
  const recalls = await Promise.all(ids.map((id, k) => recallFor(ctx, id, ts, k === 0 ? "buyer" : "seller")));
  const recall = new Map(ids.map((id, k) => [id, recalls[k]!]));
  const record = (partyId: string, role: "buyer" | "seller", plan: Record<string, string | string[]>, note: string, source: AgentPlan["source"]) => {
    const rec: AgentPlan = { month: m, tender: def.id, party: partyId, role, recall: recall.get(partyId) ?? null, season_notes: seasonNotes(ctx, partyId, m), plan, note, source };
    ts.run.plans.push(rec);
    ctx.onEvent({ t: "plan", plan: rec });
  };
  const [bp, ...sps] = await Promise.all([
    ctx.brain.planBuyer({
      ...base,
      party: { id: buyer.id, name: buyer.name },
      recall: recall.get(buyer.id) ?? null,
      season_notes: seasonNotes(ctx, buyer.id, m),
      market_notes: marketNotes(ctx, m, inputIndices(ctx, def.should_cost.lines)),
      bidders: active.map((b) => ({ id: b.party, name: party(ctx, b.party).name })),
      range: { low: dollars(range.low), fair: dollars(range.fair), high: dollars(range.high), autopilot_limit: dollars(range.ceiling), budget: dollars(range.budget) },
      can_exclude: m === ts.run.issued_month && active.length > 1,
    }),
    ...active.map((b) => {
      const s = party(ctx, b.party);
      const prod = product(s, b.product);
      const est = partyEstimate(ctx, s.id, m);
      const pc = productCost(prod, est, Math.max(0, deliveryMid(def.delivery) - m));
      return ctx.brain.planSeller({
        ...base,
        party: { id: s.id, name: s.name },
        recall: recall.get(s.id) ?? null,
        season_notes: seasonNotes(ctx, s.id, m),
        market_notes: marketNotes(ctx, m, inputIndices(ctx, prod.cost.lines)),
        buyer: { id: buyer.id, name: buyer.name },
        competitors: active.length,
        projected_cost: { p10: dollars(pc.p10), p50: dollars(pc.p50), p90: dollars(pc.p90) },
        list_price: dollars(pc.p50 * (1 + prod.list_markup)),
        liquidity: ctx.scenario.liquidity[s.id] ?? s.liquidity,
        capacity_load: Math.min(1, (Math.round(prod.baseline_load * prod.capacity_per_quarter) + committedUnits(ctx, s.id, prod.id)) / prod.capacity_per_quarter),
      });
    }),
  ]);
  record(buyer.id, "buyer", { anchor: bp.anchor, pace: bp.pace, exclude: bp.exclude }, bp.note, bp.source);
  for (const x of bp.exclude) {
    ts.run.excluded.push(x);
    emit(ctx, { month: m, kind: "EXCLUDED", party: def.buyer, tender: def.id, counterparty: x, summary: `${buyer.name}'s agent leaves ${party(ctx, x).name} out of ${def.title}: ${bp.note}` });
  }
  const sellers = new Map<string, SellerPlan>();
  active.forEach((b, k) => {
    const sp = sps[k]!;
    sellers.set(b.party, sp);
    if (!bp.exclude.includes(b.party)) record(b.party, "seller", { stance: sp.stance, concede: sp.concede }, sp.note, sp.source);
  });
  return { buyer: bp, sellers, recall };
}

/** Plans, then every invited supplier negotiates with the buyer's agent (in parallel). */
async function gatherBids(ctx: Ctx, ts: TenderState, m: number): Promise<Bid[]> {
  ts.run.range = computeRange(ctx, ts, m);
  ts.run.range_history.push({ month: m, ...ts.run.range });
  const plans = await planTender(ctx, ts, m);
  const bidders = ts.def.bidders.filter((b) => !ts.run.excluded.includes(b.party));
  return Promise.all(
    bidders.map(async (b) => {
      const bid = await negotiate(ctx, ts, b, m, plans);
      ctx.onEvent({ t: "bid", tender: ts.def.id, bid });
      return bid;
    }),
  );
}

function settleBids(ctx: Ctx, ts: TenderState, m: number, bids: Bid[]) {
  const def = ts.def;
  const range = ts.run.range!;
  for (const bid of bids) {
    ts.run.bids.push(bid);
    const name = party(ctx, bid.bidder).name;
    emit(ctx, {
      month: m,
      kind: bid.outcome === "AGREED" ? "QUOTED" : "NO_DEAL",
      party: bid.bidder,
      tender: def.id,
      counterparty: def.buyer,
      price: bid.terms?.unit_price ?? Math.min(...bid.rounds.map((x) => x.seller ?? Infinity)),
      summary:
        bid.outcome === "AGREED"
          ? `${name} and ${party(ctx, def.buyer).name}'s agent agree ${termsLine(bid.terms!)} after ${bid.rounds.length} rounds (effective ${fmt(bid.effective!)})`
          : `${name} won't go below ${fmt(Math.min(...bid.rounds.map((x) => x.seller ?? Infinity)))}; ${party(ctx, def.buyer).name}'s agent is capped at ${fmt(range.ceiling)}`,
    });
  }
  const agreed = bids.filter((b) => b.outcome === "AGREED" && b.effective !== null).sort((a, b) => a.effective! - b.effective!);
  ts.standby = agreed.slice(1);
  const best = agreed[0];
  if (!best) {
    if (m + 1 <= def.award_by_month) {
      ts.retenders += 1;
      const next = m + 1 >= def.award_by_month ? `makes a best-and-final up to its ${fmt(range.budget)} budget next month` : `re-tenders next month with ${Math.round(RETENDER_STEP * 100)}% more room`;
      emit(ctx, { month: m, kind: "RETENDER", party: def.buyer, tender: def.id, summary: `No bid inside ${fmt(range.ceiling)}; ${party(ctx, def.buyer).name}'s agent ${next}` });
    } else escalate(ctx, ts, m, "no bid inside budget by the award deadline", bids.at(-1)?.rounds.at(-1)?.seller ?? null);
    return;
  }
  if (best.effective! <= autopilotLimit(ts, m)) return bookOrAward(ctx, ts, best, m, "autopilot");
  if (ctx.scenario.approvals.includes(def.id)) {
    emit(ctx, { month: m, kind: "APPROVED", party: def.buyer, tender: def.id, counterparty: best.bidder, price: best.terms!.unit_price, summary: `Operator approves ${party(ctx, best.bidder).name} at ${fmt(best.effective!)}, above the ${fmt(range.high)} range top` });
    return bookOrAward(ctx, ts, best, m, "operator");
  }
  ts.standby = agreed;
  escalate(ctx, ts, m, `${party(ctx, best.bidder).name} agreed ${fmt(best.effective!)}, ${pctFmt(best.effective! / range.high - 1)} above the projected range top ${fmt(range.high)}`, best.effective!);
}

function escalate(ctx: Ctx, ts: TenderState, m: number, reason: string, quote: number | null) {
  ts.run.status = "ESCALATED";
  ts.run.escalation = { month: m, reason, quote };
  emit(ctx, { month: m, kind: "ESCALATED", party: ts.def.buyer, tender: ts.def.id, ...(quote !== null ? { price: quote } : {}), summary: `Needs a decision: ${reason}` });
}

function finishPilot(ctx: Ctx, ts: TenderState, m: number) {
  const a = ts.run.award!;
  const pilot = a.pilot!;
  const seller = party(ctx, a.bidder);
  const buyer = party(ctx, ts.def.buyer);
  const yieldPct = product(seller, a.product).quality;
  pilot.yield = yieldPct;
  pilot.passed = yieldPct >= buyer.buying!.pilot_yield_min;
  if (pilot.passed) {
    emit(ctx, { month: m, kind: "PILOT_PASSED", party: seller.id, tender: ts.def.id, counterparty: ts.def.buyer, summary: `${seller.name}'s pilot yields ${(yieldPct * 100).toFixed(1)}% (gate ${(buyer.buying!.pilot_yield_min * 100).toFixed(1)}%)` });
    const bid = ts.run.bids.findLast((b) => b.bidder === a.bidder && b.outcome === "AGREED")!;
    award(ctx, ts, bid, m, a.by);
    return;
  }
  emit(ctx, {
    month: m,
    kind: "PILOT_FAILED",
    party: seller.id,
    tender: ts.def.id,
    counterparty: ts.def.buyer,
    summary: `${seller.name}'s pilot yields ${(yieldPct * 100).toFixed(1)}%, under ${buyer.name}'s ${(buyer.buying!.pilot_yield_min * 100).toFixed(1)}% gate; ${seller.name} is ruled out`,
  });
  ts.run.excluded.push(a.bidder);
  ts.run.award = null;
  const next = ts.standby.find((b) => !ts.run.excluded.includes(b.bidder));
  ts.standby = ts.standby.filter((b) => b !== next);
  if (next && next.effective! <= autopilotLimit(ts, next.month)) {
    emit(ctx, { month: m, kind: "QUOTED", party: next.bidder, tender: ts.def.id, counterparty: ts.def.buyer, price: next.terms!.unit_price, summary: `Autopilot falls back to ${party(ctx, next.bidder).name}'s standing quote of ${termsLine(next.terms!)}` });
    return bookOrAward(ctx, ts, next, m, "autopilot");
  }
  ts.run.status = "OPEN";
}

function shockImpacts(ctx: Ctx, m: number) {
  for (const s of ctx.scenario.shocks.filter((x) => x.month === m)) {
    emit(ctx, { month: m, kind: "SHOCK", party: "market", tender: null, summary: s.label });
    const iname = (id: string) => ctx.world.indices.find((i) => i.id === id)?.name ?? id;
    for (const sp of ctx.spillovers.filter((x) => x.month === m && x.source === s.index && Math.abs(x.pct_now) + Math.abs(x.pct_next) >= 0.01))
      emit(ctx, { month: m, kind: "SPILLOVER", party: "market", tender: null, summary: `${iname(sp.target)} follows ${iname(sp.source)}: ${pctFmt(sp.pct_now)} now, ${pctFmt(sp.pct_next)} next month` });
    for (const ts of ctx.tenders.values()) {
      const a = ts.run.award;
      if (!a || !isLive(ts.run.status)) continue;
      const seller = party(ctx, a.bidder);
      const uses = product(seller, a.product).cost.lines.some((l) => l.input.kind === "index" && l.input.id === s.index);
      if (!uses) continue;
      if (a.terms.price_adjustment?.index_id === s.index) {
        const f = clauseFactor(ctx, a.terms, a.month, m);
        emit(ctx, { month: m, kind: "REPRICED", party: ts.def.buyer, tender: ts.def.id, counterparty: seller.id, price: Math.round(a.terms.unit_price * f), summary: `${seller.name}'s index clause moves ${ts.def.title} to ${fmt(a.terms.unit_price * f)} (${pctFmt(f - 1)} since signing)` });
      } else {
        emit(ctx, { month: m, kind: "REPRICED", party: seller.id, tender: ts.def.id, counterparty: ts.def.buyer, price: a.terms.unit_price, summary: `${seller.name} holds its fixed price on ${ts.def.title} and absorbs the move` });
      }
    }
  }
}

function deliveries(ctx: Ctx, m: number) {
  for (const ts of ctx.tenders.values()) {
    const a = ts.run.award;
    if (!a || !(ts.run.status === "AWARDED" || ts.run.status === "DELIVERING")) continue;
    const { start_month, months } = ts.def.delivery;
    if (m >= start_month && ts.run.status === "AWARDED") ts.run.status = "DELIVERING";
    if (m === start_month + months - 1) {
      const f = clauseFactor(ctx, a.terms, a.month, m);
      const unit = Math.round(a.terms.unit_price * f);
      ts.run.settlement = { unit_price: unit, index_adjustment_pct: Math.round((f - 1) * 10_000) / 10_000, gross: unit * (ts.run.quantity ?? 0) };
      ts.run.status = "DELIVERED";
      emit(ctx, {
        month: m,
        kind: "DELIVERED",
        party: a.bidder,
        tender: ts.def.id,
        counterparty: ts.def.buyer,
        price: unit,
        summary: `${party(ctx, a.bidder).name} completes ${ts.def.title}: ${fmt(ts.run.settlement.gross)} settled at ${fmt(unit)}${f !== 1 ? ` (${pctFmt(f - 1)} index adjustment)` : ""}`,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Outlooks
// ---------------------------------------------------------------------------

function outlooks(ctx: Ctx): PartyOutlook[] {
  return [...ctx.parties.values()].map((p) => {
    const selling: ProductOutlook[] = p.products.map((prod) => {
      const sale = [...ctx.tenders.values()].find((ts) => ts.run.award?.bidder === p.id && ts.run.award.product === prod.id && isLive(ts.run.status));
      const target = sale?.def ?? [...ctx.tenders.values()].find((ts) => ts.def.bidders.some((b) => b.party === p.id && b.product === prod.id))?.def;
      const cost: ProductOutlook["cost"] = [];
      const margin: ProductOutlook["margin"] = [];
      const forward: ProductOutlook["forward"] = [];
      const H = ctx.world.horizon_months;
      for (let m = 0; m <= H; m++) {
        const horizon = target ? Math.max(0, deliveryMid(target.delivery) - m) : 6;
        const est = partyEstimate(ctx, p.id, m);
        const band = roundBand(productCost(prod, est, horizon));
        cost.push({ month: m, ...band });
        forward.push(Array.from({ length: H - m + 1 }, (_, h) => ({ month: m + h, ...roundBand(productCost(prod, est, h)) })));
        const a = sale?.run.award;
        if (a && a.month <= m) {
          const price = a.terms.unit_price * clauseFactor(ctx, a.terms, a.month, m);
          margin.push({ month: m, p50: Math.round((1 - band.p50 / price) * 10_000) / 10_000 });
        }
      }
      const a = sale?.run.award;
      const settled = sale?.run.settlement;
      return {
        product: prod.id,
        title: prod.title,
        cost,
        forward,
        price: a?.terms.unit_price ?? null,
        units: a ? sale!.run.quantity : null,
        margin,
        realized_margin: settled ? Math.round((1 - cost[Math.min(cost.length - 1, sale!.def.delivery.start_month + sale!.def.delivery.months - 1)]!.p50 / settled.unit_price) * 10_000) / 10_000 : null,
      };
    });
    let spend = 0;
    let revenue = 0;
    for (const ts of ctx.tenders.values()) {
      const a = ts.run.award;
      if (!a || !isLive(ts.run.status)) continue;
      const gross = ts.run.settlement?.gross ?? a.terms.unit_price * (ts.run.quantity ?? 0);
      if (ts.def.buyer === p.id) spend += gross;
      if (a.bidder === p.id) revenue += gross;
    }
    return { party: p.id, selling, committed_spend: spend, committed_revenue: revenue };
  });
}

/** Share of each product's month-0 cost that each index drives (bought inputs resolve through their should-cost). */
function exposures(ctx: Ctx): SeasonResult["exposures"] {
  const spot = (id: string) => ctx.paths.get(id)!.values[ctx.H]!;
  const out: SeasonResult["exposures"] = [];
  for (const p of ctx.parties.values()) {
    for (const prod of p.products) {
      const by = new Map<string, number>();
      let total = prod.cost.fixed;
      for (const l of prod.cost.lines) {
        if (l.input.kind === "index") {
          const v = l.qty * spot(l.input.id);
          by.set(l.input.id, (by.get(l.input.id) ?? 0) + v);
          total += v;
        } else {
          const def = ctx.tenders.get(l.input.id)!.def;
          const f = 1 + def.should_cost.fair_margin;
          total += l.qty * def.should_cost.fixed * f;
          for (const sl of def.should_cost.lines) {
            if (sl.input.kind !== "index") continue;
            const v = l.qty * sl.qty * spot(sl.input.id) * f;
            by.set(sl.input.id, (by.get(sl.input.id) ?? 0) + v);
            total += v;
          }
        }
      }
      for (const [index, v] of by) out.push({ party: p.id, product: prod.id, index, share: Math.round((v / total) * 1000) / 1000 });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

export interface RunOptions {
  /** Who decides for each party (deterministic by default). */
  brain?: Brain;
  runId?: string;
  /** Streams plans, rounds and events as they happen. */
  onEvent?: (e: LiveEvent) => void;
  /** Real-world headlines live agents read beside their own market estimate. Ignored by the deterministic replay. */
  headlines?: IndexHeadlines | null;
}

export async function runSeason(world: WorldDef, scenario: SeasonScenario, opts: RunOptions = {}): Promise<SeasonResult> {
  const started = performance.now();
  const startedAt = new Date().toISOString();
  const brain = opts.brain ?? new DeterministicBrain();
  const start = new Date(world.start);
  const ctx: Ctx = {
    world,
    scenario,
    start,
    H: world.history_months,
    ...(() => {
      const mp = marketPaths(world, scenario);
      return { paths: new Map([...mp.values].map(([id, values]) => [id, { values }])), spillovers: mp.spillovers };
    })(),
    books: new Map(),
    estimates: new Map(),
    parties: new Map(world.parties.map((p) => [p.id, p])),
    tenders: new Map(
      world.tenders.map((def) => [
        def.id,
        {
          def,
          retenders: 0,
          standby: [],
          blockedReported: false,
          run: {
            id: def.id,
            buyer: def.buyer,
            title: def.title,
            bidders: def.bidders,
            quantity: null,
            series: def.series ?? null,
            status: "PLANNED",
            issued_month: null,
            range: null,
            bids: [],
            award: null,
            excluded: [],
            settlement: null,
            delivery: def.delivery,
            pilot: def.pilot ?? null,
            depends_on: def.depends_on,
            escalation: null,
            status_by_month: [],
            range_history: [],
            plans: [],
          },
        },
      ]),
    ),
    events: [],
    brain,
    runId: opts.runId ?? "replay",
    onEvent: opts.onEvent ?? (() => {}),
    headlines: brain.mode === "live" ? (opts.headlines ?? null) : null,
    recalls: new Map(),
    recallCount: 0,
    strategistCalls: 0,
    signer: await throwawaySigner(),
    dealSeq: 0,
  };

  for (let m = 0; m <= world.horizon_months; m++) {
    ctx.onEvent({ t: "month", month: m });
    shockImpacts(ctx, m);
    // Tenders move in waves within a month: an award can let a dependent tender issue (and be quoted) the same
    // month. Each wave's tenders are planned and negotiated in parallel, then decided in tender order.
    const done = new Set<string>();
    for (;;) {
      for (const ts of ctx.tenders.values()) {
        if (done.has(ts.def.id)) continue;
        const s = ts.run.status;
        if (s === "PLANNED" || s === "BLOCKED") {
          if (m < ts.def.issue_month) continue;
          const deps = ts.def.depends_on.map((d) => ctx.tenders.get(d)!.run);
          if (deps.every((d) => isLive(d.status))) issue(ctx, ts, m);
          else if (deps.some((d) => d.status === "ESCALATED" || d.status === "FAILED")) {
            ts.run.status = "BLOCKED";
            if (!ts.blockedReported) {
              ts.blockedReported = true;
              const waiting = deps.filter((d) => !isLive(d.status)).map((d) => d.title);
              emit(ctx, { month: m, kind: "BLOCKED", party: ts.def.buyer, tender: ts.def.id, summary: `${ts.def.title} waits on ${waiting.join(" and ")}` });
            }
            continue;
          } else continue;
        }
        if (ts.run.status === "OPEN" && m > ts.def.award_by_month) {
          ts.run.status = "FAILED";
          done.add(ts.def.id);
        } else if (ts.run.status === "PILOT") {
          if (m >= ts.run.award!.pilot!.until) finishPilot(ctx, ts, m);
          done.add(ts.def.id);
        } else if (ts.run.status !== "OPEN") done.add(ts.def.id);
      }
      const wave = [...ctx.tenders.values()].filter((ts) => !done.has(ts.def.id) && ts.run.status === "OPEN");
      if (!wave.length) break;
      const bids = await Promise.all(wave.map((ts) => gatherBids(ctx, ts, m)));
      wave.forEach((ts, k) => {
        settleBids(ctx, ts, m, bids[k]!);
        done.add(ts.def.id);
      });
    }
    deliveries(ctx, m);
    for (const ts of ctx.tenders.values()) ts.run.status_by_month.push(ts.run.status);
  }

  const months = Array.from({ length: world.horizon_months + 1 }, (_, k) => monthDate(start, k).toISOString());
  const est0 = indexEstimate(ctx, 0);
  const ids = world.indices.map((i) => i.id);
  return {
    world: { id: world.id, name: world.name, start: world.start, horizon_months: world.horizon_months },
    months,
    scenario,
    indices: world.indices.map((def) => {
      const values = ctx.paths.get(def.id)!.values;
      return {
        id: def.id,
        name: def.name,
        unit: def.unit,
        history: values.slice(0, ctx.H + 1),
        path: values.slice(ctx.H),
        projection_at_start: months.map((_, k) => roundBand(projectFeed(est0, def.id, k))),
      };
    }),
    market: {
      factors: world.factors,
      by_month: months.map((_, k) => estimateView(indexEstimate(ctx, k), k, ids)),
      spillovers: ctx.spillovers,
    },
    exposures: exposures(ctx),
    parties: world.parties.map((p) => ({
      id: p.id,
      name: p.name,
      role: p.role,
      hq: p.hq,
      liquidity: scenario.liquidity[p.id] ?? p.liquidity,
      products: p.products.map((x) => ({ id: x.id, title: x.title, sku: x.sku })),
    })),
    tenders: [...ctx.tenders.values()].map((t) => t.run),
    events: ctx.events,
    outlooks: outlooks(ctx),
    decisions: [...ctx.tenders.values()]
      .filter((t) => t.run.status === "ESCALATED")
      .map((t) => ({ tender: t.def.id, buyer: t.def.buyer, month: t.run.escalation!.month, reason: t.run.escalation!.reason, quote: t.run.escalation!.quote, range: t.run.range })),
    mode: brain.mode,
    ...(brain.mode === "live"
      ? {
          run: {
            id: ctx.runId,
            started_at: startedAt,
            model: brain.modelName,
            memory: brain.memory ? ("cognee" as const) : ("none" as const),
            recalls: ctx.recallCount,
            facts_written: 0,
            model_calls: brain.calls.model + ctx.strategistCalls,
            ...(ctx.headlines ? { headlines: ctx.headlines } : {}),
          },
        }
      : {}),
    elapsed_ms: Math.round(performance.now() - started),
  };
}
