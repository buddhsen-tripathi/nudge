import type { Liquidity, PartyDef, ProductOutlook, SeasonResult, WorldDef } from "@shared/world-api";
import { Chart, Legend, type Series } from "@/components/charts";
import { KV, Metric, Panel, Segmented } from "@/components/kit";
import { StatusPill } from "@/components/ui/status-pill";
import { int, pct, usd } from "@/lib/format";
import { committedAt, holderAt, involves, monthLabel, partyNames, setLiquidity, statusAt, termsShort } from "@/lib/season";
import { cn } from "@/lib/utils";
import { EventFeed } from "@/features/season/events";
import { openDetail } from "@/lib/detail";
import { DetailLink } from "./link";
import { TenderTable } from "@/features/season/tender-table";

const ROLE_ORDER = ["retailer", "brand", "component", "assembler", "logistics"] as const;
export const ROLE_LABEL: Record<string, string> = { retailer: "Retail", brand: "Brand", component: "Components", assembler: "Assembly", logistics: "Logistics" };

function Switcher({ result, current }: { result: SeasonResult; current: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {ROLE_ORDER.map((role) => {
        const ps = result.parties.filter((p) => p.role === role);
        if (!ps.length) return null;
        return (
          <div key={role} className="flex items-center gap-1.5">
            <span className="text-[11px] tracking-wider text-muted-foreground uppercase">{ROLE_LABEL[role]}</span>
            {ps.map((p) => (
              <button
                type="button"
                key={p.id}
                onClick={() => openDetail({ kind: "party", id: p.id })}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
                  p.id === current ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                {p.name}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** A party in the side panel: its position, cost projections, quotes, private mandate and activity. */
export function PartyDetail({ result, world, def, month }: { result: SeasonResult; world: WorldDef; def: PartyDef; month: number }) {
  const names = partyNames(result);
  const live = result.parties.find((p) => p.id === def.id)!;
  const outlook = result.outlooks.find((o) => o.party === def.id)!;
  const { spend, revenue } = committedAt(result, def.id, month);
  const runs = result.tenders.filter((t) => t.buyer === def.id);
  const bids = result.tenders.flatMap((t) => t.bids.filter((b) => b.bidder === def.id && b.month <= month).map((b) => ({ t, b })));
  const won = result.tenders.filter((t) => holderAt(result, t.id, month).holder?.party === def.id && holderAt(result, t.id, month).holder?.stage === "award").length;
  const sells = outlook.selling.filter((s) => result.tenders.some((t) => t.bidders.some((b) => b.party === def.id && b.product === s.product)));

  return (
    <div className="space-y-4">
      <Switcher result={result} current={def.id} />
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">Liquidity what-if</span>
        <Segmented<Liquidity>
          size="sm"
          value={live.liquidity}
          options={[
            { value: "CASH_RICH", label: "Cash-rich" },
            { value: "RUNWAY", label: "Runway" },
          ]}
          onChange={(v) => setLiquidity(def.id, v === def.liquidity ? null : v)}
        />
        <span className="text-[11px] text-muted-foreground">re-runs the season</span>
      </div>
      <div className="grid grid-cols-2 gap-4 rounded-lg border border-border bg-card px-4 py-3 md:grid-cols-4">
        <Metric label="Committed spend" value={usd(spend, { compact: true })} sub={runs.length ? `${runs.length} tender${runs.length === 1 ? "" : "s"} it runs` : "buys nothing here"} />
        <Metric label="Committed revenue" value={usd(revenue, { compact: true })} sub={bids.length ? `${won} won of ${new Set(bids.map((x) => x.t.id)).size} bid on` : "no bids yet"} />
        <Metric label="Liquidity" value={live.liquidity === "RUNWAY" ? "Runway" : "Cash-rich"} sub={live.liquidity === "RUNWAY" ? "trades price for early cash" : "holds price, carries terms"} />
        <Metric label="As of" value={`M${month}`} sub={monthLabel(result, month, "long")} />
      </div>

      {sells.map((s) => (
        <ProductPanel key={s.product} result={result} s={s} month={month} partyId={def.id} />
      ))}

      {runs.length > 0 && (
        <Panel title={`Tenders ${def.name} runs`}>
          <TenderTable result={result} month={month} tenders={runs} />
        </Panel>
      )}

      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          {bids.length > 0 && (
            <Panel title="Quotes it gave">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-[11px] tracking-wider text-muted-foreground uppercase">
                      <th className="py-2 pr-3 font-medium">Tender</th>
                      <th className="py-2 pr-3 font-medium">Month</th>
                      <th className="py-2 pr-3 font-medium">Outcome</th>
                      <th className="py-2 pr-3 font-medium">Price</th>
                      <th className="py-2 pr-3 font-medium">Its cost P50</th>
                      <th className="py-2 font-medium">Margin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {bids.map(({ t, b }, i) => {
                      const price = b.terms?.unit_price ?? Math.min(...b.rounds.map((r) => r.seller ?? Infinity));
                      const { holder, excluded } = holderAt(result, t.id, month);
                      const outcome = excluded.includes(def.id) ? "ruled out" : holder?.party === def.id ? (holder.stage === "pilot" ? "piloting" : "won") : b.outcome === "AGREED" ? (holder ? "lost" : "agreed") : "no deal";
                      return (
                        <tr key={i}>
                          <td className="py-2 pr-3">
                            <DetailLink to={{ kind: "tender", id: t.id }}>{t.title}</DetailLink>
                            <p className="text-xs text-muted-foreground">for {names.get(t.buyer)}</p>
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs">M{b.month}</td>
                          <td className="py-2 pr-3">
                            <StatusPill status={outcome} bucket={outcome === "won" ? "positive" : outcome === "ruled out" ? "error" : outcome === "piloting" || outcome === "agreed" ? "progress" : "neutral"} />
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs">
                            {usd(price)}
                            <span className="block text-muted-foreground">{b.terms ? termsShort({ terms: b.terms }) : `${b.rounds.length} rounds`}</span>
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs">{usd(b.seller_cost.p50)}</td>
                          <td className="py-2 font-mono text-xs">{Number.isFinite(price) ? pct(1 - b.seller_cost.p50 / price, 1) : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
          <Panel title="Private mandate (visible to this party only)">
            <Brief def={def} world={world} />
          </Panel>
        </div>
        <Panel title="Activity" bodyClassName="max-h-[640px] overflow-y-auto">
          <EventFeed result={result} month={month} filter={(e) => involves(e, def.id)} />
        </Panel>
      </div>
    </div>
  );
}

function ProductPanel({ result, s, month, partyId }: { result: SeasonResult; s: ProductOutlook; month: number; partyId: string }) {
  const seen = s.cost.filter((c) => c.month <= month);
  const sale = result.tenders.find((t) => t.award?.bidder === partyId && t.award.product === s.product && t.award.month <= month && statusAt(t, month) !== "PILOT");
  const priceLine = s.margin
    .filter((x) => x.month <= month && sale)
    .map((x) => {
      const c = s.cost.find((k) => k.month === x.month)!;
      return { x: x.month, y: c.p50 / (1 - x.p50) };
    });
  const fan = s.forward[month] ?? [];
  const deliveryTender = result.tenders.find((t) => t.bidders.some((b) => b.party === partyId && b.product === s.product));
  const series: Series[] = [
    { kind: "band", tone: "info", opacity: 0.14, points: fan.map((c) => ({ x: c.month, lo: c.p10, hi: c.p90 })) },
    { kind: "line", tone: "info", dashed: true, width: 1.25, points: fan.map((c) => ({ x: c.month, y: c.p50 })) },
    ...(seen.length > 1 ? [{ kind: "band" as const, tone: "violet" as const, points: seen.map((c) => ({ x: c.month, lo: c.p10, hi: c.p90 })) }] : []),
    { kind: "line", tone: "violet", points: seen.length > 1 ? seen.map((c) => ({ x: c.month, y: c.p50 })) : [], label: "delivery estimate" },
    { kind: "dots", tone: "violet", r: 3, points: seen.slice(-1).map((c) => ({ x: c.month, y: c.p50, title: `delivery-window estimate ${usd(c.p50)}` })) },
  ];
  if (priceLine.length) series.push({ kind: "line", tone: "good", width: 2.5, points: priceLine.length > 1 ? priceLine : [priceLine[0]!, { x: priceLine[0]!.x + 0.2, y: priceLine[0]!.y }], label: "contract price" });
  const now = s.margin.filter((x) => x.month <= month).at(-1);
  const H = result.world.horizon_months;
  return (
    <Panel title={`${s.title}: cost projection`}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_220px]">
        <div>
          <Chart
            series={series}
            height={240}
            xDomain={[0, H]}
            xTicks={Array.from({ length: H + 1 }, (_, k) => k)}
            xFormat={(k) => `M${k}`}
            yFormat={(c) => usd(c)}
            cursor={month}
            futureFrom={month}
            markers={deliveryTender ? [{ x: deliveryTender.delivery.start_month, label: "delivery starts", tone: "muted" }] : []}
          />
          <div className="mt-2">
            <Legend
              items={[
                { label: `forward unit cost as seen at M${month} (P10–P90)`, tone: "info", kind: "band" },
                { label: "delivery-window estimate, month by month", tone: "violet", kind: "band" },
                { label: "contract price (index-adjusted)", tone: "good" },
              ]}
            />
          </div>
        </div>
        <div className="space-y-1">
          <KV label="Cost estimate now">{seen.at(-1) ? usd(seen.at(-1)!.p50) : "—"}</KV>
          <KV label="Band now">{seen.at(-1) ? `${usd(seen.at(-1)!.p10)}–${usd(seen.at(-1)!.p90)}` : "—"}</KV>
          <KV label="Contract">{sale ? usd(sale.award!.terms.unit_price) : "—"}</KV>
          <KV label="Units">{sale ? int(sale.quantity) : "—"}</KV>
          <KV label="Projected margin">{now && sale ? pct(now.p50, 1) : "—"}</KV>
          <KV label="Realized margin">{s.realized_margin !== null && sale && statusAt(sale, month) === "DELIVERED" ? pct(s.realized_margin, 1) : "—"}</KV>
        </div>
      </div>
    </Panel>
  );
}

function Brief({ def, world }: { def: PartyDef; world: WorldDef }) {
  const b = def.buying;
  const s = def.selling;
  const idx = new Map(world.indices.map((i) => [i.id, i.name]));
  return (
    <div className="grid gap-6 md:grid-cols-2">
      {b && (
        <div>
          <p className="mb-1 text-xs font-medium text-foreground">Buying autopilot</p>
          <KV label="Books without asking">quotes inside its projected range</KV>
          <KV label="Re-tender step">+3% authority per month</KV>
          <KV label="Award month">best-and-final up to budget, then escalate</KV>
          <KV label="Payment">Net-{b.net_days}, prepays up to {pct(b.max_upfront)}</KV>
          <KV label="Index-linked prices">{b.accepts_index ? "accepted on the tender's index" : "fixed price only"}</KV>
          <KV label="Pilot gate">{b.pilot_yield_min ? `yield ≥ ${pct(b.pilot_yield_min, 1)}` : "—"}</KV>
          <KV label="Cost of money">{pct(b.money_rate, 1)} a year</KV>
          <KV label="Concession by round">{b.concession.map((c) => pct(c)).join(" → ")}</KV>
        </div>
      )}
      {s && (
        <div>
          <p className="mb-1 text-xs font-medium text-foreground">Selling mandate</p>
          <KV label="Target utility">{s.target_utility.toFixed(2)}</KV>
          <KV label="Minimum margin">{pct(s.min_margin)}</KV>
          <KV label="Floor over cost">{pct(s.floor_cushion)}</KV>
          <KV label="Tenure risk">{s.tenure_risk_z.toFixed(1)}σ on fixed prices</KV>
          <KV label="Scarcity premium">up to {pct(s.scarcity_premium_max)} past {pct(s.scarcity_threshold)} load</KV>
          <KV label="Competitive room">up to {pct(s.competitive_discount)} below list</KV>
        </div>
      )}
      {def.products.length > 0 && (
        <div className="md:col-span-2">
          <p className="mb-1 text-xs font-medium text-foreground">Lines</p>
          {def.products.map((p) => (
            <KV key={p.id} label={p.title}>
              {int(p.capacity_per_quarter)}/qtr · {pct(p.baseline_load)} booked elsewhere · list +{pct(p.list_markup)} · yield {pct(p.quality, 1)}
              {p.index_id ? ` · links to ${idx.get(p.index_id)}` : ""}
            </KV>
          ))}
        </div>
      )}
    </div>
  );
}
