/**
 * The operator's analyst agent for a season: answers questions about the tenders, negotiations, projections and
 * every party's position, grounded on the season the console is showing, and can run what-ifs by re-simulating
 * the season with a changed scenario. Streams NDJSON events: text deltas, tool calls (with what-if scenarios the
 * console can apply), errors.
 */
import type OpenAI from "openai";
import { z } from "zod";
import type { SeasonEvent, SeasonResult, SeasonScenario, TenderRun, WorldDef } from "../../shared/world-api.ts";
import type { GovernedModel } from "../governance.ts";
import type { WebSearch } from "../web-search.ts";
import { runSeason, SeasonRequest } from "./season.ts";

export const AgentRequest = z.object({
  session: z.string().regex(/^[a-z0-9-]{6,64}$/),
  scenario: SeasonRequest,
  month: z.number().int().min(0).max(36),
  focus: z.object({ page: z.string().max(40), party: z.string().max(64).optional(), tender: z.string().max(64).optional(), index: z.string().max(64).optional() }).optional(),
  /** A stored live run the console is showing (its scenario is the one sent). */
  run_id: z
    .string()
    .regex(/^run-[a-z0-9-]{4,40}$/)
    .optional(),
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(12_000) }))
    .min(1)
    .max(40),
});
export type AgentRequest = z.infer<typeof AgentRequest>;

export type AgentEvent =
  | { t: "text"; v: string }
  | { t: "tool"; name: string; label: string; scenario?: SeasonScenario }
  | { t: "error"; v: string }
  | { t: "done" };

const MAX_TURNS = 6;

// ---------------------------------------------------------------------------
// Season cache (seasons are pure functions of the scenario)
// ---------------------------------------------------------------------------

const cache = new Map<string, Promise<SeasonResult>>();
function season(world: WorldDef, scenario: SeasonScenario): Promise<SeasonResult> {
  const key = JSON.stringify(scenario);
  let p = cache.get(key);
  if (!p) {
    p = runSeason(world, scenario);
    cache.set(key, p);
    if (cache.size > 24) cache.delete(cache.keys().next().value!);
    p.catch(() => cache.delete(key));
  }
  return p;
}

// ---------------------------------------------------------------------------
// Reading a season as of a month
// ---------------------------------------------------------------------------

const $ = (c: number | null | undefined) => (c == null || !Number.isFinite(c) ? null : Math.round(c) / 100);
const statusAt = (t: TenderRun, m: number) => t.status_by_month[Math.min(m, t.status_by_month.length - 1)] ?? t.status;
const LIVE = new Set(["AWARDED", "DELIVERING", "DELIVERED"]);

function holderAt(r: SeasonResult, tender: string, m: number) {
  let holder: { party: string; stage: "pilot" | "award"; price: number | null; month: number } | null = null;
  const excluded: string[] = [];
  for (const e of r.events) {
    if (e.month > m) break;
    if (e.tender !== tender) continue;
    if ((e.kind === "PILOT_BOOKED" || e.kind === "AWARDED") && e.counterparty) holder = { party: e.counterparty, stage: e.kind === "AWARDED" ? "award" : "pilot", price: $(e.price), month: e.month };
    if (e.kind === "PILOT_FAILED") {
      excluded.push(e.party);
      if (holder?.party === e.party) holder = null;
    }
  }
  return { holder, excluded };
}

function lowestAsk(b: TenderRun["bids"][number]) {
  return Math.min(...b.rounds.map((r) => r.seller ?? Infinity));
}

function terms(t: TenderRun["bids"][number]["terms"]) {
  if (!t) return null;
  return {
    unit_price: $(t.unit_price),
    net_days: t.net_days,
    upfront_pct: t.upfront_pct,
    commitment_months: t.commitment_months,
    index_clause: t.price_adjustment ? { index: t.price_adjustment.index_id, pass_through: t.price_adjustment.pass_through_pct, band: t.price_adjustment.band_pct } : null,
  };
}

