/**
 * Negotiation memory for the round engine: recall a brief before choosing a counter, and queue
 * verified facts after each round, agreement and market move.
 *
 * Rules that keep memory safe to use:
 *  - Facts are composed here from structured data only (envelope numbers and enums, desk-verified
 *    quarterly stats, percent moves of feeds). No buyer free text exists to store, and no floor,
 *    unit cost, margin or partner price is ever written: Cognee is an external service.
 *  - The brief is advisory input to the strategist, which can only pick among counters that the
 *    deterministic Policy Gate already approved. Memory can change which trade-off is offered,
 *    never whether a term is allowed.
 *  - Memory never blocks a round: recall has a short timeout and writes are batched in the background.
 */
import type { Envelope, Terms } from "../shared/envelope.ts";
import type { Relationship } from "../shared/vault-api.ts";
import type { CogneeMemory } from "./memory.ts";

export interface RecallQuery {
  deal_id: string;
  buyer_id: string;
  group_id: string | null;
  listing_title: string;
}

export interface NegotiationMemoryPort {
  /** A short brief of what is known about this buyer and its group, or null (disabled, empty, slow). */
  recall(q: RecallQuery): Promise<string | null>;
  /** Queue facts for writing; returns how many were accepted (duplicates are dropped). */
  record(facts: string[]): number;
}

const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function describeTermsForMemory(t: Terms): string {
  const parts = [`${t.quantity} units at ${usd(t.unit_price)}`, t.net_days === 0 ? "paid up front" : `Net-${t.net_days} with ${pct(t.upfront_pct)} deposit`];
  parts.push(t.commitment_months > 0 ? `${t.commitment_months}-month commitment` : "no commitment");
  if (t.price_adjustment) {
    parts.push(`price indexed to ${t.price_adjustment.index_id} at ${pct(t.price_adjustment.pass_through_pct)} pass-through, ${pct(t.price_adjustment.band_pct)} band`);
  } else if (t.commitment_months > 0) parts.push("fixed price");
  return parts.join(", ");
}

const who = (q: { buyer_id: string; group_id: string | null }) => `Buyer ${q.buyer_id}${q.group_id ? ` (group ${q.group_id})` : ""}`;

/** One fact per negotiation round: what the buyer asked for and how the seller answered. */
export function roundFact(q: RecallQuery, date: string, inbound: Envelope, outbound: Envelope | null, kind: string | null): string {
  const asked = inbound.terms ? `${inbound.action === "ACCEPT" ? "accepted" : "offered"} ${describeTermsForMemory(inbound.terms)}` : inbound.action.toLowerCase().replace("_", " ");
  const answer = !outbound
    ? "the negotiation closed"
    : outbound.terms
      ? `the seller ${outbound.action === "ACCEPT" ? "accepted" : `countered (${(outbound.rationale_code ?? "").toLowerCase().replaceAll("_", " ")}${kind ? `, ${kind.toLowerCase()} lever` : ""}) with`} ${describeTermsForMemory(outbound.terms)}`
      : `the seller answered ${outbound.action.toLowerCase().replace("_", " ")}`;
  return `${date}: ${who(q)} negotiating ${q.listing_title}, deal ${q.deal_id} round ${inbound.round_number}: ${asked}; ${answer}.`;
}

export function agreementFact(q: RecallQuery, date: string, terms: Terms, rounds: number, levers: string[]): string {
  return `${date}: ${who(q)} signed deal ${q.deal_id} for ${q.listing_title} after ${rounds} round(s): ${describeTermsForMemory(terms)}.${levers.length ? ` Levers that closed it: ${levers.join(", ")}.` : ""}`;
}

/** Quarter-over-quarter rollups, written once per buyer per quarter. */
export function relationshipFacts(q: RecallQuery, r: Relationship): string[] {
  const out: string[] = [];
  const quarters = r.quarters;
  for (let i = 0; i < quarters.length; i++) {
    const cur = quarters[i]!;
    const prev = quarters[i - 1];
    const change = prev && prev.units > 0 ? ` (${cur.units >= prev.units ? "+" : ""}${pct(cur.units / prev.units - 1)} units QoQ)` : "";
    out.push(
      `${who(q)} in ${cur.quarter}: ${cur.orders} order(s), ${cur.units} units, ${usd(cur.gross)} gross${change}; ${cur.late} late payment(s), ${cur.disputes} dispute(s).`,
    );
  }
  out.push(`${who(q)} has traded with this seller for ${Math.floor(r.tenure_months)} months; lifetime gross ${usd(r.lifetime_gross)}; late-payment rate ${pct(r.late_rate)}.`);
  return out;
}

export function marketFact(date: string, feedName: string, kind: "PARTNER" | "INDEX", change: number, days: number): string {
  return `${date}: ${kind === "PARTNER" ? "Supplier input" : "Market index"} "${feedName}" moved ${change >= 0 ? "+" : ""}${pct(change)} over ${days} days.`;
}

