/**
 * A party's long-term memory as a character-grid graph: the knowledge graph Cognee built from the facts that party saw
 * in prior seasons and live runs. Companies are boxed, deals/products/programs in parentheses, dates and conflicting
 * records as bare marks. Click a node for its relations; below, what the party's agent recalled from it.
 */
import { Brain, CircleNotch } from "@phosphor-icons/react";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { useMemo, useState } from "react";
import type { SeasonResult } from "@shared/world-api";
import { AsciiGraph, type AsciiEdge, type AsciiNode } from "@/components/ascii-graph";
import { RichText } from "@/features/agent/rich-text";
import { errorMessage, type MemoryGraph as Graph } from "@/lib/api";
import { useMemoryGraph, useWorldMemory } from "@/lib/queries";
import { cn } from "@/lib/utils";

interface N extends SimulationNodeDatum {
  id: string;
  label: string;
  type: string;
  description: string | null;
  degree: number;
  party: boolean;
}

function layout(g: Graph, partyLabels: Set<string>, showTypes: boolean) {
  const keep = new Set(g.nodes.filter((n) => showTypes || n.type !== "EntityType").map((n) => n.id));
  const edges = g.edges.filter((e) => keep.has(e.source) && keep.has(e.target) && e.source !== e.target && (showTypes || e.label !== "is_a"));
  const deg = new Map<string, number>();
  for (const e of edges) {
    deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
    deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
  }
  const nodes: N[] = g.nodes
    .filter((n) => keep.has(n.id) && (deg.get(n.id) ?? 0) > 0)
    .map((n) => ({ ...n, label: n.type === "FactConflict" ? "conflict" : n.label, degree: deg.get(n.id) ?? 0, party: partyLabels.has(n.label.toLowerCase()) }));
  const ids = new Set(nodes.map((n) => n.id));
  const links = edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => ({ source: e.source, target: e.target, label: e.label }));
  const sim = forceSimulation(nodes)
    .force("link", forceLink<N, SimulationLinkDatum<N>>(links.map((l) => ({ ...l }))).id((d) => d.id).distance(70).strength(0.35))
    .force("charge", forceManyBody().strength(-260).distanceMax(400))
    .force("x", forceX(0).strength(0.05))
    .force("y", forceY(0).strength(0.09))
    .force("collide", forceCollide<N>().radius((d) => (d.party ? 40 : 14)))
    .stop();
  for (let i = 0; i < 350; i++) sim.tick();
  const xs = nodes.map((n) => n.x!);
  const ys = nodes.map((n) => n.y!);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const nx = (v: number) => 0.06 + ((v - x0) / (x1 - x0 || 1)) * 0.88;
  const ny = (v: number) => 0.05 + ((v - y0) / (y1 - y0 || 1)) * 0.9;
  return { nodes: nodes.map((n) => ({ ...n, nx: nx(n.x!), ny: ny(n.y!) })), links };
}

