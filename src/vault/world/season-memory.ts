/**
 * Long-term memory for every party's agent, in Cognee (knowledge-graph memory).
 *
 * One dataset per party, holding only what that party could know: its own negotiations (its offers and the other
 * side's counters), tenders it ran or bid on and their outcomes, pilots it ran, its own settlements and margins,
 * and public market moves. Agents recall from their own dataset only, so a supplier never reads the buyer's ranges
 * and vice versa.
 *
 * Prior seasons are seeded by replaying the world one and two years earlier (with that year's market). Every live
 * run is written back when it ends, so the next run remembers it.
 */
import type { SeasonEvent, SeasonResult, SeasonScenario, WorldDef } from "../../shared/world-api.ts";
import type { CogneeMemory, Dataset } from "../memory.ts";
import { briefFrom } from "../recall.ts";

export const datasetFor = (party: string) => `nudge-season-${party.replaceAll("_", "-")}`;

const usd = (c: number | null | undefined) => (c == null ? "n/a" : `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;

function monthName(r: SeasonResult, m: number) {
  const d = new Date(r.months[Math.min(m, r.months.length - 1)]!);
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** Facts one party could know about a finished (or running) season, as plain sentences for Cognee. */
export function seasonFacts(r: SeasonResult, partyId: string): string[] {
  const name = new Map(r.parties.map((p) => [p.id, p.name]));
  const me = name.get(partyId) ?? partyId;
  const season = r.world.name;
  const out: string[] = [];
  const idx = new Map(r.indices.map((i) => [i.id, i.name]));
  for (const e of r.events) {
    if (e.kind === "SHOCK") out.push(`${monthName(r, e.month)} (${season}): market shock: ${e.summary}.`);
  }
  for (const s of r.market.spillovers) {
    if (Math.abs(s.pct_now) + Math.abs(s.pct_next) < 0.01) continue;
    out.push(`${monthName(r, s.month)} (${season}): after ${idx.get(s.source)} moved, ${idx.get(s.target)} followed ${pct(s.pct_now)} the same month and ${pct(s.pct_next)} the month after.`);
  }
  for (const t of r.tenders) {
    const buyer = name.get(t.buyer)!;
    const amBuyer = t.buyer === partyId;
    const myBids = t.bids.filter((b) => amBuyer || b.bidder === partyId);
    if (!amBuyer && !myBids.length) continue;
    if (amBuyer && t.issued_month !== null)
      out.push(`${monthName(r, t.issued_month)} (${season}): ${me} tendered ${t.quantity?.toLocaleString("en-US")} units of ${t.title}, inviting ${t.bidders.map((b) => name.get(b.party)).join(" and ")}. ${me}'s projected fair price was ${usd(t.range_history[0]?.fair)}.`);
    for (const b of myBids) {
      const seller = name.get(b.bidder)!;
      const asks = b.rounds.map((x) => x.seller).filter((x): x is number => x !== null);
      const offers = b.rounds.map((x) => x.buyer).filter((x): x is number => x !== null);
      const head = `${monthName(r, b.month)} (${season}): ${buyer} negotiated ${t.title} with ${seller}:`;
      const path = `${buyer} offered ${usd(offers[0])} rising to ${usd(offers.at(-1))}; ${seller} asked ${usd(asks[0])}${asks.length > 1 ? ` and ended at ${usd(asks.at(-1))}` : ""} over ${b.rounds.length} rounds`;
      const held = asks.length > 1 && new Set(asks).size === 1 ? ` (${seller} never moved on price${t.bidders.length === 1 ? ", sole source" : ""})` : asks.length > 1 ? (asks.at(-1)! < asks[0]! ? ` (${seller} conceded ${pct(asks.at(-1)! / asks[0]! - 1)})` : ` (${seller} raised its ask ${pct(asks.at(-1)! / asks[0]! - 1)} as terms changed)`) : "";
      const end = b.outcome === "AGREED" ? `; agreed ${usd(b.terms!.unit_price)}${b.terms!.price_adjustment ? `, ${Math.round(b.terms!.price_adjustment.pass_through_pct * 100)}% linked to ${idx.get(b.terms!.price_adjustment.index_id)}` : ", fixed price"}.` : "; no deal.";
      out.push(`${head} ${path}${held}${end}`);
    }
    for (const e of r.events.filter((x) => x.tender === t.id)) {
      const mine = amBuyer || e.party === partyId || e.counterparty === partyId;
      if (!mine) continue;
      if (e.kind === "PILOT_PASSED" || e.kind === "PILOT_FAILED") out.push(`${monthName(r, e.month)} (${season}): ${t.title} pilot: ${e.summary}${e.kind === "PILOT_FAILED" ? `; ${name.get(e.party)} was ruled out by ${buyer}` : ""}.`);
      if (e.kind === "ESCALATED" && amBuyer) out.push(`${monthName(r, e.month)} (${season}): ${buyer}'s autopilot escalated ${t.title} to the operator: ${e.summary.replace(/^Needs a decision: /, "")}.`);
      if (e.kind === "APPROVED") out.push(`${monthName(r, e.month)} (${season}): the operator approved ${name.get(e.counterparty ?? "")} for ${t.title} above ${buyer}'s range.`);
      if (e.kind === "EXCLUDED") out.push(`${monthName(r, e.month)} (${season}): ${e.summary}.`);
    }
    const a = t.award;
    if (a && (amBuyer || a.bidder === partyId)) out.push(`${monthName(r, a.month)} (${season}): ${buyer} awarded ${t.title} to ${name.get(a.bidder)} at ${usd(a.terms.unit_price)}${a.by === "operator" ? " with operator approval" : " on autopilot"}.`);
    else if (a && myBids.length) out.push(`${monthName(r, a.month)} (${season}): ${buyer} awarded ${t.title} to a competitor; ${me} lost.`);
    if (t.settlement && a && (amBuyer || a.bidder === partyId))
      out.push(`${season}: ${t.title} settled at ${usd(t.settlement.unit_price)} per unit${t.settlement.index_adjustment_pct ? ` (${pct(t.settlement.index_adjustment_pct)} index adjustment)` : ""}.`);
  }
  const o = r.outlooks.find((x) => x.party === partyId);
  for (const s of o?.selling ?? []) if (s.realized_margin !== null) out.push(`${season}: ${me}'s realized margin on ${s.title} was ${(s.realized_margin * 100).toFixed(1)}%.`);
  return out;
}

