import type { RoundRow } from "@shared/desk-api";
import { motion } from "motion/react";
import { utility } from "@/lib/format";

/**
 * Per-round seller utility: the round target stepping down toward the base target, the seller's counter clearing
 * it, and the buyer's asks climbing toward it.
 */
export function ConvergenceChart({ rounds }: { rounds: RoundRow[] }) {
  const pts = rounds
    .filter((r) => r.decision)
    .map((r) => ({
      n: r.round_number,
      target: r.decision!.round_target,
      base: r.decision!.base_target,
      seller: r.decision!.outbound_utility?.total ?? null,
      buyer: r.decision!.inbound_utility,
    }));
  if (pts.length === 0) return null;

  const W = 560;
  const H = 150;
  const P = { l: 34, r: 14, t: 14, b: 24 };
  const vals = pts.flatMap((p) => [p.target, p.base, p.seller, p.buyer]).filter((v): v is number => v !== null);
  const lo = Math.max(0, Math.floor((Math.min(...vals) - 0.05) * 20) / 20);
  const hi = Math.min(1, Math.ceil((Math.max(...vals) + 0.03) * 20) / 20);
  const x = (i: number) => (pts.length === 1 ? (P.l + W - P.r) / 2 : P.l + (i / (pts.length - 1)) * (W - P.l - P.r));
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo || 1)) * (H - P.t - P.b);
  const line = (key: "target" | "seller" | "buyer") =>
    pts
      .map((p, i) => (p[key] === null ? null : `${x(i)},${y(p[key] as number)}`))
      .filter(Boolean)
      .map((s, i) => `${i === 0 ? "M" : "L"}${s}`)
      .join(" ");
  const stepTarget = pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(p.target)}${i < pts.length - 1 ? ` L${x(i + 1)},${y(p.target)}` : ""}`).join(" ");
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const base = pts.at(-1)!.base;

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="stroke-border" />
            <text x={P.l - 6} y={y(t) + 3} textAnchor="end" className="fill-muted-foreground font-mono text-[9px]">
              {t.toFixed(2)}
            </text>
          </g>
        ))}
        {pts.map((p, i) => (
          <text key={p.n} x={x(i)} y={H - 6} textAnchor="middle" className="fill-muted-foreground font-mono text-[9px]">
            R{p.n}
          </text>
        ))}
        <line x1={P.l} x2={W - P.r} y1={y(base)} y2={y(base)} className="stroke-muted-foreground/50" strokeDasharray="2 4" />
        <text x={P.l + 6} y={y(base) + 11} textAnchor="start" className="fill-muted-foreground font-mono text-[9px]">
          base {utility(base)}
        </text>
        <motion.path d={stepTarget} fill="none" className="stroke-red-500/70" strokeWidth={1.2} strokeDasharray="4 3" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8 }} />
        <motion.path d={line("buyer")} fill="none" className="stroke-muted-foreground" strokeWidth={1.5} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.6, delay: 0.1 }} />
        <motion.path d={line("seller")} fill="none" className="stroke-foreground" strokeWidth={2} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.6, delay: 0.2 }} />
        {pts.map((p, i) => (
          <g key={p.n}>
            {p.buyer !== null && <circle cx={x(i)} cy={y(p.buyer)} r={3} className="fill-card stroke-muted-foreground" strokeWidth={1.5} />}
            {p.seller !== null && <rect x={x(i) - 3} y={y(p.seller) - 3} width={6} height={6} transform={`rotate(45 ${x(i)} ${y(p.seller)})`} className="fill-foreground" />}
          </g>
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="size-1.5 rotate-45 bg-foreground" />seller counter U</span>
        <span className="flex items-center gap-1.5"><span className="size-1.5 rounded-full border border-muted-foreground" />buyer ask U</span>
        <span className="flex items-center gap-1.5"><span className="w-3 border-t border-dashed border-red-500/70" />round target</span>
      </div>
    </div>
  );
}