/** Compact, information-dense view of the season for the model (dollars, not cents). */
function snapshot(world: WorldDef, r: SeasonResult, m: number) {
  const name = new Map(r.parties.map((p) => [p.id, p.name]));
  return {
    world: r.world.name,
    viewing_month: m,
    viewing_label: r.months[m]?.slice(0, 7),
    mode:
      r.mode === "live"
        ? `live run ${r.run?.id}: each party's agent planned and negotiated with the model (${r.run?.model}) from its own Cognee memory of prior seasons (${r.run?.memory})`
        : "deterministic replay: standard plans and autopilot moves, no model, no memory",
    agent_plans_at_viewing_month: r.tenders.flatMap((t) =>
      t.plans
        .filter((p) => p.month === m)
        .map((p) => ({ tender: t.id, party: p.party, role: p.role, plan: p.plan, source: p.source, note: p.note, recalled: p.recall ? p.recall.slice(0, 280) : null })),
    ),
    market_estimate_at_viewing_month: (() => {
      const est = r.market.by_month[Math.min(m, r.market.by_month.length - 1)];
      if (!est) return null;
      return {
        window_months: est.window_months,
        annual_vol: est.vol,
        strong_correlations: est.pairs.filter((x) => Math.abs(x.rho) >= 0.3).map((x) => ({ a: x.a, b: x.b, rho: x.rho })),
        lead_lag: est.leads,
        shock_spillovers: r.market.spillovers,
      };
    })(),
    cost_exposures: r.exposures.filter((e) => e.share >= 0.05),
    real_world_headlines_agents_read: r.run?.headlines
      ? Object.fromEntries(Object.entries(r.run.headlines.indices).map(([id, hs]) => [id, hs.map((h) => ({ title: h.title, source: h.source, date: h.date, url: h.url }))]))
      : undefined,
    horizon_months: r.world.horizon_months,
    scenario: { seed: r.scenario.seed, shocks: r.scenario.shocks, operator_approvals: r.scenario.approvals, liquidity_overrides: r.scenario.liquidity },
    parties: r.parties.map((p) => ({ id: p.id, name: p.name, role: p.role, liquidity: p.liquidity })),
    tenders: r.tenders.map((t) => {
      const rg = t.range_history.filter((x) => x.month <= m).at(-1);
      const { holder, excluded } = holderAt(r, t.id, m);
      const a = t.award && t.award.month <= m && LIVE.has(statusAt(t, m)) ? t.award : null;
      return {
        id: t.id,
        title: t.title,
        buyer: t.buyer,
        bidders: t.bidders.map((b) => b.party),
        quantity: t.quantity,
        status_at_viewing_month: statusAt(t, m),
        final_status: t.status,
        issued_month: t.issued_month,
        depends_on: t.depends_on,
        delivery: t.delivery,
        pilot: t.pilot,
        buyer_range_at_viewing_month: rg
          ? { low: $(rg.low), fair: $(rg.fair), high: $(rg.high), autopilot_limit: $(rg.ceiling), budget: $(rg.budget), single_source: rg.single_source, computed_month: rg.month }
          : null,
        holder_at_viewing_month: holder ? { ...holder, party_name: name.get(holder.party) } : null,
        ruled_out: excluded,
        award: a ? { bidder: a.bidder, month: a.month, by: a.by, effective_unit: $(a.effective), terms: terms(a.terms) } : null,
        settlement: t.settlement && statusAt(t, m) === "DELIVERED" ? { unit_price: $(t.settlement.unit_price), index_adjustment_pct: t.settlement.index_adjustment_pct, gross: $(t.settlement.gross) } : null,
        bids: t.bids
          .filter((b) => b.month <= m)
          .map((b) => ({
            month: b.month,
            bidder: b.bidder,
            outcome: b.outcome,
            rounds: b.rounds.length,
            first_ask: $(b.rounds.find((x) => x.seller !== null)?.seller),
            final: b.terms ? $(b.terms.unit_price) : null,
            lowest_ask: b.terms ? null : $(lowestAsk(b)),
            effective_unit: $(b.effective),
            seller_projected_cost_p50: $(b.seller_cost.p50),
          })),
      };
    }),
    open_decisions: r.decisions.filter((d) => d.month <= m).map((d) => ({ tender: d.tender, month: d.month, reason: d.reason, quote: $(d.quote), range_high: $(d.range?.high), budget: $(d.range?.budget) })),
    events: r.events.map((e) => ({ month: e.month, kind: e.kind, tender: e.tender, summary: e.summary, future: e.month > m || undefined })),
    indices: r.indices.map((ix) => ({
      id: ix.id,
      name: ix.name,
      unit: ix.unit,
      at_viewing_month: $(ix.path[m]),
      start: $(ix.path[0]),
      year_before_start: $(ix.history.at(-13)),
      projected_at_start_for_viewing_month: { p10: $(ix.projection_at_start[m]?.p10), p50: $(ix.projection_at_start[m]?.p50), p90: $(ix.projection_at_start[m]?.p90) },
    })),
    party_positions: r.outlooks.map((o) => ({
      party: o.party,
      products: o.selling
        .filter((s) => r.tenders.some((t) => t.bidders.some((b) => b.party === o.party && b.product === s.product)))
        .map((s) => ({
          product: s.title,
          contract_price: $(s.price),
          units: s.units,
          delivery_cost_estimate_at_viewing_month: s.cost[m] ? { p10: $(s.cost[m]!.p10), p50: $(s.cost[m]!.p50), p90: $(s.cost[m]!.p90) } : null,
          projected_margin_at_viewing_month: s.margin.find((x) => x.month === m)?.p50 ?? null,
          realized_margin: s.realized_margin,
        })),
    })),
    engine_rules: {
      buyer_range: "projected should-cost (public indices + awarded contracts) at the delivery midpoint, P10–P90, plus a fair supplier margin",
      autopilot: "books the best agreed quote if inside the range top (or the widened limit before the award month); re-tenders with +3% authority if no deal; in the award month makes a best-and-final up to budget and escalates anything agreed above the range",
      pilots: "a tender with a pilot books it first; pilot yield below the buyer's gate rules the supplier out and autopilot falls back to the next standing quote",
      seller_pricing: "list = projected cost × (1 + markup); fixed prices over the contract term carry a tenure-risk premium (z·vol·√years + trend); index clauses pass input moves through instead; scarcity premium above capacity threshold; competing suppliers may concede up to their competitive room round by round; single sources hold list",
      index_clause: "contract price moves by pass-through × the index move outside the dead band",
      world_start: world.start,
    },
  };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const TOOLS: OpenAI.Chat.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "negotiation",
      description: "Round-by-round transcript of a tender's negotiations: every buyer and seller move with terms, each agent's private reasoning, and the plans both agents made from their memory when the tender opened.",
      parameters: {
        type: "object",
        properties: { tender_id: { type: "string" }, bidder: { type: "string", description: "party id; omit for all bidders" }, month: { type: "integer" } },
        required: ["tender_id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the real web and news (You.com) for current, real-world context: market outlooks for an input (DRAM, NAND, lithium, freight…), a company's recent news, a trade or logistics disruption. Returns titles, sources, dates, URLs and the passages that answer the query. The season itself is simulated; use this to judge whether its assumptions and shocks are realistic.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" }, freshness: { type: "string", enum: ["day", "week", "month", "year"] } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "party_brief",
      description: "A party's private mandate (buying autopilot rules, selling policy), product lines and its month-by-month cost projection and margins.",
      parameters: { type: "object", properties: { party_id: { type: "string" } }, required: ["party_id"], additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "what_if",
      description:
        "Re-run the whole season with a changed scenario (every agent re-negotiates from month 0) and compare it with the current season. Use for any counterfactual: different shocks, approving or withdrawing an escalation, a party switching liquidity mode, another market path.",
      parameters: {
        type: "object",
        properties: {
          label: { type: "string", description: "short description of the what-if, e.g. 'DRAM +40% in M2'" },
          add_shocks: {
            type: "array",
            items: {
              type: "object",
              properties: { index: { type: "string" }, month: { type: "integer" }, pct: { type: "number", description: "fraction, e.g. 0.3 for +30%" }, label: { type: "string" } },
              required: ["index", "month", "pct"],
              additionalProperties: false,
            },
          },
          remove_shock_indices: { type: "array", items: { type: "string" } },
          approve: { type: "array", items: { type: "string" }, description: "tender ids the operator approves" },
          withdraw_approval: { type: "array", items: { type: "string" } },
          liquidity: { type: "object", additionalProperties: { type: "string", enum: ["CASH_RICH", "RUNWAY"] } },
          seed: { type: "integer" },
        },
        required: ["label"],
        additionalProperties: false,
      },
    },
  },
];

