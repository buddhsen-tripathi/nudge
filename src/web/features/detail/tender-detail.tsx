import type { SeasonResult, TenderRun } from "@shared/world-api";
import { Chart, Legend, type Series, type Tone } from "@/components/charts";
import { KV, Panel } from "@/components/kit";
import { int, usd } from "@/lib/format";
import { holderAt, monthLabel, partyNames, statusAt, termsShort } from "@/lib/season";
import { TenderNegotiations } from "@/features/sim/room";
import { EventFeed } from "@/features/season/events";
import { DetailLink } from "./link";

const BIDDER_TONES: Tone[] = ["primary", "violet", "info", "warn"];

/** A tender in the side panel: the buyer's range against every quote, terms, and every negotiation. */
export function TenderDetail({ result, t, month }: { result: SeasonResult; t: TenderRun; month: number }) {
  const names = partyNames(result);
  const status = statusAt(t, month);
  const { holder, excluded } = holderAt(result, t.id, month);
  const tone = (bidder: string) => BIDDER_TONES[t.bidders.findIndex((b) => b.party === bidder) % BIDDER_TONES.length]!;
  const ranges = t.range_history.filter((r) => r.month <= month);
  const bids = t.bids.filter((b) => b.month <= month);
  const H = result.world.horizon_months;

  const series: Series[] = [];
  if (ranges.length) {
    const ext = [...ranges, ...(ranges.at(-1)!.month < month ? [{ ...ranges.at(-1)!, month }] : [])];
    series.push({ kind: "band", tone: "primary", points: ext.map((r) => ({ x: r.month, lo: r.low, hi: r.high })) });
    series.push({ kind: "line", tone: "primary", dashed: true, width: 1.25, points: ext.map((r) => ({ x: r.month, y: r.fair })), label: "fair" });
    series.push({ kind: "line", tone: "bad", dashed: true, width: 1, step: true, points: ext.map((r) => ({ x: r.month, y: r.budget })), label: "budget" });
    series.push({ kind: "line", tone: "warn", width: 1, step: true, points: ext.map((r) => ({ x: r.month, y: r.ceiling })), label: "autopilot limit" });
  }
  for (const p of t.bidders) {
    const mine = bids.filter((b) => b.bidder === p.party);
    const agreed = mine.filter((b) => b.effective !== null).map((b) => ({ x: b.month, y: b.effective!, title: `${names.get(p.party)} agreed ${usd(b.effective)}` }));
    const asks = mine
      .filter((b) => b.effective === null)
      .map((b) => ({ x: b.month, y: Math.min(...b.rounds.map((r) => r.seller ?? Infinity)), title: `${names.get(p.party)} asked ${usd(Math.min(...b.rounds.map((r) => r.seller ?? Infinity)))}`, ring: true }))
      .filter((d) => Number.isFinite(d.y));
    if (agreed.length || asks.length) series.push({ kind: "dots", tone: excluded.includes(p.party) ? "bad" : tone(p.party), points: [...agreed, ...asks] });
  }
  if (holder?.stage === "award" && t.award) {
    const pts = Array.from({ length: Math.max(0, month - holder.month) + 1 }, (_, k) => ({ x: holder.month + k, y: t.award!.terms.unit_price }));
    series.push({ kind: "line", tone: "good", width: 2.5, points: pts.length > 1 ? pts : [pts[0]!, { x: pts[0]!.x + 0.2, y: pts[0]!.y }], label: "contract" });
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_320px]">
        <Panel title={`${names.get(t.buyer)}'s projected range vs quotes`}>
          {ranges.length ? (
            <>
              <Chart series={series} height={280} xDomain={[0, H]} xTicks={Array.from({ length: H + 1 }, (_, k) => k)} xFormat={(k) => `M${k}`} yFormat={(c) => usd(c, { whole: c >= 10_000 })} cursor={month} futureFrom={month} />
              <div className="mt-2">
                <Legend
                  items={[
                    { label: "projected fair range (P10–P90 + fair margin)", tone: "primary", kind: "band" },
                    { label: "autopilot limit", tone: "warn" },
                    { label: "hard budget", tone: "bad", kind: "dash" },
                    ...t.bidders.map((b) => ({ label: names.get(b.party), tone: excluded.includes(b.party) ? ("bad" as Tone) : tone(b.party), kind: "dot" as const })),
                    { label: "contract", tone: "good" },
                  ]}
                />
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Not issued yet{t.depends_on.length ? `: waits on ${t.depends_on.map((d) => result.tenders.find((x) => x.id === d)?.title).join(" and ")}` : ""}.</p>
          )}
        </Panel>
        <Panel title="Tender">
          <KV label="Buyer">
            <DetailLink to={{ kind: "party", id: t.buyer }}>{names.get(t.buyer)}</DetailLink>
          </KV>
          <KV label="Invited">{t.bidders.map((b) => names.get(b.party)).join(", ")}</KV>
          <KV label="Quantity">{t.quantity ? int(t.quantity) : "sized on award"}</KV>
          <KV label="Delivery">
            M{t.delivery.start_month}–M{t.delivery.start_month + t.delivery.months - 1} · {monthLabel(result, t.delivery.start_month)}
          </KV>
          <KV label="Pilot">{t.pilot ? `${int(t.pilot.qty)} units, ${t.pilot.months} mo, yield gate` : "none"}</KV>
          <KV label="Depends on">{t.depends_on.length ? t.depends_on.map((d) => result.tenders.find((x) => x.id === d)?.title).join(", ") : "—"}</KV>
          <KV label="Issued">{t.issued_month !== null && t.issued_month <= month ? `M${t.issued_month}` : "—"}</KV>
          {holder && (
            <KV label={holder.stage === "pilot" ? "Piloting" : "Awarded"}>
              {names.get(holder.party)} · {usd(holder.price)}
            </KV>
          )}
          {holder?.stage === "award" && t.award && (
            <>
              <KV label="Terms">{termsShort(t.award)}</KV>
              <KV label="Decided by">{t.award.by === "operator" ? "you (above range)" : "autopilot"}</KV>
            </>
          )}
          {t.settlement && status === "DELIVERED" && (
            <KV label="Settled">
              {usd(t.settlement.unit_price)} · {usd(t.settlement.gross, { compact: true })}
              {t.settlement.index_adjustment_pct !== 0 && ` (${t.settlement.index_adjustment_pct > 0 ? "+" : ""}${(t.settlement.index_adjustment_pct * 100).toFixed(1)}%)`}
            </KV>
          )}
        </Panel>
      </div>

      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <TenderNegotiations result={result} tender={t.id} month={month} />
        </div>
        <Panel title="Activity" bodyClassName="max-h-[520px] overflow-y-auto">
          <EventFeed result={result} month={month} filter={(e) => e.tender === t.id} />
        </Panel>
      </div>
    </div>
  );
}