/** This season's events a party has seen up to now (working memory, before anything reaches Cognee). */
export function visibleTo(e: SeasonEvent, partyId: string, buyerOf: (tender: string) => string | undefined): boolean {
  if (e.kind === "SHOCK" || e.kind === "SPILLOVER") return true;
  if (e.party === partyId || e.counterparty === partyId) return true;
  return e.tender !== null && buyerOf(e.tender) === partyId;
}

export interface SeedState {
  status: "idle" | "running" | "done" | "error";
  started_at: string | null;
  finished_at: string | null;
  detail: string;
  facts: number;
}

export class SeasonMemory {
  readonly cognee: CogneeMemory;
  private recalls = new Map<string, Promise<string | null>>();
  seed: SeedState = { status: "idle", started_at: null, finished_at: null, detail: "", facts: 0 };
  readonly log: Array<{ at: string; event: string; detail: string }> = [];

  constructor(cognee: CogneeMemory) {
    this.cognee = cognee;
  }

  private note(event: string, detail: string) {
    this.log.push({ at: new Date().toISOString(), event, detail: detail.slice(0, 300) });
    if (this.log.length > 100) this.log.shift();
  }

  async datasets(): Promise<Dataset[]> {
    return (await this.cognee.datasets()).filter((d) => d.name.startsWith("nudge-season-"));
  }

