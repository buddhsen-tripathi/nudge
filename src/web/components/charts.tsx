/** Small SVG charts for projections: fan bands, lines, dots, event markers and a month cursor. */
import { scaleLinear } from "d3-scale";
import { area, curveLinear, curveMonotoneX, line } from "d3-shape";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type Tone = "primary" | "good" | "warn" | "bad" | "info" | "muted" | "violet";

export const TONE_CLASS: Record<Tone, string> = {
  primary: "text-primary",
  good: "text-emerald-500",
  warn: "text-amber-500",
  bad: "text-red-500",
  info: "text-sky-500",
  muted: "text-muted-foreground",
  violet: "text-violet-500",
};

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

export type Series =
  | { kind: "band"; points: Array<{ x: number; lo: number; hi: number }>; tone: Tone; opacity?: number }
  | { kind: "line"; points: Array<{ x: number; y: number }>; tone: Tone; dashed?: boolean; width?: number; step?: boolean; label?: string }
  | { kind: "dots"; points: Array<{ x: number; y: number; title?: string; ring?: boolean }>; tone: Tone; r?: number };

export interface ChartProps {
  series: Series[];
  height?: number;
  xDomain: [number, number];
  xTicks?: number[];
  xFormat?: (x: number) => string;
  yFormat?: (y: number) => string;
  yDomain?: [number, number];
  /** Horizontal reference lines (budget, contracted price). */
  rules?: Array<{ y: number; label: string; tone: Tone }>;
  /** Vertical event markers (shocks). */
  markers?: Array<{ x: number; label: string; tone: Tone }>;
  cursor?: number;
  className?: string;
  /** Shade everything after this x (the future as seen at the cursor). */
  futureFrom?: number;
}

export function Chart({ series, height = 200, xDomain, xTicks, xFormat = String, yFormat = String, yDomain, rules = [], markers = [], cursor, futureFrom, className }: ChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const labelled = rules.length > 0 || series.some((s) => s.kind === "line" && s.label);
  const pad = { l: 52, r: labelled ? 92 : 12, t: 12, b: 22 };
  const ys: number[] = [];
  for (const s of series) {
    if (s.kind === "band") s.points.forEach((p) => ys.push(p.lo, p.hi));
    else s.points.forEach((p) => ys.push(p.y));
  }
  rules.forEach((r) => ys.push(r.y));
  const lo = ys.length ? Math.min(...ys) : 0;
  const hi = ys.length ? Math.max(...ys) : 1;
  const span = hi - lo || Math.abs(hi) || 1;
  const x = scaleLinear().domain(xDomain).range([pad.l, Math.max(pad.l + 10, width - pad.r)]);
  const y = scaleLinear()
    .domain(yDomain ?? [lo - span * 0.08, hi + span * 0.08])
    .range([height - pad.b, pad.t])
    .nice(4);
  const ticks = xTicks ?? x.ticks(6);

  return (
    <div ref={ref} className={cn("w-full", className)}>
      {width > 0 && (
        <svg width={width} height={height} className="block overflow-visible">
          {y.ticks(4).map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="stroke-border" strokeDasharray="2 4" />
              <text x={pad.l - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground font-mono text-[10px]">
                {yFormat(t)}
              </text>
            </g>
          ))}
          {ticks.map((t) => (
            <text key={t} x={x(t)} y={height - 6} textAnchor="middle" className="fill-muted-foreground font-mono text-[10px]">
              {xFormat(t)}
            </text>
          ))}
          {futureFrom !== undefined && futureFrom < xDomain[1] && (
            <rect x={x(futureFrom)} y={pad.t} width={Math.max(0, x(xDomain[1]) - x(futureFrom))} height={height - pad.t - pad.b} className="fill-muted/40" />
          )}
          {markers.map((mk, i) => (
            <g key={i} className={TONE_CLASS[mk.tone]}>
              <line x1={x(mk.x)} x2={x(mk.x)} y1={pad.t} y2={height - pad.b} stroke="currentColor" strokeDasharray="3 3" opacity={0.7} />
              <text x={x(mk.x) + 4} y={pad.t + 9} fill="currentColor" className="text-[10px] font-medium">
                {mk.label}
              </text>
            </g>
          ))}
          {series.map((s, i) => {
            const cls = TONE_CLASS[s.tone];
            if (s.kind === "band") {
              const d = area<{ x: number; lo: number; hi: number }>()
                .x((p) => x(p.x))
                .y0((p) => y(p.lo))
                .y1((p) => y(p.hi))
                .curve(curveMonotoneX)(s.points);
              return <path key={i} d={d ?? ""} className={cls} fill="currentColor" opacity={s.opacity ?? 0.16} />;
            }
            if (s.kind === "line") {
              const pts = s.step ? s.points.flatMap((p, j) => (j === 0 ? [p] : [{ x: p.x, y: s.points[j - 1]!.y }, p])) : s.points;
              const d = line<{ x: number; y: number }>()
                .x((p) => x(p.x))
                .y((p) => y(p.y))
                .curve(s.step ? curveLinear : curveMonotoneX)(pts);
              const last = s.points.at(-1);
              return (
                <g key={i} className={cls}>
                  <path d={d ?? ""} fill="none" stroke="currentColor" strokeWidth={s.width ?? 1.75} strokeDasharray={s.dashed ? "5 4" : undefined} />
                  {s.label && last && (
                    <text x={x(last.x) + 4} y={y(last.y)} dy="0.32em" fill="currentColor" className="text-[10px] font-medium">
                      {s.label}
                    </text>
                  )}
                </g>
              );
            }
            return (
              <g key={i} className={cls}>
                {s.points.map((p, j) => (
                  <circle key={j} cx={x(p.x)} cy={y(p.y)} r={s.r ?? 3.5} fill={p.ring ? "var(--card)" : "currentColor"} stroke="currentColor" strokeWidth={p.ring ? 1.75 : 0}>
                    {p.title && <title>{p.title}</title>}
                  </circle>
                ))}
              </g>
            );
          })}
          {rules.map((r, i) => (
            <g key={i} className={TONE_CLASS[r.tone]}>
              <line x1={pad.l} x2={width - pad.r} y1={y(r.y)} y2={y(r.y)} stroke="currentColor" strokeDasharray="6 3" opacity={0.8} />
              <text x={width - pad.r - 2} y={y(r.y) - 4} textAnchor="end" fill="currentColor" className="text-[10px] font-medium">
                {r.label}
              </text>
            </g>
          ))}
          {cursor !== undefined && (
            <line x1={x(cursor)} x2={x(cursor)} y1={pad.t - 4} y2={height - pad.b} className="stroke-foreground" strokeWidth={1} opacity={0.5} />
          )}
        </svg>
      )}
    </div>
  );
}

