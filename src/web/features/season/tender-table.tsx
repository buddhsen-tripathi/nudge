import { DetailLink } from "@/features/detail/link";
import type { SeasonResult, TenderRun } from "@shared/world-api";
import { RangeStrip, type Tone } from "@/components/charts";
import { StatusPill } from "@/components/ui/status-pill";
import { int, usd } from "@/lib/format";
import { holderAt, partyNames, rangeAt, STATUS_BUCKET, STATUS_LABEL, statusAt } from "@/lib/season";

/** Every tender as of the viewed month: status, the buyer's projected range vs the quotes, who holds it. */
export function TenderTable({ result, month, tenders }: { result: SeasonResult; month: number; tenders?: TenderRun[] }) {
  const names = partyNames(result);
  const rows = tenders ?? result.tenders;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[860px] text-sm">
        <thead>
          <tr className="border-b border-border text-left text-[11px] tracking-wider text-muted-foreground uppercase">
            <th className="py-2 pr-3 font-medium">Tender</th>
            <th className="py-2 pr-3 font-medium">Status</th>
            <th className="py-2 pr-3 font-medium">Projected range · quotes</th>
            <th className="py-2 pr-3 font-medium">Holder</th>
            <th className="py-2 font-medium">Delivery</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/70">
          {rows.map((t) => {
            const status = statusAt(t, month);
            const range = rangeAt(t, month);
            const { holder, excluded } = holderAt(result, t.id, month);
            const quotes = t.bids
              .filter((b) => b.month <= month && b.month === (t.bids.filter((x) => x.month <= month).at(-1)?.month ?? -1))
              .map((b) => {
                const v = b.effective ?? Math.min(...b.rounds.map((r) => r.seller ?? Infinity));
                const tone: Tone = excluded.includes(b.bidder) ? "bad" : b.outcome === "AGREED" ? "primary" : "warn";
                return { value: v, tone, title: `${names.get(b.bidder)}: ${b.outcome === "AGREED" ? "agreed" : "asked"} ${usd(v)}` };
              })
              .filter((q) => Number.isFinite(q.value));
            return (
              <tr key={t.id} className="align-middle">
                <td className="py-2.5 pr-3">
                  <DetailLink to={{ kind: "tender", id: t.id }} className="font-medium text-foreground">
                    {t.title}
                  </DetailLink>
                  <p className="text-xs text-muted-foreground">
                    {names.get(t.buyer)} · {t.quantity ? `${int(t.quantity)} units` : "sized on award"} · {t.bidders.map((b) => names.get(b.party)).join(" / ")}
                  </p>
                </td>
                <td className="py-2.5 pr-3">
                  <StatusPill status={status} bucket={STATUS_BUCKET[status]} label={STATUS_LABEL[status]} />
                </td>
                <td className="py-2.5 pr-3">
                  {range ? (
                    <RangeStrip low={range.low} fair={range.fair} high={range.high} budget={range.budget} quotes={quotes} award={holder?.stage === "award" ? holder.price : null} fmt={(c) => usd(c)} />
                  ) : (
                    <span className="text-xs text-muted-foreground">{t.depends_on.length ? `after ${t.depends_on.map((d) => result.tenders.find((x) => x.id === d)?.title).join(" + ")}` : "not issued"}</span>
                  )}
                </td>
                <td className="py-2.5 pr-3">
                  {holder ? (
                    <div>
                      <p className="text-foreground">{names.get(holder.party)}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {usd(holder.price)} {holder.stage === "pilot" ? "· pilot" : t.award?.by === "operator" ? "· you approved" : "· autopilot"}
                      </p>
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </td>
                <td className="py-2.5 font-mono text-xs text-muted-foreground">
                  M{t.delivery.start_month}–M{t.delivery.start_month + t.delivery.months - 1}
                  {t.settlement && status === "DELIVERED" && <p className="text-emerald-600 dark:text-emerald-400">settled {usd(t.settlement.unit_price)}</p>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