interface WhatIfArgs {
  label: string;
  add_shocks?: Array<{ index: string; month: number; pct: number; label?: string }>;
  remove_shock_indices?: string[];
  approve?: string[];
  withdraw_approval?: string[];
  liquidity?: Record<string, "CASH_RICH" | "RUNWAY">;
  seed?: number;
}

function whatIfScenario(world: WorldDef, base: SeasonScenario, a: WhatIfArgs): SeasonScenario {
  const known = new Set(world.indices.map((i) => i.id));
  const shocks = base.shocks.filter((s) => !(a.remove_shock_indices ?? []).includes(s.index));
  for (const s of a.add_shocks ?? []) {
    if (!known.has(s.index)) throw new Error(`unknown index ${s.index}; use one of ${[...known].join(", ")}`);
    shocks.push({ index: s.index, month: Math.max(1, Math.min(world.horizon_months, Math.round(s.month))), pct: Math.max(-0.8, Math.min(3, s.pct)), label: s.label ?? `${s.index} ${s.pct >= 0 ? "+" : ""}${Math.round(s.pct * 100)}%` });
  }
  const approvals = [...new Set([...base.approvals, ...(a.approve ?? [])])].filter((x) => !(a.withdraw_approval ?? []).includes(x)).sort();
  return SeasonRequest.parse({ seed: a.seed ?? base.seed, shocks: shocks.slice(0, 12), approvals, liquidity: { ...base.liquidity, ...(a.liquidity ?? {}) } });
}

