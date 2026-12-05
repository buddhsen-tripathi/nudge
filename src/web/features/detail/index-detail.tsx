import type { SeasonResult, SeasonScenario } from "@shared/world-api";
import { Chart, Legend, type Series } from "@/components/charts";
import { Delta, KV, Panel } from "@/components/kit";
import { pct, usd } from "@/lib/format";
import { monthLabel, partyNames } from "@/lib/season";
import { DetailLink } from "./link";

/** One public index in the side panel: five years of history, the realized path, what the agents estimate about it. */
export function IndexDetail({ result, id, month, scenario }: { result: SeasonResult; id: string; month: number; scenario: SeasonScenario }) {
  const ix = result.indices.find((x) => x.id === id);
  if (!ix) return <p className="text-sm text-muted-foreground">Unknown index.</p>;
  const H = result.world.horizon_months;
  const back = ix.history.length - 1;
  const spot = ix.path[month]!;
  const start = ix.path[0]!;
  const proj = ix.projection_at_start;
  const series: Series[] = [
    { kind: "band", tone: "info", opacity: 0.14, points: proj.map((b, k) => ({ x: k, lo: b.p10, hi: b.p90 })) },
    { kind: "line", tone: "info", dashed: true, width: 1.25, points: proj.map((b, k) => ({ x: k, y: b.p50 })) },
    { kind: "line", tone: "muted", width: 1.5, points: ix.history.map((v, k) => ({ x: k - back, y: v })) },
    { kind: "line", tone: "primary", width: 2, points: ix.path.slice(0, month + 1).map((v, k) => ({ x: k, y: v })) },
  ];
  const shocks = scenario.shocks.filter((s) => s.index === ix.id);
  const est = result.market.by_month[Math.min(month, result.market.by_month.length - 1)];
  const names = new Map(result.indices.map((x) => [x.id, x.name]));
  const pairs = (est?.pairs ?? [])
    .filter((p) => p.a === id || p.b === id)
    .map((p) => ({ other: p.a === id ? p.b : p.a, rho: p.rho }))
    .sort((a, b) => Math.abs(b.rho) - Math.abs(a.rho));
  const leadsIn = (est?.leads ?? []).filter((l) => l.lag === id);
  const leadsOut = (est?.leads ?? []).filter((l) => l.lead === id);
  const spill = result.market.spillovers.filter((s) => s.target === id || s.source === id);
  const pn = partyNames(result);
  const exposed = result.exposures.filter((e) => e.index === id && e.share >= 0.02).sort((a, b) => b.share - a.share);
  const productTitle = (party: string, product: string) => result.parties.find((p) => p.id === party)?.products.find((p) => p.id === product)?.title ?? product;
  const ticks = [-back, -Math.round(back / 2), -12, 0, Math.round(H / 2), H].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
  return (
    <div className="space-y-4">
      <div className="flex items-baseline gap-3 font-mono text-sm">
        <span className="text-foreground">{usd(spot)}</span>
        <Delta v={spot / start - 1} invert={false} />
        <span className="text-xs text-muted-foreground">
          {ix.unit} · {monthLabel(result, month, "long")}
        </span>
      </div>
      <Legend
        items={[
          { label: `${back}-month history`, tone: "muted" },
          { label: "realized", tone: "primary" },
          { label: "projected at M0 (P10–P90)", tone: "info", kind: "band" },
        ]}
      />
      <Chart
        series={series}
        height={220}
        xDomain={[-back, H]}
        xTicks={ticks}
        xFormat={(k) => (k === 0 ? "M0" : k < 0 ? `${k}m` : `M${k}`)}
        yFormat={(c) => usd(c, { whole: c >= 1000 })}
        cursor={month}
        markers={shocks.map((s) => ({ x: s.month, label: `${s.pct > 0 ? "+" : ""}${Math.round(s.pct * 100)}%`, tone: "bad" as const }))}
      />

      <Panel title={`What the agents estimate · ${est?.window_months ?? 0} months of moves`}>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
          <KV label="Annual volatility">{pct(est?.vol[id] ?? 0)}</KV>
          <KV label="Strongest co-mover">{pairs[0] ? `${names.get(pairs[0].other)} ρ ${pairs[0].rho.toFixed(2)}` : "—"}</KV>
        </div>
        <div className="mt-3 space-y-1">
          {pairs.slice(0, 7).map((p) => (
            <div key={p.other} className="flex items-center gap-2 text-xs">
              <DetailLink to={{ kind: "index", id: p.other }} className="w-40 shrink-0 truncate text-muted-foreground hover:text-foreground">
                {names.get(p.other)}
              </DetailLink>
              <div className="relative h-2 flex-1 rounded bg-muted">
                <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
                <div
                  className={p.rho >= 0 ? "absolute inset-y-0 left-1/2 rounded-r bg-primary/70" : "absolute inset-y-0 right-1/2 rounded-l bg-red-500/60"}
                  style={{ width: `${Math.min(50, Math.abs(p.rho) * 50)}%` }}
                />
              </div>
              <span className="w-12 text-right font-mono text-muted-foreground">{p.rho.toFixed(2)}</span>
            </div>
          ))}
        </div>
        {(leadsIn.length > 0 || leadsOut.length > 0) && (
          <ul className="mt-3 space-y-0.5 text-xs text-muted-foreground">
            {leadsIn.map((l) => (
              <li key={`in-${l.lead}`}>
                Follows <span className="text-foreground">{names.get(l.lead)}</span> a month later: β {l.beta.toFixed(2)} (ρ {l.rho.toFixed(2)}). A move there is priced in here before it shows.
              </li>
            ))}
            {leadsOut.map((l) => (
              <li key={`out-${l.lag}`}>
                Leads <span className="text-foreground">{names.get(l.lag)}</span> by a month: β {l.beta.toFixed(2)} (ρ {l.rho.toFixed(2)}).
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {spill.length > 0 && (
        <Panel title="Shock spillovers">
          <ul className="space-y-1 text-xs">
            {spill.map((s, k) => (
              <li key={k} className="flex justify-between gap-3">
                <span>
                  M{s.month} {names.get(s.source)} → {names.get(s.target)}
                </span>
                <span className="font-mono text-muted-foreground">
                  {pct(s.pct_now, 1)} now · {pct(s.pct_next, 1)} next month
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="Who carries it">
        {exposed.length === 0 ? (
          <p className="text-xs text-muted-foreground">No product in this world is priced off it.</p>
        ) : (
          <ul className="space-y-1 text-xs">
            {exposed.map((e) => (
              <li key={`${e.party}-${e.product}`} className="flex items-center gap-2">
                <DetailLink to={{ kind: "party", id: e.party }} className="w-32 shrink-0 truncate">
                  {pn.get(e.party)}
                </DetailLink>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{productTitle(e.party, e.product)}</span>
                <span className="font-mono">{pct(e.share)}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
