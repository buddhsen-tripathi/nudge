/**
 * The market every agent estimates, as a character-grid network: indices around a ring, same-month correlation as
 * line density (green moves together, red opposite), lead–lag as dashed amber arrows, shocks pulsing and spilling
 * along the links. Hover an index for its card; click to pin it.
 */
import { useMemo, useState } from "react";
import type { SeasonResult } from "@shared/world-api";
import { asciiBar, AsciiGraph, type AsciiEdge, type AsciiNode } from "@/components/ascii-graph";
import { pct } from "@/lib/format";
import { openDetail } from "@/lib/detail";
import { partyNames } from "@/lib/season";
import { ticker } from "./short";

const MIN_RHO = 0.15;

export function CorrelationNetwork({ result, month }: { result: SeasonResult; month: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const est = result.market.by_month[Math.min(month, result.market.by_month.length - 1)];
  const focus = hover ?? pinned;

  const { nodes, edges } = useMemo(() => {
    if (!est) return { nodes: [], edges: [] };
    const ids = result.indices.map((i) => i.id);
    const shocked = new Set(result.scenario.shocks.filter((s) => s.month === month).map((s) => s.index));
    const nodes: AsciiNode[] = result.indices.map((ix, k) => {
      const a = -Math.PI / 2 + (k / ids.length) * Math.PI * 2;
      const move = ix.path[month]! / ix.path[0]! - 1;
      return {
        id: ix.id,
        x: 0.5 + Math.cos(a) * 0.4,
        y: 0.5 + Math.sin(a) * 0.4,
        label: `${ticker(ix.id, ix.name)} ${move >= 0 ? "+" : ""}${(move * 100).toFixed(1)}%`,
        sub: `σ ${pct(est.vol[ix.id] ?? 0)}`,
        tone: move > 0.03 ? "bad" : move < -0.03 ? "good" : "fg",
        frame: "box",
        ring: shocked.has(ix.id),
      };
    });
    const edges: AsciiEdge[] = [];
    for (const p of est.pairs)
      if (Math.abs(p.rho) >= MIN_RHO) edges.push({ a: p.a, b: p.b, strength: Math.min(1, Math.abs(p.rho)), tone: p.rho >= 0 ? "primary" : "bad", label: Math.abs(p.rho) >= 0.45 ? `ρ${p.rho.toFixed(2)}` : undefined });
    for (const l of est.leads) edges.push({ a: l.lead, b: l.lag, strength: Math.min(1, 0.4 + Math.abs(l.beta)), tone: "warn", dashed: true, arrow: true, label: `+1m β${l.beta.toFixed(2)}` });
    for (const s of result.market.spillovers.filter((x) => x.month === month || x.month + 1 === month)) if (s.source !== s.target) edges.push({ a: s.source, b: s.target, strength: 0, tone: "bad", flow: true });
    return { nodes, edges };
  }, [est, result, month]);

  if (!est) return null;
  const card = focus ? result.indices.find((i) => i.id === focus) : null;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div>
        <AsciiGraph
          nodes={nodes}
          edges={edges}
          height={430}
          focus={focus}
          selected={pinned}
          onHover={setHover}
          onSelect={(id) => setPinned(id === pinned ? null : id)}
          ariaLabel="Index correlation network"
        />
        <pre className="mt-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
          <span className="text-emerald-600 dark:text-emerald-400">-/|\\ =</span> move together (ρ, {est.window_months}m window, thicker = stronger) {"  "}
          <span className="text-red-600 dark:text-red-400">-/|\\</span> move opposite {"  "}
          <span className="text-amber-600 dark:text-amber-400">- - &gt;</span> follows a month later (β) {"  "}
          <span className="text-red-600 dark:text-red-400">●</span> shock spilling over
        </pre>
      </div>
      <IndexCard result={result} month={month} id={card?.id ?? null} />
    </div>
  );
}

function IndexCard({ result, month, id }: { result: SeasonResult; month: number; id: string | null }) {
  const est = result.market.by_month[Math.min(month, result.market.by_month.length - 1)]!;
  const names = partyNames(result);
  if (!id)
    return (
      <pre className="rounded-md border border-dashed border-border p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
        {`> hover an index for its card
> click to pin it

Strongest links at M${month}:
${est.pairs
  .slice()
  .sort((a, b) => Math.abs(b.rho) - Math.abs(a.rho))
  .slice(0, 6)
  .map((p) => `  ${ticker(p.a).padEnd(4)} ~ ${ticker(p.b).padEnd(4)} ρ ${p.rho >= 0 ? " " : ""}${p.rho.toFixed(2)}`)
  .join("\n")}

Lead–lag:
${est.leads.map((l) => `  ${ticker(l.lead).padEnd(4)} --> ${ticker(l.lag).padEnd(4)} β ${l.beta.toFixed(2)}`).join("\n") || "  none above ρ 0.35"}`}
      </pre>
    );
  const ix = result.indices.find((i) => i.id === id)!;
  const move = ix.path[month]! / ix.path[0]! - 1;
  const pairs = est.pairs
    .filter((p) => p.a === id || p.b === id)
    .map((p) => ({ other: p.a === id ? p.b : p.a, rho: p.rho }))
    .sort((a, b) => Math.abs(b.rho) - Math.abs(a.rho));
  const exposed = result.exposures.filter((e) => e.index === id && e.share >= 0.03).sort((a, b) => b.share - a.share);
  return (
    <div className="rounded-md border border-border p-3 font-mono text-[11px] leading-relaxed">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-semibold text-foreground">{ticker(ix.id, ix.name)}</span>
        <button type="button" onClick={() => openDetail({ kind: "index", id })} className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
          open ↗
        </button>
      </div>
      <p className="truncate text-muted-foreground">{ix.name}</p>
      <pre className="mt-2 whitespace-pre-wrap text-foreground/90">
        {`move since M0  ${move >= 0 ? "+" : ""}${(move * 100).toFixed(1)}%
volatility     ${pct(est.vol[id] ?? 0)} / yr

co-moves
${pairs
  .slice(0, 6)
  .map((p) => `  ${ticker(p.other).padEnd(4)} ${p.rho >= 0 ? "+" : "-"}${asciiBar(Math.abs(p.rho), 10)} ${p.rho.toFixed(2)}`)
  .join("\n")}
${est.leads
  .filter((l) => l.lead === id || l.lag === id)
  .map((l) => (l.lead === id ? `leads   ${ticker(l.lag)} by 1m  β ${l.beta.toFixed(2)}` : `follows ${ticker(l.lead)} by 1m  β ${l.beta.toFixed(2)}`))
  .join("\n")}

carried by
${exposed.length ? exposed.map((e) => `  ${(names.get(e.party) ?? e.party).slice(0, 12).padEnd(12)} ${asciiBar(e.share, 8)} ${pct(e.share)}`).join("\n") : "  nobody in this world"}`}
      </pre>
    </div>
  );
}
