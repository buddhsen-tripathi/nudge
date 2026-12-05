/**
 * Correlation matrix as a character heat map (" ·:-=+*#%@" by |ρ|, green same way, red opposite), with the
 * selected pair's paths and its correlation over the season below.
 */
import type { SeasonResult } from "@shared/world-api";
import { asciiSpark } from "@/components/ascii-graph";
import { cn } from "@/lib/utils";
import { AsciiPlot } from "./ascii-plot";
import { ticker } from "./short";

const RAMP = " ·:-=+*#%@";
const glyph = (rho: number) => RAMP[Math.min(RAMP.length - 1, Math.round(Math.abs(rho) * (RAMP.length - 1)))]!;

export function CorrelationMatrix({ result, month, pair, onPair }: { result: SeasonResult; month: number; pair: [string, string]; onPair: (p: [string, string]) => void }) {
  const est = result.market.by_month[Math.min(month, result.market.by_month.length - 1)];
  if (!est) return null;
  const ids = result.indices.map((i) => i.id);
  const rho = (a: string, b: string) => (a === b ? 1 : (est.pairs.find((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a))?.rho ?? 0));
  const lead = (a: string, b: string) => est.leads.find((l) => l.lead === a && l.lag === b);
  return (
    <div className="overflow-x-auto font-mono text-[12px] leading-tight">
      <table className="border-separate border-spacing-0">
        <thead>
          <tr>
            <th />
            {ids.map((b) => (
              <th key={b} className="px-1 pb-1 text-center font-normal text-muted-foreground">
                {ticker(b)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ids.map((a) => (
            <tr key={a}>
              <th className="pr-2 text-right font-normal text-muted-foreground">{ticker(a)}</th>
              {ids.map((b) => {
                const r = rho(a, b);
                const on = (pair[0] === a && pair[1] === b) || (pair[0] === b && pair[1] === a);
                const ll = lead(a, b);
                return (
                  <td key={b} className="p-0">
                    <button
                      type="button"
                      disabled={a === b}
                      onClick={() => onPair([a, b])}
                      title={a === b ? undefined : `${ticker(a)} ~ ${ticker(b)}: ρ ${r.toFixed(2)}${ll ? ` · ${ticker(a)} leads by 1m, β ${ll.beta.toFixed(2)}` : ""}`}
                      className={cn(
                        "w-12 px-1 py-0.5 text-center tracking-[0.2em]",
                        a === b ? "text-muted-foreground/40" : r >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400",
                        on && "bg-foreground/10 outline outline-1 outline-foreground/40",
                        a !== b && "hover:bg-muted",
                      )}
                    >
                      {a === b ? "\\\\\\" : `${glyph(r).repeat(3)}`}
                      {ll ? <span className="text-amber-500">›</span> : null}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-muted-foreground">
        |ρ| <span className="tracking-[0.15em] text-foreground">{RAMP.replace(" ", "␣")}</span> 0→1 · <span className="text-amber-500">›</span> row leads column by a month · click a
        cell for the pair
      </p>
    </div>
  );
}

const GREEN: [string, string] = ["#059669", "#34d399"];
const AMBER: [string, string] = ["#d97706", "#fbbf24"];
const RED: [string, string] = ["#dc2626", "#f87171"];

export function PairView({ result, month, pair }: { result: SeasonResult; month: number; pair: [string, string] }) {
  const [a, b] = pair;
  const ia = result.indices.find((i) => i.id === a);
  const ib = result.indices.find((i) => i.id === b);
  if (!ia || !ib) return null;
  const back = 24;
  // Both rebased to 100 at M0: the last two years of history, then the season up to the viewed month.
  const series = (ix: typeof ia) => {
    const hist = ix.history.slice(-back - 1, -1);
    const base = ix.path[0]!;
    return [...hist, ...ix.path.slice(0, month + 1)].map((v) => (v / base) * 100);
  };
  const H = result.world.horizon_months;
  const len = back + H + 1;
  const pad = (xs: number[]) => [...xs, ...Array<null>(Math.max(0, len - xs.length)).fill(null)];
  const rhos = result.market.by_month.slice(0, month + 1).map((e) => e.pairs.find((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a))?.rho ?? 0);
  const lead = result.market.by_month[month]?.leads.find((l) => (l.lead === a && l.lag === b) || (l.lead === b && l.lag === a));
  const shocks = result.scenario.shocks.filter((s) => s.index === a || s.index === b);
  return (
    <div className="space-y-2 font-mono text-[11px]">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span className="text-emerald-600 dark:text-emerald-400">* {ia.name}</span>
        <span className="text-amber-600 dark:text-amber-400">o {ib.name}</span>
        <span className="text-muted-foreground">rebased to 100 at M0</span>
      </div>
      <AsciiPlot
        height={200}
        series={[
          { values: pad(series(ia)), glyph: "*", color: GREEN, label: ia.name },
          { values: pad(series(ib)), glyph: "o", color: AMBER, label: ib.name },
        ]}
        marks={[{ x: back, glyph: "┆", color: ["#71717a", "#a1a1aa"] }, ...shocks.map((s) => ({ x: back + s.month, glyph: "!", color: RED }))]}
        xLabels={[
          { x: 0, text: `-${back}m` },
          { x: back, text: "M0" },
          { x: back + H, text: `M${H}` },
        ]}
      />
      <pre className="whitespace-pre-wrap text-muted-foreground">
        {`ρ by month  M0 ${asciiSpark(rhos, [-1, 1])} M${month}   now ${rhos.at(-1)!.toFixed(2)}  (range ${Math.min(...rhos).toFixed(2)} … ${Math.max(...rhos).toFixed(2)})
${lead ? `lead–lag    ${ticker(lead.lead)} moves first; ${ticker(lead.lag)} follows a month later with β ${lead.beta.toFixed(2)} (ρ ${lead.rho.toFixed(2)})` : "lead–lag    none detected between these two"}`}
      </pre>
    </div>
  );
}