export function MemoryGraphView({ result, month, party, onParty }: { result: SeasonResult; month: number; party: string; onParty: (p: string) => void }) {
  const status = useWorldMemory();
  const graph = useMemoryGraph(status.data?.enabled ? party : null);
  const [showTypes, setShowTypes] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const partyLabels = useMemo(() => new Set(result.parties.flatMap((p) => [p.name.toLowerCase(), p.id.replaceAll("_", " ")])), [result]);
  const lay = useMemo(() => (graph.data ? layout(graph.data, partyLabels, showTypes) : null), [graph.data, partyLabels, showTypes]);

  const { nodes, edges } = useMemo(() => {
    if (!lay) return { nodes: [] as AsciiNode[], edges: [] as AsciiEdge[] };
    const nodes: AsciiNode[] = lay.nodes.map((n) => ({
      id: n.id,
      x: n.nx,
      y: n.ny,
      label: n.label.length > 26 ? `${n.label.slice(0, 25)}…` : n.label,
      tone: n.party ? "primary" : n.type === "FactConflict" ? "bad" : n.type === "Timestamp" ? "muted" : n.type === "EntityType" ? "warn" : "violet",
      frame: n.party ? "box" : n.type === "Entity" ? "round" : "bare",
      quiet: !n.party && n.degree < 7,
    }));
    const edges: AsciiEdge[] = lay.links.map((l) => ({ a: l.source, b: l.target, strength: 0.22, tone: "muted" }));
    return { nodes, edges };
  }, [lay]);

  const selNode = lay?.nodes.find((n) => n.id === sel) ?? null;
  const rel = selNode && lay ? lay.links.filter((l) => l.source === sel || l.target === sel) : [];
  const byId = new Map(lay?.nodes.map((n) => [n.id, n]) ?? []);
  const recall = result.tenders
    .flatMap((t) => t.plans.filter((p) => p.party === party && p.month <= month && p.recall).map((p) => ({ ...p, title: t.title })))
    .sort((a, b) => b.month - a.month)[0];
  const ds = status.data?.parties.find((p) => p.party === party);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 font-mono text-[11px]">
        {result.parties.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => {
              onParty(p.id);
              setSel(null);
            }}
            className={cn("px-1.5 py-0.5", p.id === party ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
          >
            {p.id === party ? `[ ${p.name} ]` : p.name}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted-foreground">
        <span>
          dataset {ds?.dataset ?? "—"}
          {ds && !ds.exists && <span className="text-red-600 dark:text-red-400"> (missing)</span>}
        </span>
        {lay && (
          <span>
            {lay.nodes.length} nodes · {lay.links.length} relations
          </span>
        )}
        <label className="ml-auto inline-flex items-center gap-1">
          <input type="checkbox" checked={showTypes} onChange={(e) => setShowTypes(e.target.checked)} className="size-3" /> entity types
        </label>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="rounded-md border border-border">
          {!status.data?.enabled ? (
            <p className="p-6 text-center font-mono text-xs text-muted-foreground">{status.data?.reason ?? (status.error ? errorMessage(status.error) : "Cognee memory is not configured.")}</p>
          ) : graph.isLoading ? (
            <p className="flex items-center justify-center gap-2 p-16 font-mono text-xs text-muted-foreground">
              <CircleNotch className="size-3.5 animate-spin" /> reading {result.parties.find((p) => p.id === party)?.name}'s graph from Cognee…
            </p>
          ) : graph.error ? (
            <p className="p-6 text-center font-mono text-xs text-muted-foreground">{errorMessage(graph.error)}</p>
          ) : nodes.length ? (
            <AsciiGraph nodes={nodes} edges={edges} height={540} font={11} focus={hover ?? sel} selected={sel} onHover={setHover} onSelect={setSel} ariaLabel="Cognee knowledge graph" />
          ) : (
            <p className="p-6 text-center font-mono text-xs text-muted-foreground">
              {ds && !ds.exists ? `${result.parties.find((p) => p.id === party)?.name} has no dataset in Cognee: re-seed prior seasons from the Simulation tab.` : "No memory yet: seed prior seasons, or run live agents."}
            </p>
          )}
        </div>
        <pre className="max-h-[540px] overflow-y-auto rounded-md border border-border p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {selNode ? (
            <>
              <span className="font-semibold text-foreground">{selNode.label}</span>
              {`\n${selNode.type}${selNode.description ? `\n\n${selNode.description}` : ""}\n\n`}
              {rel.map((l, k) => {
                const out = l.source === sel;
                const other = byId.get(out ? l.target : l.source);
                return (
                  <span key={k}>
                    {k === rel.length - 1 ? "└─ " : "├─ "}
                    {out ? "" : "◀─ "}
                    <span className="text-amber-600 dark:text-amber-400">{l.label.replaceAll("_", " ")}</span>
                    {out ? " ─▶ " : " ─ "}
                    <button type="button" className="text-foreground hover:underline" onClick={() => setSel(other?.id ?? null)}>
                      {other?.label ?? "?"}
                    </button>
                    {"\n"}
                  </span>
                );
              })}
            </>
          ) : (
            `> click a node for its relations

[ box ]    company
( paren )  deal, product, program
date       when it happened
conflict   records that disagree

Labels for small nodes appear on hover.`
          )}
        </pre>
      </div>

      <div className="rounded-md border border-violet-500/30 p-3 text-[12px]">
        <p className="flex items-center gap-1.5 font-mono text-[11px] text-violet-700 dark:text-violet-300">
          <Brain className="size-3.5" /> what its agent recalled{recall ? ` · M${recall.month} ${recall.title}` : ""}
        </p>
        <div className="mt-1 max-h-64 overflow-y-auto text-foreground/90">
          {recall?.recall ? <RichText text={recall.recall} /> : <p className="font-mono text-[11px] text-muted-foreground">{result.mode === "live" ? "Nothing recalled by this month." : "The replay recalls nothing; run live agents to have each party plan from this graph."}</p>}
        </div>
      </div>
    </div>
  );
}
