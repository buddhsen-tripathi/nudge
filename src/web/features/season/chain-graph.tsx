/**
 * The supply chain as of the viewed month: parties, the tenders between them, and every bid edge coloured by
 * what is happening on it (negotiating now, piloting, awarded, ruled out). Layout is derived from the world:
 * each buyer's tenders sit to its right, their bidders to the right of those.
 */
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, Position, ReactFlow, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { openDetail } from "@/lib/detail";
import { memo, useMemo } from "react";
import type { SeasonResult, TenderRun } from "@shared/world-api";
import { AsciiField } from "@/components/ascii-field";
import { TONE_CLASS, type Tone } from "@/components/charts";
import { useDitherColor } from "@/components/kit";
import { StatusPill } from "@/components/ui/status-pill";
import { usd } from "@/lib/format";
import { holderAt, rangeAt, STATUS_BUCKET, STATUS_LABEL, statusAt } from "@/lib/season";
import { useDarkMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

const PARTY_W = 168;
const TENDER_W = 196;
const COL_X = [0, 260, 560, 820, 1140, 1400, 1700];
const LEAF_GAP = 64;
const GROUP_GAP = 26;

type PartyData = { kind: "party"; name: string; role: string; liquidity: string; active: boolean; sells: string | null };
type TenderData = { kind: "tender"; run: TenderRun; month: number; result: SeasonResult; names: Map<string, string> };
type FlowData = { tone: Tone; label?: string; live?: boolean; dashed?: boolean; width?: number };

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

const PartyNode = memo(function PartyNode({ data }: NodeProps<Node<PartyData>>) {
  return (
    <div
      className={cn(
        "cursor-pointer rounded-lg border bg-card px-3 py-2 shadow-sm transition-shadow hover:shadow-md",
        data.active ? "border-primary ring-2 ring-primary/25" : "border-border",
      )}
      style={{ width: PARTY_W }}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-border" />
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-border" />
      <p className="truncate text-[13px] font-semibold text-foreground">{data.name}</p>
      <p className="truncate text-[10px] text-muted-foreground">
        {data.role}
        {data.liquidity === "RUNWAY" && <span className="ml-1 rounded bg-amber-500/15 px-1 text-amber-600 dark:text-amber-400">runway</span>}
      </p>
    </div>
  );
});

const TenderNode = memo(function TenderNode({ data }: NodeProps<Node<TenderData>>) {
  const { run, month, result, names } = data;
  const status = statusAt(run, month);
  const range = rangeAt(run, month);
  const { holder } = holderAt(result, run.id, month);
  const waiting = status === "BLOCKED" || status === "PLANNED" ? run.depends_on.filter((d) => statusAt(result.tenders.find((t) => t.id === d)!, month) !== "AWARDED" && !["DELIVERING", "DELIVERED"].includes(statusAt(result.tenders.find((t) => t.id === d)!, month))) : [];
  const issuedLater = run.issued_month === null || run.issued_month > month;
  return (
    <div
      className={cn(
        "cursor-pointer rounded-lg border bg-card/95 px-3 py-2 shadow-sm backdrop-blur-sm transition-shadow hover:shadow-md",
        status === "ESCALATED" ? "border-amber-500/70" : status === "BLOCKED" ? "border-red-500/40 border-dashed" : issuedLater ? "border-dashed border-border" : "border-border",
      )}
      style={{ width: TENDER_W }}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-border" />
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-border" />
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-[12px] font-medium text-foreground">{run.title}</p>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2">
        <StatusPill status={status} bucket={STATUS_BUCKET[status]} label={STATUS_LABEL[status]} className="px-1.5 text-[10px]" />
        <span className="font-mono text-[10px] text-muted-foreground">{run.quantity ? `${(run.quantity / 1000).toFixed(0)}k` : ""}</span>
      </div>
      <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
        {holder ? (
          <span className={holder.stage === "award" ? "text-emerald-600 dark:text-emerald-400" : "text-sky-600 dark:text-sky-400"}>
            {holder.stage === "pilot" ? "pilot · " : "→ "}
            {names.get(holder.party)} {usd(holder.price)}
          </span>
        ) : range && !issuedLater ? (
          <>
            range {usd(range.low)}–{usd(range.high)}
          </>
        ) : waiting.length ? (
          <>waits on {waiting.map((w) => result.tenders.find((t) => t.id === w)?.title.split(" ")[0]).join(", ")}</>
        ) : (
          <>issues M{run.issued_month ?? "?"}</>
        )}
      </p>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Edge
// ---------------------------------------------------------------------------

function FlowEdge({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps<Edge<FlowData>>) {
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const d = data!;
  return (
    <>
      <g className={TONE_CLASS[d.tone]}>
        <BaseEdge
          path={path}
          style={{ stroke: "currentColor", strokeWidth: d.width ?? 1.5, strokeDasharray: d.dashed ? "5 5" : undefined, opacity: d.tone === "muted" ? 0.45 : 0.95 }}
          className={d.live ? "flow-dash" : undefined}
        />
        {d.live && (
          <circle r={3.5} fill="currentColor">
            <animateMotion dur="1.3s" repeatCount="indefinite" path={path} />
          </circle>
        )}
      </g>
      {d.label && (
        <EdgeLabelRenderer>
          <div
            className={cn("nodrag nopan pointer-events-none absolute rounded border bg-card px-1.5 py-px font-mono text-[10px] whitespace-nowrap shadow-sm", TONE_CLASS[d.tone], d.tone === "muted" && "opacity-70")}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
          >
            {d.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { party: PartyNode, tender: TenderNode };
const edgeTypes = { flow: FlowEdge };

// ---------------------------------------------------------------------------
// Layout + state
// ---------------------------------------------------------------------------

function layout(result: SeasonResult) {
  const tenders = result.tenders;
  const bidderOf = new Map<string, string[]>();
  for (const t of tenders) for (const b of bidsParties(t)) bidderOf.set(b, [...(bidderOf.get(b) ?? []), t.id]);
  const depth = new Map<string, number>();
  const depthOf = (party: string, seen = new Set<string>()): number => {
    if (depth.has(party)) return depth.get(party)!;
    if (seen.has(party)) return 0;
    seen.add(party);
    const buyers = (bidderOf.get(party) ?? []).map((tid) => tenders.find((t) => t.id === tid)!.buyer);
    const d = buyers.length ? 1 + Math.max(...buyers.map((b) => depthOf(b, seen))) : 0;
    depth.set(party, d);
    return d;
  };
  result.parties.forEach((p) => depthOf(p.id));

  const pos = new Map<string, { x: number; y: number }>();
  let leaf = 0;
  const place = (party: string): number => {
    if (pos.has(party)) return pos.get(party)!.y;
    const own = tenders.filter((t) => t.buyer === party);
    let y: number;
    if (!own.length) {
      y = leaf;
      leaf += LEAF_GAP;
    } else {
      const ys = own.map((t) => {
        const bys = bidsParties(t).map((b) => place(b));
        leaf += GROUP_GAP;
        const ty = bys.reduce((s, v) => s + v, 0) / bys.length;
        pos.set(t.id, { x: COL_X[2 * depth.get(party)! + 1] ?? 0, y: ty });
        return ty;
      });
      y = ys.reduce((s, v) => s + v, 0) / ys.length;
    }
    pos.set(party, { x: COL_X[2 * (depth.get(party) ?? 0)] ?? 0, y });
    return y;
  };
  result.parties.filter((p) => !bidderOf.has(p.id)).forEach((p) => place(p.id));
  return pos;
}

const bidsParties = (t: TenderRun) => t.bidders.map((b) => b.party);

function edgeFor(result: SeasonResult, t: TenderRun, bidder: string, month: number): FlowData {
  const status = statusAt(t, month);
  const { holder, excluded } = holderAt(result, t.id, month);
  if (excluded.includes(bidder)) return { tone: "bad", dashed: true, label: "pilot failed" };
  const now = t.bids.filter((b) => b.month === month && b.bidder === bidder).at(-1);
  if (holder?.party === bidder) {
    if (holder.stage === "pilot") return { tone: "info", width: 2, label: `pilot ${usd(holder.price)}`, live: status === "PILOT" };
    const idx = t.award?.terms.price_adjustment ? " · idx" : "";
    return { tone: "good", width: 2.5, label: `${usd(holder.price)}${idx}` };
  }
  if (now) {
    if (now.outcome === "AGREED") return { tone: "primary", live: true, width: 2, label: `${usd(now.terms!.unit_price)} · ${now.rounds.length} rds` };
    const ask = Math.min(...now.rounds.map((r) => r.seller ?? Infinity));
    return { tone: "warn", live: true, label: `asks ${usd(ask)}` };
  }
  if (holder) return { tone: "muted", dashed: true };
  if (status === "ESCALATED") {
    const last = t.bids.filter((b) => b.bidder === bidder && b.month <= month).at(-1);
    return { tone: "warn", dashed: true, label: last?.terms ? `${usd(last.terms.unit_price)}?` : undefined };
  }
  return { tone: "muted", dashed: true };
}

export function ChainGraph({ result, month }: { result: SeasonResult; month: number }) {
  const dark = useDarkMode();
  const ascii = useDitherColor();
  const names = useMemo(() => new Map(result.parties.map((p) => [p.id, p.name])), [result]);
  const pos = useMemo(() => layout(result), [result]);

  const { nodes, edges } = useMemo(() => {
    const activeParties = new Set(result.events.filter((e) => e.month === month).flatMap((e) => [e.party, e.counterparty ?? ""]));
    const nodes: Node[] = [];
    for (const p of result.parties) {
      const at = pos.get(p.id);
      if (!at) continue;
      nodes.push({
        id: p.id,
        type: "party",
        position: at,
        data: { kind: "party", name: p.name, role: p.role, liquidity: p.liquidity, active: activeParties.has(p.id), sells: null } satisfies PartyData,
      });
    }
    const edges: Edge[] = [];
    for (const t of result.tenders) {
      const at = pos.get(t.id);
      if (!at) continue;
      nodes.push({ id: t.id, type: "tender", position: { x: at.x, y: at.y - 14 }, data: { kind: "tender", run: t, month, result, names } satisfies TenderData });
      const status = statusAt(t, month);
      const issued = t.issued_month !== null && t.issued_month <= month;
      const buyerTone: Tone = status === "ESCALATED" ? "warn" : ["AWARDED", "DELIVERING", "DELIVERED"].includes(status) ? "good" : status === "BLOCKED" ? "bad" : issued ? "info" : "muted";
      edges.push({ id: `${t.buyer}>${t.id}`, source: t.buyer, target: t.id, type: "flow", data: { tone: buyerTone, dashed: !issued, width: issued ? 2 : 1.25 } satisfies FlowData });
      for (const b of bidsParties(t)) {
        edges.push({ id: `${t.id}>${b}`, source: t.id, target: b, type: "flow", data: edgeFor(result, t, b, month) });
      }
    }
    return { nodes, edges };
  }, [result, pos, month, names]);

  return (
    <div className="relative h-[620px] w-full overflow-hidden rounded-lg border border-border bg-card">
      <AsciiField className="pointer-events-none absolute inset-0 opacity-40" cell={14} intensity={0.7} fps={6} seed={41} color={ascii} />
      <ReactFlow
        key={nodes.length}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={dark ? "dark" : "light"}
        fitView
        fitViewOptions={{ padding: 0.08 }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnScroll={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: true }}
        className="!bg-transparent"
        onNodeClick={(_, n) => {
          openDetail({ kind: n.type === "tender" ? "tender" : "party", id: n.id });
        }}
      />
    </div>
  );
}