  /** Recall from one party's own dataset (cached per question for an hour). */
  recall(party: string, question: string, timeoutMs = 30_000): Promise<string | null> {
    const key = `${party}|${question}`;
    const hit = this.recalls.get(key);
    if (hit) return hit;
    const p = (async () => {
      try {
        const answer = await Promise.race([
          this.cognee.search(question, { datasets: [datasetFor(party)] }),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`recall timed out after ${timeoutMs}ms`)), timeoutMs)),
        ]);
        const text = briefFrom(answer, 1_400);
        this.note("recall", `${party}: ${text ? `${text.length} chars` : "empty"}`);
        return text;
      } catch (e) {
        this.note("recall_failed", `${party}: ${e instanceof Error ? e.message : String(e)}`);
        this.recalls.delete(key);
        return null;
      }
    })();
    this.recalls.set(key, p);
    setTimeout(() => this.recalls.delete(key), 60 * 60_000);
    return p;
  }

  /** Write facts for each party (background cognify on Cognee). Returns facts written. */
  async write(byParty: Map<string, string[]>, wait = false): Promise<number> {
    let n = 0;
    this.lastFailed = [];
    await Promise.all(
      [...byParty].map(async ([party, facts]) => {
        if (!facts.length) return;
        try {
          const r = await this.cognee.remember(datasetFor(party), facts, { wait, timeoutMs: 600_000 });
          n += facts.length;
          this.note("remember", `${party}: ${facts.length} facts → ${r.status}`);
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          this.lastFailed.push(`${party} (${why.slice(0, 80)})`);
          this.note("remember_failed", `${party}: ${why}`);
        }
      }),
    );
    this.recalls.clear();
    return n;
  }

  /** Parties whose last write failed, with the reason. */
  lastFailed: string[] = [];

  /** The seeding job in flight (await it where background work cannot outlive the request). */
  seeding: Promise<void> | null = null;

  /** Resets every party's dataset, replays prior seasons and writes each party's view of them. Runs in the background; poll `seed`. */
  startSeed(world: WorldDef, run: (w: WorldDef, s: SeasonScenario) => Promise<SeasonResult>): SeedState {
    if (this.seed.status === "running") return this.seed;
    this.seed = { status: "running", started_at: new Date().toISOString(), finished_at: null, detail: "clearing old memory", facts: 0 };
    this.seeding = (async () => {
      try {
        // Start every party from a clean slate so its graph matches the current world (tenders change between versions).
        for (const d of await this.datasets()) await this.cognee.deleteDataset(d.id).catch(() => undefined);
        this.seed.detail = "replaying prior seasons";
        const byParty = new Map<string, string[]>(world.parties.map((p) => [p.id, []]));
        for (const prior of priorSeasons(world)) {
          const r = await run(prior.world, prior.scenario);
          for (const p of world.parties) byParty.get(p.id)!.push(...seasonFacts(r, p.id));
        }
        this.seed.detail = "writing to Cognee and building each party's graph";
        this.seed.facts = await this.write(byParty, true);
        const failed = this.lastFailed;
        this.seed = {
          ...this.seed,
          status: failed.length ? "error" : "done",
          finished_at: new Date().toISOString(),
          detail: `${this.seed.facts} facts across ${byParty.size - failed.length} of ${byParty.size} parties${failed.length ? `; failed: ${failed.join(", ")}` : ""}`,
        };
      } catch (e) {
        this.seed = { ...this.seed, status: "error", finished_at: new Date().toISOString(), detail: e instanceof Error ? e.message : String(e) };
      } finally {
        this.seeding = null;
      }
    })();
    return this.seed;
  }

  /** A party's knowledge graph as stored in Cognee (trimmed for display). */
  async graph(party: string, max = 160) {
    const ds = (await this.datasets()).find((d) => d.name === datasetFor(party));
    if (!ds) return { dataset: datasetFor(party), nodes: [], edges: [] };
    const g = await this.cognee.graph(ds.id);
    const nodes = g.nodes.filter((n) => !["NodeSet", "TextDocument", "DocumentChunk", "TextSummary"].includes(n.type)).slice(0, max);
    const keep = new Set(nodes.map((n) => n.id));
    return {
      dataset: ds.name,
      nodes: nodes.map((n) => ({ id: n.id, label: n.label, type: n.type, description: typeof n.properties?.description === "string" ? n.properties.description.slice(0, 240) : null })),
      edges: g.edges.filter((e) => keep.has(e.source) && keep.has(e.target) && e.source !== e.target).map((e) => ({ source: e.source, target: e.target, label: e.label })),
    };
  }
}

/** The same world one and two years earlier, each with that year's market events. */
export function priorSeasons(world: WorldDef): Array<{ world: WorldDef; scenario: SeasonScenario }> {
  const shift = (years: number): WorldDef => {
    const d = new Date(world.start);
    d.setUTCFullYear(d.getUTCFullYear() - years);
    const yr = d.getUTCFullYear();
    return { ...world, id: `${world.id}_${yr}`, name: world.name.replace(/\d{4}$/, String(yr)), start: d.toISOString(), history_seed: world.history_seed - years * 101 };
  };
  return [
    {
      world: shift(2),
      scenario: { seed: 3, shocks: [{ month: 3, index: "idx_lithium_carbonate", pct: 0.35, label: "Lithium carbonate spikes 35%" }], approvals: ["t_soc"], liquidity: {} },
    },
    {
      world: shift(1),
      scenario: {
        seed: 11,
        shocks: [
          { month: 2, index: "idx_dram_8gb", pct: 0.3, label: "DRAM contract prices jump 30%" },
          { month: 6, index: "idx_container_freight", pct: 0.25, label: "Trans-Pacific freight +25% on port congestion" },
        ],
        approvals: ["t_soc"],
        liquidity: {},
      },
    },
  ];
}

export function recallQuestion(role: "buyer" | "seller", me: string, counterparties: string[], product: string): string {
  return role === "buyer"
    ? `Brief ${me}'s procurement agent before it tenders ${product} to ${counterparties.join(" and ")}. From past seasons: prices each supplier asked and agreed, how far each conceded and in how many rounds, pilot results against ${me}'s gate, escalations to the operator, index clauses and settlements, and market shocks that hit these inputs. At most 6 bullets with years and numbers. Only facts from memory; say 'no history' if none.`
    : `Brief ${me}'s sales agent before it quotes ${counterparties.join(" and ")} for ${product}. From past seasons: how that buyer's agent opened and how far it rose, how many rounds, who won and at what price, pilot gates, whether we were the only bidder, our realized margins and market shocks that hit our costs. At most 6 bullets with years and numbers. Only facts from memory; say 'no history' if none.`;
}