export const RECALL_QUESTION = (q: RecallQuery) =>
  `Brief a B2B sales negotiator before their next counter-offer to buyer ${q.buyer_id}${q.group_id ? ` or any company in group ${q.group_id}` : ""} for ${q.listing_title}. ` +
  "In at most 6 short bullet points: quarter-over-quarter volume and payment trend; which levers this buyer accepted or conceded first in past negotiations (price, payment days, deposit, commitment length, index clause, volume); what they resisted; and any recent supplier or market price moves. Only state facts from memory; say 'no history' if there is none.";

/** Cognee-backed memory: one dataset per seller, a per-deal brief cache, batched background writes. */
export class CogneeNegotiationMemory implements NegotiationMemoryPort {
  private readonly cognee: CogneeMemory;
  private readonly dataset: string;
  private readonly recallTimeoutMs: number;
  private readonly briefs = new Map<string, { at: number; text: string | null }>();
  private readonly written = new Set<string>();
  private queue: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  /** Last recall/write problems, for the owner. Never sent to the desk. */
  readonly log: Array<{ at: string; event: string; detail: string }> = [];

  constructor(cognee: CogneeMemory, sellerId: string, opts: { recallTimeoutMs?: number } = {}) {
    this.cognee = cognee;
    this.dataset = `nudge-${sellerId}`;
    this.recallTimeoutMs = opts.recallTimeoutMs ?? 8_000;
  }

  get datasetName() {
    return this.dataset;
  }

  /** Facts waiting for the next batched write, and facts written this process. */
  get counts() {
    return { queued: this.queue.length, written: this.written.size };
  }

  private note(event: string, detail: string) {
    this.log.push({ at: new Date().toISOString(), event, detail: detail.slice(0, 300) });
    if (this.log.length > 50) this.log.shift();
  }

  async recall(q: RecallQuery): Promise<string | null> {
    const cached = this.briefs.get(q.deal_id);
    if (cached && Date.now() - cached.at < 60 * 60_000) return cached.text;
    let text: string | null = null;
    try {
      const datasets = await this.cognee.datasets();
      if (!datasets.some((d) => d.name === this.dataset)) {
        this.briefs.set(q.deal_id, { at: Date.now(), text: null });
        return null;
      }
      const answer = await Promise.race([
        this.cognee.search(RECALL_QUESTION(q), { datasets: [this.dataset] }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`recall timed out after ${this.recallTimeoutMs}ms`)), this.recallTimeoutMs)),
      ]);
      text = briefFrom(answer);
      this.note("recall", `${q.deal_id}: ${text ? `${text.length} chars` : "empty"}`);
    } catch (error) {
      this.note("recall_failed", error instanceof Error ? error.message : String(error));
      // Don't cache failures: the next round retries.
      return null;
    }
    this.briefs.set(q.deal_id, { at: Date.now(), text });
    return text;
  }

  record(facts: string[]): number {
    let accepted = 0;
    for (const f of facts) {
      if (this.written.has(f)) continue;
      this.written.add(f);
      this.queue.push(f);
      accepted++;
    }
    if (accepted && !this.timer) this.timer = setTimeout(() => void this.flush(), 2_000);
    return accepted;
  }

  /** Writes queued facts in one remember call (add + cognify runs in the background on Cognee). */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.flushing) await this.flushing;
    const batch = this.queue.splice(0);
    if (!batch.length) return;
    this.flushing = this.cognee
      .remember(this.dataset, batch)
      .then((r) => this.note("remember", `${batch.length} fact(s) → ${r.status}`))
      .catch((error) => {
        this.note("remember_failed", error instanceof Error ? error.message : String(error));
        for (const f of batch) this.written.delete(f);
      })
      .finally(() => {
        this.flushing = null;
      });
    await this.flushing;
  }

  /** Forget cached briefs (e.g. after new facts land), so the next round recalls fresh. */
  invalidate(dealId?: string) {
    if (dealId) this.briefs.delete(dealId);
    else this.briefs.clear();
  }
}

/** Cognee search answers come back in a few shapes; pull out readable text and cap its length. */
export function briefFrom(answer: unknown, max = 1_200): string | null {
  const texts: string[] = [];
  const visit = (v: unknown, depth: number) => {
    if (depth > 4 || texts.join("").length > max) return;
    if (typeof v === "string") texts.push(v);
    else if (Array.isArray(v)) for (const x of v) visit(x, depth + 1);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      for (const key of ["search_result", "answer", "text", "content", "result"]) if (key in o) visit(o[key], depth + 1);
    }
  };
  visit(answer, 0);
  const text = texts.join("\n").trim();
  if (!text || /^no history\.?$/i.test(text)) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