function compare(before: SeasonResult, after: SeasonResult) {
  const row = (r: SeasonResult, t: TenderRun) => ({
    status: t.status,
    awarded_to: t.award?.bidder ?? null,
    price: $(t.award?.terms.unit_price),
    index_linked: !!t.award?.terms.price_adjustment,
    settled: $(t.settlement?.unit_price),
    award_month: t.award?.month ?? null,
    escalated: r.decisions.some((d) => d.tender === t.id),
  });
  const margins = (r: SeasonResult) =>
    Object.fromEntries(r.outlooks.flatMap((o) => o.selling.filter((s) => s.price !== null).map((s) => [o.party, { realized_margin: s.realized_margin, contract_price: $(s.price) }])));
  const key = (e: SeasonEvent) => `${e.month}|${e.kind}|${e.summary}`;
  const was = new Set(before.events.map(key));
  return {
    tenders: Object.fromEntries(after.tenders.map((t) => [t.id, { before: row(before, before.tenders.find((x) => x.id === t.id)!), after: row(after, t) }])),
    open_decisions_after: after.decisions.map((d) => ({ tender: d.tender, month: d.month, reason: d.reason })),
    margins_before: margins(before),
    margins_after: margins(after),
    new_key_events: after.events.filter((e) => !was.has(key(e)) && e.kind !== "CAPACITY_RESERVED").slice(0, 30).map((e) => ({ month: e.month, kind: e.kind, summary: e.summary })),
  };
}