export function Legend({ items }: { items: Array<{ label: ReactNode; tone: Tone; kind?: "line" | "band" | "dot" | "dash" }> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
      {items.map((it, i) => (
        <span key={i} className="inline-flex items-center gap-1.5">
          <span className={cn("inline-block", TONE_CLASS[it.tone])}>
            {it.kind === "band" ? (
              <span className="block h-2.5 w-4 rounded-sm bg-current opacity-25" />
            ) : it.kind === "dot" ? (
              <span className="block size-2 rounded-full bg-current" />
            ) : (
              <span className={cn("block h-0 w-4 border-t-2 border-current", it.kind === "dash" && "border-dashed")} />
            )}
          </span>
          {it.label}
        </span>
      ))}
    </div>
  );
}

/** One-line range strip: the buyer's projected band, its budget, quotes and the award. */
export function RangeStrip({
  low,
  fair,
  high,
  budget,
  quotes,
  award,
  width = 220,
  fmt,
}: {
  low: number;
  fair: number;
  high: number;
  budget: number;
  quotes: Array<{ value: number; tone: Tone; title: string }>;
  award?: number | null;
  width?: number;
  fmt: (c: number) => string;
}) {
  const vals = [low, high, budget, ...quotes.map((q) => q.value), ...(award ? [award] : [])];
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const x = scaleLinear()
    .domain([min - span * 0.08, max + span * 0.08])
    .range([4, width - 4]);
  const h = 30;
  return (
    <svg width={width} height={h} className="block overflow-visible">
      <line x1={4} x2={width - 4} y1={12} y2={12} className="stroke-border" />
      <rect x={x(low)} y={7} width={Math.max(2, x(high) - x(low))} height={10} rx={2} className="fill-primary/20 stroke-primary/50" />
      <line x1={x(fair)} x2={x(fair)} y1={5} y2={19} className="stroke-primary" strokeWidth={1.5} />
      <g className="text-red-500">
        <line x1={x(budget)} x2={x(budget)} y1={4} y2={20} stroke="currentColor" strokeDasharray="2 2" />
      </g>
      {quotes.map((q, i) => (
        <circle key={i} cx={x(q.value)} cy={12} r={3.5} className={TONE_CLASS[q.tone]} fill="currentColor" opacity={0.85}>
          <title>{q.title}</title>
        </circle>
      ))}
      {award && <path d={`M ${x(award)} 2 l 4 6 l -8 0 z`} className="fill-emerald-500" />}
      <text x={x(low)} y={h - 1} textAnchor="middle" className="fill-muted-foreground font-mono text-[9px]">
        {fmt(low)}
      </text>
      <text x={x(high)} y={h - 1} textAnchor="middle" className="fill-muted-foreground font-mono text-[9px]">
        {fmt(high)}
      </text>
    </svg>
  );
}
