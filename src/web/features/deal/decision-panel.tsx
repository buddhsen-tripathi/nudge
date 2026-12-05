import type { Mode } from "@shared/envelope";
import type { DecisionAudit } from "@shared/vault-api";
import { Cpu, Gauge, ShieldWarning, Sparkle } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { CodeChip, TierPill } from "@/components/domain";
import { Badge } from "@/components/ui/badge";
import { SectionLabel } from "@/components/ui/signal";
import { StatusPill } from "@/components/ui/status-pill";
import { Tip } from "@/components/ui/tooltip";
import { ms, pct, usd, utility } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TitleLookup } from "./envelope-packet";
import { contributions } from "./util";

const GATE_BUDGET_MS = 100;
const EASE = [0.2, 0.7, 0.2, 1] as const;

/** Neutral ramp for the three utility components: colour is reserved for status. */
const PART_SHADE = { margin: "bg-foreground", cash: "bg-foreground/55", volume: "bg-foreground/25" } as const;

const OUTCOME_STATUS: Record<string, string> = { VIOLATION: "violation", ACCEPT: "agreed", CONFIRM: "agreed", COUNTER: "negotiating" };

/** The vault's decision for one round: utility, candidates, strategist, gate. */
export function DecisionPanel({ d, mode, titleOf }: { d: DecisionAudit; mode: Mode; titleOf: TitleLookup }) {
  const c = contributions(mode, d);
  return (
    <div className="rounded-lg border border-border bg-muted/20 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <SectionLabel className="text-[10px]">Vault decision · round {d.round_number}</SectionLabel>
        <StatusPill status={OUTCOME_STATUS[d.outcome] ?? "neutral"} label={d.outcome} />
        <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <TierPill tier={d.effective_tier} escalated={d.tier_escalated} />
          {d.liquidity_mode && <Badge variant="muted">{d.liquidity_mode.replace("_", "-")}</Badge>}
          <span className="font-mono">mandate v{d.mandate_version}</span>
        </span>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <UtilityGauge d={d} />
          {c && (
            <div className="mt-4">
              <p className="mb-2 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">{c.weighted ? "Contribution to U" : "Component scores"}</p>
              <div className="relative flex h-2 w-full overflow-hidden rounded-sm bg-muted">
                {(["margin", "cash", "volume"] as const).map((k, i) => (
                  <motion.div
                    key={k}
                    className={cn("h-full", PART_SHADE[k], i > 0 && "border-l border-card")}
                    initial={{ width: 0 }}
                    animate={{ width: `${(c.weighted ? c.parts[k] : c.parts[k] / 3) * 100}%` }}
                    transition={{ duration: 0.6, delay: 0.08 * i, ease: EASE }}
                  />
                ))}
                {c.weighted && <span className="absolute -inset-y-0.5 w-px bg-red-500" style={{ left: `${d.round_target * 100}%` }} />}
              </div>
              <dl className="mt-2 grid grid-cols-3 gap-2">
                {(["margin", "cash", "volume"] as const).map((k) => (
                  <div key={k}>
                    <dt className="flex items-center gap-1.5 text-[11px] text-muted-foreground capitalize">
                      <span className={cn("size-1.5 rounded-[2px]", PART_SHADE[k])} />
                      {k}
                    </dt>
                    <dd className="mt-0.5 font-mono text-xs tabular-nums">
                      {utility(c.parts[k])}
                      {c.weights && <span className="ml-1 text-[10px] text-muted-foreground">×{c.weights[k]}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <p className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Candidate counters</p>
            <span className="font-mono text-[11px] text-muted-foreground">
              {d.candidates_considered} considered ·{" "}
              <span className={d.candidates_rejected_by_gate ? "text-red-600 dark:text-red-400" : ""}>{d.candidates_rejected_by_gate} gate-rejected</span> · {d.candidates_below_target} below target
            </span>
          </div>
          {d.candidates.length === 0 ? (
            <p className="mt-3 rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
              No counter generated this round{d.outcome === "VIOLATION" ? ": the request was refused before ranking." : "."}
            </p>
          ) : (
            <div className="mt-2 max-h-[300px] overflow-auto rounded-md border border-border bg-card">
              <table className="w-full min-w-[520px] text-xs">
                <thead className="sticky top-0 bg-card">
                  <tr className="border-b border-border text-left">
                    {["", "Kind · rationale", "Price × qty", "Nudge", "U", "Gap"].map((h) => (
                      <th key={h} className="px-2.5 py-2 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {d.candidates.map((cand) => {
                    const below = cand.utility < d.round_target;
                    return (
                      <tr key={cand.id} className={cn("border-b border-border/60 last:border-b-0", cand.chosen ? "bg-muted/60" : below && "opacity-60")}>
                        <td className="w-6 px-2.5 py-2">
                          <span className={cn("block size-2 rounded-full", cand.chosen ? "bg-foreground" : "border border-muted-foreground/50")} />
                        </td>
                        <td className="px-2.5 py-2">
                          <span className={cn("block font-mono text-[10.5px] tracking-wide", cand.chosen ? "font-semibold text-foreground" : "text-muted-foreground")}>
                            {cand.kind}
                            {cand.chosen && <span className="ml-1.5 font-sans text-[10px] font-medium tracking-normal text-muted-foreground normal-case">chosen</span>}
                          </span>
                          <CodeChip code={cand.rationale} className="mt-1" />
                        </td>
                        <td className="px-2.5 py-2 font-mono whitespace-nowrap tabular-nums">
                          {usd(cand.terms.unit_price)} <span className="text-muted-foreground">× {cand.terms.quantity}</span>
                        </td>
                        <td className="max-w-[150px] px-2.5 py-2 text-[11px] text-muted-foreground">
                          <NudgeSummary terms={cand.terms} titleOf={titleOf} />
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="flex items-center gap-2">
                            <span className={cn("font-mono tabular-nums", below ? "text-muted-foreground" : "text-foreground")}>{utility(cand.utility)}</span>
                            <span className="relative h-1 w-12 rounded-full bg-muted">
                              <span className={cn("absolute inset-y-0 left-0 rounded-full", below ? "bg-muted-foreground/40" : "bg-foreground")} style={{ width: `${Math.min(100, cand.utility * 100)}%` }} />
                              <span className="absolute -inset-y-0.5 w-px bg-red-500" style={{ left: `${d.round_target * 100}%` }} />
                            </span>
                          </div>
                        </td>
                        <td className="px-2.5 py-2 font-mono text-muted-foreground tabular-nums">{pct(cand.buyer_gap, 1)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {d.declined_addons.length > 0 && (
            <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="text-[10px] font-medium tracking-wider uppercase">Revealed preference · buyer stripped</span>
              {d.declined_addons.map((a) => (
                <span key={a} className="rounded border border-border px-1.5 py-px text-[11px] line-through">
                  {titleOf(a)}
                </span>
              ))}
            </p>
          )}
        </div>
      </div>

      <B2BContext d={d} />

      <div className="mt-4 grid gap-3 border-t border-border pt-4 md:grid-cols-[minmax(0,1fr)_220px]">
        <Strategist s={d.strategist} />
        <GateLatency value={d.gate_latency_ms} />
      </div>
      {(d.inbound_breaches.length > 0 || d.violation) && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-2 dark:border-red-500/30 dark:bg-red-500/10">
          <ShieldWarning className="size-3.5 text-red-600 dark:text-red-400" />
          <span className="mr-1 text-[10px] font-medium tracking-wider text-red-700 uppercase dark:text-red-400">Inbound breaches</span>
          {d.violation && <CodeChip code={d.violation} />}
          {d.inbound_breaches.map((b) => (
            <Badge key={b} variant="code" className="border-red-200 bg-transparent text-red-700 dark:border-red-500/30 dark:text-red-400">
              {b}
            </Badge>
          ))}
          <span className="ml-auto text-[11px] text-muted-foreground">Codes only · no limit values cross the boundary</span>
        </div>
      )}
    </div>
  );
}

/** Tenure, market and network context the vault priced this round on. Percentages only. */
function B2BContext({ d }: { d: DecisionAudit }) {
  const cells: Array<{ k: string; v: string; tip: string; tone?: "warn" | "good" }> = [];
  const r = d.relationship;
  if (r) {
    cells.push({ k: "Relationship", v: r.tenure_months >= 1 ? `${Math.floor(r.tenure_months)} mo` : "new", tip: "Verified trading history with this buyer's group." });
    if (r.qoq_units_change !== null)
      cells.push({ k: "QoQ units", v: signed(r.qoq_units_change, 0), tip: "Units this quarter vs the previous full quarter, group-wide.", tone: r.qoq_units_change >= 0 ? "good" : "warn" });
    if (r.loyalty_discount_pct > 0) cells.push({ k: "Loyalty", v: pct(r.loyalty_discount_pct, 1), tip: "Relationship pricing the vault may grant.", tone: "good" });
  }
  const m = d.market;
  if (m) {
    cells.push({ k: "Inputs vs plan", v: signed(m.cost_drift_pct, 1), tip: `Partner and index input costs vs planning cost, priced as of ${new Date(m.priced_as_of).toLocaleDateString()}.`, tone: m.cost_drift_pct > 0 ? "warn" : "good" });
    if (m.tenure_risk_pct > 0) cells.push({ k: "Tenure premium", v: pct(m.tenure_risk_pct, 1), tip: "Cost uplift for holding a fixed price over the committed months.", tone: "warn" });
    if (m.index_clause) cells.push({ k: "Index clause", v: m.index_clause, tip: "Price follows this index beyond the dead band, so no tenure premium." });
    if (m.quote_expired) cells.push({ k: "Quote", v: "expired · repriced", tip: "The buyer accepted after the quote lapsed; priced at today's market.", tone: "warn" });
  }
  const n = d.network;
  if (n) {
    if (n.capacity_utilization !== null) cells.push({ k: "Capacity", v: pct(n.capacity_utilization), tip: "This quarter's booked units including this deal.", tone: n.capacity_utilization > 1 ? "warn" : undefined });
    if (n.scarcity_pct > 0) cells.push({ k: "Scarcity", v: pct(n.scarcity_pct, 1), tip: "Premium on cost as the quarter fills up.", tone: "warn" });
    cells.push({ k: "Group credit", v: n.credit_ok ? "within limit" : "at limit", tip: "Open invoices across the buyer's corporate group.", tone: n.credit_ok ? undefined : "warn" });
  }
  if (d.memory) cells.push({ k: "Memory", v: d.memory.recalled ? "recalled" : "none", tip: "Whether past negotiations with this group were recalled (Cognee). The brief stays in the vault." });
  if (cells.length === 0) return null;
  return (
    <div className="mt-4 border-t border-border pt-4">
      <p className="mb-2 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Tenure · market · network</p>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        {cells.map((c) => (
          <Tip key={c.k} content={c.tip}>
            <span className="text-xs">
              <span className="text-muted-foreground">{c.k} </span>
              <span className={cn("font-mono tabular-nums", c.tone === "warn" ? "text-amber-600 dark:text-amber-400" : c.tone === "good" ? "text-emerald-600 dark:text-emerald-400" : "text-foreground")}>{c.v}</span>
            </span>
          </Tip>
        ))}
      </div>
    </div>
  );
}

const signed = (x: number, digits: number) => `${x > 0 ? "+" : ""}${pct(x, digits)}`;

function NudgeSummary({ terms, titleOf }: { terms: DecisionAudit["candidates"][number]["terms"]; titleOf: TitleLookup }) {
  const bits: string[] = [];
  for (const a of terms.bundle_addon_items) bits.push(`+${titleOf(a.listing_id).split(" ").slice(0, 2).join(" ")}`);
  bits.push(terms.net_days ? `net ${terms.net_days}` : "net 0");
  if (terms.upfront_pct > 0 && terms.upfront_pct < 1) bits.push(`${pct(terms.upfront_pct)} up`);
  if (terms.commitment_months) bits.push(`${terms.commitment_months}mo`);
  if (terms.price_adjustment) bits.push(`idx ${pct(terms.price_adjustment.pass_through_pct)}`);
  return <span className="line-clamp-2">{bits.join(" · ")}</span>;
}

function Strategist({ s }: { s: DecisionAudit["strategist"] }) {
  if (!s) {
    return (
      <div className="flex items-start gap-2.5 text-xs text-muted-foreground">
        <Cpu className="mt-0.5 size-4 shrink-0" />
        <span>No strategist pass this round (deterministic gate decision).</span>
      </div>
    );
  }
  const llm = s.source === "llm";
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md border border-border bg-card text-muted-foreground">
        {llm ? <Sparkle className="size-3.5" /> : <Cpu className="size-3.5" />}
      </span>
      <div className="min-w-0">
        <p className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Strategist · {llm ? "LLM via governed route" : "deterministic ranker"}</p>
        <p className="mt-1.5 font-serif text-[15px] leading-snug text-foreground italic">“{s.summary}”</p>
        <p className="mt-1 text-[11px] text-muted-foreground">The strategist only picks among gate-approved candidates; it never sees floors.</p>
      </div>
    </div>
  );
}

function GateLatency({ value }: { value: number }) {
  const share = Math.min(1, value / GATE_BUDGET_MS);
  const ok = value < GATE_BUDGET_MS;
  return (
    <Tip content="The Policy Gate is deterministic code inside the vault. Every candidate and every inbound envelope passes through it.">
      <div className="rounded-md border border-border bg-card px-3 py-2.5">
        <p className="flex items-center gap-1.5 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
          <Gauge className="size-3" /> Policy gate
        </p>
        <p className="mt-1.5 flex items-baseline gap-2">
          <span className="font-mono text-xl leading-none font-semibold tabular-nums">{ms(value)}</span>
          <span className={cn("text-[11px]", ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400")}>{ok ? `under ${GATE_BUDGET_MS}ms budget` : "over budget"}</span>
        </p>
        <div className="mt-2 h-1 rounded-full bg-muted">
          <motion.div className="h-full rounded-full bg-foreground" initial={{ width: 0 }} animate={{ width: `${Math.max(1.5, share * 100)}%` }} transition={{ duration: 0.6, ease: EASE }} />
        </div>
      </div>
    </Tip>
  );
}

/** Semicircle gauge: outbound U, with the round target, base target and the buyer's inbound U marked. */
export function UtilityGauge({ d }: { d: DecisionAudit }) {
  const R = 78;
  const cx = 100;
  const cy = 92;
  const pt = (v: number, r = R) => {
    const a = Math.PI * (1 - Math.min(1, Math.max(0, v)));
    return [cx + r * Math.cos(a), cy - r * Math.sin(a)] as const;
  };
  const arc = (v: number) => {
    const [x0, y0] = pt(0);
    const [x1, y1] = pt(v);
    return `M ${x0} ${y0} A ${R} ${R} 0 0 1 ${x1} ${y1}`;
  };
  const total = d.outbound_utility?.total ?? null;
  const clears = total !== null && total >= d.base_target - 1e-9;
  const tick = (v: number, cls: string, len = 10) => {
    const [x0, y0] = pt(v, R - len / 2 - 6);
    const [x1, y1] = pt(v, R + len / 2 + 6);
    return <line x1={x0} y1={y0} x2={x1} y2={y1} className={cls} strokeWidth={1.5} />;
  };
  const [tx, ty] = pt(d.round_target, R + 20);
  return (
    <div>
      <div className="relative">
        <svg viewBox="0 0 200 112" className="w-full overflow-visible">
          {Array.from({ length: 11 }, (_, i) => {
            const [x0, y0] = pt(i / 10, R + 8);
            const [x1, y1] = pt(i / 10, R + (i % 5 === 0 ? 13 : 11));
            return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} className="stroke-muted-foreground/40" strokeWidth={0.8} />;
          })}
          <path d={arc(1)} fill="none" className="stroke-muted" strokeWidth={9} />
          {total !== null && (
            <motion.path
              d={arc(total)}
              fill="none"
              className={clears ? "stroke-foreground" : "stroke-muted-foreground/50"}
              strokeWidth={9}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.6, ease: EASE }}
            />
          )}
          {tick(d.base_target, "stroke-muted-foreground/60", 8)}
          {tick(d.round_target, "stroke-red-500", 14)}
          {d.inbound_utility !== null &&
            (() => {
              const [bx, by] = pt(d.inbound_utility, R);
              return <circle cx={bx} cy={by} r={4.2} className="fill-card stroke-foreground" strokeWidth={2} />;
            })()}
          <text x={tx} y={ty} textAnchor="middle" className="fill-foreground font-mono text-[7.5px]">
            {utility(d.round_target)}
          </text>
        </svg>
        <div className="absolute inset-x-0 bottom-0 text-center">
          <p className="font-mono text-[28px] leading-none font-semibold tracking-tight tabular-nums">{total !== null ? utility(total) : "—"}</p>
          <p className="mt-1 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">{total !== null ? "Seller utility U" : "No counter scored"}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap justify-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="h-2.5 w-px bg-red-500" />
          round target
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-px bg-muted-foreground/60" />
          base <span className="font-mono">{utility(d.base_target)}</span>
        </span>
        {d.inbound_utility !== null && (
          <span className="flex items-center gap-1">
            <span className="size-1.5 rounded-full border border-foreground" />
            buyer ask <span className="font-mono">{utility(d.inbound_utility)}</span>
          </span>
        )}
      </div>
    </div>
  );
}