async function runTool(world: WorldDef, base: SeasonResult, scenario: SeasonScenario, name: string, raw: string, m: number, search: WebSearch | null): Promise<{ content: unknown; event: AgentEvent }> {
  let args: Record<string, unknown>;
  try {
    args = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return { content: { error: "arguments were not valid JSON" }, event: { t: "tool", name, label: "invalid tool call" } };
  }
  if (name === "negotiation") {
    const t = base.tenders.find((x) => x.id === args.tender_id);
    if (!t) return { content: { error: `no tender ${String(args.tender_id)}; ids: ${base.tenders.map((x) => x.id).join(", ")}` }, event: { t: "tool", name, label: "negotiation lookup" } };
    const bids = t.bids.filter((b) => (!args.bidder || b.bidder === args.bidder) && (args.month === undefined || b.month === args.month));
    return {
      content: bids.map((b) => ({
        month: b.month,
        bidder: b.bidder,
        outcome: b.outcome,
        after_viewing_month: b.month > m || undefined,
        seller_projected_cost: { p10: $(b.seller_cost.p10), p50: $(b.seller_cost.p50), p90: $(b.seller_cost.p90) },
        rounds: b.rounds.map((r) => ({
          round: r.round,
          buyer_move: r.buyer_action,
          buyer_offer: $(r.buyer),
          buyer_reasoning: r.buyer_note,
          seller_move: r.seller_action,
          seller_counter: $(r.seller),
          seller_terms: r.seller_terms,
          seller_reasoning: r.seller_note,
          by_model: r.buyer_source === "llm" || r.seller_source === "llm" || undefined,
        })),
        plans: t.plans.filter((p) => p.month === b.month && (p.role === "buyer" || p.party === b.bidder)).map((p) => ({ party: p.party, role: p.role, plan: p.plan, note: p.note, recalled: p.recall, source: p.source })),
        agreed_terms: terms(b.terms),
        effective_unit_for_buyer: $(b.effective),
      })),
      event: { t: "tool", name, label: `Read ${t.title} negotiations` },
    };
  }
  if (name === "web_search") {
    const query = String(args.query ?? "").trim();
    if (!search) return { content: { error: "web search is not configured on this deployment" }, event: { t: "tool", name, label: "web search unavailable" } };
    if (!query) return { content: { error: "empty query" }, event: { t: "tool", name, label: "web search" } };
    const f = args.freshness;
    try {
      const rows = await search.search(query, { count: 6, freshness: f === "day" || f === "week" || f === "month" || f === "year" ? f : undefined });
      return { content: { query, results: rows }, event: { t: "tool", name, label: `Searched the web: ${query.slice(0, 60)}` } };
    } catch (e) {
      return { content: { error: e instanceof Error ? e.message : "search failed" }, event: { t: "tool", name, label: "web search failed" } };
    }
  }
  if (name === "party_brief") {
    const p = world.parties.find((x) => x.id === args.party_id);
    if (!p) return { content: { error: `no party ${String(args.party_id)}` }, event: { t: "tool", name, label: "party lookup" } };
    const o = base.outlooks.find((x) => x.party === p.id)!;
    return {
      content: {
        party: { ...p, products: p.products.map((x) => ({ ...x, cost: { fixed: $(x.cost.fixed), lines: x.cost.lines } })) },
        liquidity_now: base.parties.find((x) => x.id === p.id)?.liquidity,
        committed_spend: $(o.committed_spend),
        committed_revenue: $(o.committed_revenue),
        products: o.selling.map((s) => ({
          title: s.title,
          contract_price: $(s.price),
          units: s.units,
          delivery_cost_estimate_by_month: s.cost.map((c) => ({ month: c.month, p10: $(c.p10), p50: $(c.p50), p90: $(c.p90) })),
          forward_from_viewing_month: (s.forward[m] ?? []).map((c) => ({ month: c.month, p50: $(c.p50), p10: $(c.p10), p90: $(c.p90) })),
          projected_margin_by_month: s.margin,
          realized_margin: s.realized_margin,
        })),
      },
      event: { t: "tool", name, label: `Read ${p.name}'s private brief` },
    };
  }
  if (name === "what_if") {
    const a = args as unknown as WhatIfArgs;
    let next: SeasonScenario;
    try {
      next = whatIfScenario(world, scenario, a);
    } catch (e) {
      return { content: { error: e instanceof Error ? e.message : "invalid what-if" }, event: { t: "tool", name, label: "what-if rejected" } };
    }
    const after = await season(world, next);
    const ref = base.mode === "live" ? await season(world, scenario) : base;
    const note = base.mode === "live" ? "What-ifs re-run with standard (deterministic) agents; compared against the deterministic replay of the current scenario, not the live run." : undefined;
    return { content: { what_if: a.label, note, scenario: next, comparison: compare(ref, after) }, event: { t: "tool", name, label: `Re-ran the season: ${a.label}`, scenario: next } };
  }
  return { content: { error: `unknown tool ${name}` }, event: { t: "tool", name, label: "unknown tool" } };
}

// ---------------------------------------------------------------------------
// Agent loop
// ---------------------------------------------------------------------------

const SYSTEM = `You are the analyst agent inside Nudge, an autonomous B2B negotiation platform. The console shows one "season": \
a retailer's order and the supply-chain tenders behind it, negotiated months ahead of delivery by each party's own agent. \
Buyer agents project a fair price range from public input indices and their own awarded contracts, book quotes inside it on \
autopilot, book pilot orders where a tender asks for one, and escalate to the operator when the best quote lands above range. \
Supplier agents price from their projected costs, carry tenure risk on fixed prices, offer index-linked prices, and concede \
only when competing. Company names are real; every number is illustrative.

How to answer:
- Ground every claim in the SEASON SNAPSHOT or a tool result. Cite concrete numbers, months (M0, M3…) and parties. Never invent figures.
- The operator is looking at the viewing month. Events after it are the simulated future; say "later in the season" when you use them.
- Explain why, using the engine rules: projected ranges, autopilot limits, budgets, pilot gates, tenure risk, index clauses, scarcity, competition.
- For any counterfactual ("what if…", "should I approve…", "what happens if X goes short on cash…"), call what_if and compare.
- For round-by-round questions call negotiation; for a party's private view call party_brief.
- For real-world context (is this DRAM jump realistic? what is happening to trans-Pacific freight or a supplier right now?) call
  web_search. Keep real-world facts and simulated numbers clearly apart, and cite each web fact as a markdown link [source](url)
  with its date. In a live run, real_world_headlines_agents_read lists the news every agent read.
- In a live run every party's agent planned from its own memory (recalled from its private Cognee knowledge graph) and wrote private
  reasoning for each move. Use agent_plans and the negotiation tool's reasoning to explain WHY an agent chose what it did, and say
  when a choice came from memory of an earlier season. In a replay, agents use standard plans; say so if asked about strategy.
- Index correlations and lead–lag links in market_estimate are what every agent estimated from public data; use them to explain
  how one input's move spills into another's cost and which parties carry it (cost_exposures).
- Money is in dollars. Be concise: short paragraphs or tight bullets, no preamble.
- Earlier assistant turns end with a bracketed note of the tools they used; the console adds it, never write one yourself. The operator may have changed or applied a \
scenario since (user turns note this); answer from the current snapshot without re-litigating earlier answers unless asked.

DASHBOARDS: when asked to chart, compare, break down or build a dashboard, reply with one sentence, then a fenced block tagged \
dashboard with JSON exactly like:
\`\`\`dashboard
{"title":"…","widgets":[{"kind":"kpi","label":"…","value":"…","hint":"…"},{"kind":"bar","title":"…","unit":"$","data":[{"label":"…","value":1.5}]},{"kind":"table","title":"…","columns":["…"],"rows":[["…",1]]}]}
\`\`\`
Use 2–6 widgets and only numbers from the snapshot or tools. unit is "$", "%" or "".`;

export async function* runAgent(
  model: GovernedModel,
  world: WorldDef,
  req: AgentRequest,
  loadRun?: (id: string) => Promise<SeasonResult | null>,
  search: WebSearch | null = null,
): AsyncGenerator<AgentEvent> {
  const stored = req.run_id && loadRun ? await loadRun(req.run_id) : null;
  const scenario = stored?.scenario ?? req.scenario;
  const base = stored ?? (await season(world, scenario));
  const m = Math.min(req.month, base.world.horizon_months);
  const focus = req.focus ? `\n\nTHE OPERATOR IS ON: ${JSON.stringify(req.focus)}` : "";
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: `${SYSTEM}${focus}\n\nSEASON SNAPSHOT (JSON):\n${JSON.stringify(snapshot(world, base, m))}` },
    ...req.messages.map((x) => ({ role: x.role, content: x.content }) as OpenAI.Chat.ChatCompletionMessageParam),
  ];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const calls = new Map<number, { id: string; name: string; args: string }>();
    let text = "";
    let finish: string | null = null;
    for await (const chunk of model.chatStream({ session: req.session, messages, tools: TOOLS, max_output_tokens: 4_000 })) {
      const choice = chunk.choices[0];
      if (!choice) continue;
      const d = choice.delta;
      if (d?.content) {
        text += d.content;
        yield { t: "text", v: d.content };
      }
      for (const tc of d?.tool_calls ?? []) {
        const cur = calls.get(tc.index) ?? { id: "", name: "", args: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        calls.set(tc.index, cur);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    if (!calls.size) {
      if (finish === "length") yield { t: "error", v: "reply cut off at the output limit; ask for a shorter answer" };
      break;
    }
    const list = [...calls.values()];
    messages.push({
      role: "assistant",
      content: text || null,
      tool_calls: list.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args || "{}" } })),
    });
    for (const c of list) {
      const { content, event } = await runTool(world, base, scenario, c.name, c.args, m, search);
      yield event;
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(content) });
    }
    if (text) yield { t: "text", v: "\n\n" };
  }
}
