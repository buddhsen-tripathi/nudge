/**
 * Graphs drawn as text on a monospace character grid: edges are runs of - | / \ (· when weak), arrows end in > < ^ v,
 * nodes are bracketed labels. Used for the market correlation network and the Cognee memory graphs.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useDarkMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

export type AsciiTone = "fg" | "muted" | "primary" | "warn" | "bad" | "info" | "violet" | "good";

export interface AsciiNode {
  id: string;
  /** Position as a fraction of the canvas (0..1). */
  x: number;
  y: number;
  label: string;
  /** Second line under the label (e.g. "+8.6%"). */
  sub?: string;
  tone?: AsciiTone;
  subTone?: AsciiTone;
  /** Bracket style: "box" [label], "round" (label), "bare" label. */
  frame?: "box" | "round" | "bare";
  /** Draw the label only when hovered/focused. */
  quiet?: boolean;
  /** Ring the node (e.g. shocked this month). */
  ring?: boolean;
}

export interface AsciiEdge {
  a: string;
  b: string;
  /** 0..1: ink density. */
  strength: number;
  tone?: AsciiTone;
  dashed?: boolean;
  /** Arrowhead at b. */
  arrow?: boolean;
  label?: string;
  /** A glyph travels a → b (e.g. a shock spilling over). */
  flow?: boolean;
}

const TONES: Record<AsciiTone, [string, string]> = {
  fg: ["#18181b", "#fafafa"],
  muted: ["#71717a", "#a1a1aa"],
  primary: ["#059669", "#34d399"],
  warn: ["#d97706", "#fbbf24"],
  bad: ["#dc2626", "#f87171"],
  info: ["#0284c7", "#38bdf8"],
  violet: ["#7c3aed", "#a78bfa"],
  good: ["#059669", "#34d399"],
};

interface Box {
  id: string;
  c0: number;
  c1: number;
  r0: number;
  r1: number;
}

function line(c0: number, r0: number, c1: number, r1: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let x = c0;
  let y = r0;
  const dx = Math.abs(c1 - c0);
  const dy = -Math.abs(r1 - r0);
  const sx = c0 < c1 ? 1 : -1;
  const sy = r0 < r1 ? 1 : -1;
  let err = dx + dy;
  for (let guard = 0; guard < 4000; guard++) {
    out.push([x, y]);
    if (x === c1 && y === r1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return out;
}

export function AsciiGraph({
  nodes,
  edges,
  height = 420,
  font = 12,
  focus,
  onHover,
  onSelect,
  selected,
  className,
  ariaLabel,
}: {
  nodes: AsciiNode[];
  edges: AsciiEdge[];
  height?: number;
  font?: number;
  /** Node whose neighbourhood stays lit; the rest dims. */
  focus?: string | null;
  selected?: string | null;
  onHover?: (id: string | null) => void;
  onSelect?: (id: string | null) => void;
  className?: string;
  ariaLabel: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const boxes = useRef<Box[]>([]);
  const geo = useRef({ cw: 7, ch: 14 });
  const dark = useDarkMode();
  const [size, setSize] = useState({ w: 0, h: height });
  const neighbors = useMemo(() => {
    if (!focus) return null;
    const s = new Set([focus]);
    for (const e of edges) {
      if (e.a === focus) s.add(e.b);
      if (e.b === focus) s.add(e.a);
    }
    return s;
  }, [focus, edges]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.getBoundingClientRect().width, h: height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !size.w) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fontSpec = `${font}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.font = fontSpec;
    const cw = ctx.measureText("M").width;
    const ch = Math.round(font * 1.25);
    geo.current = { cw, ch };
    const cols = Math.floor(size.w / cw);
    const rows = Math.floor(size.h / ch);
    const col = (t: AsciiTone = "fg") => TONES[t][dark ? 1 : 0];
    const bg = dark ? "#09090b" : "#ffffff";
    const pos = new Map(nodes.map((n) => [n.id, { c: Math.max(1, Math.min(cols - 2, Math.round(n.x * (cols - 1)))), r: Math.max(1, Math.min(rows - 2, Math.round(n.y * (rows - 1)))) }]));

    // Label boxes first, so edges stop at their border.
    const text = (n: AsciiNode) => {
      const lab = n.label;
      return n.frame === "bare" ? lab : n.frame === "round" ? `( ${lab} )` : `[ ${lab} ]`;
    };
    const wantLabel = (n: AsciiNode) => !n.quiet || n.id === focus || n.id === selected || (neighbors?.has(n.id) ?? false);
    // Place labels in priority order; one that would overlap a placed label moves up/down a row or two, else collapses
    // to a dot (its label still shows on hover).
    const rank = (n: AsciiNode) => (n.id === selected || n.id === focus ? 0 : n.frame === "box" ? 1 : n.quiet ? 3 : 2);
    const placed: Box[] = [];
    const shown = new Set<string>();
    const clash = (b: Box) => placed.some((o) => b.c0 <= o.c1 + 1 && b.c1 >= o.c0 - 1 && b.r0 <= o.r1 && b.r1 >= o.r0);
    const boxFor = new Map<string, Box>();
    for (const n of [...nodes].sort((a, b) => rank(a) - rank(b))) {
      const p = pos.get(n.id)!;
      const mk = (w: number, r: number, two: boolean): Box => {
        const c0 = Math.max(0, Math.min(cols - w, p.c - Math.floor(w / 2)));
        return { id: n.id, c0, c1: c0 + w - 1, r0: r, r1: r + (two ? 1 : 0) };
      };
      let box: Box | null = null;
      if (wantLabel(n)) {
        const w = text(n).length;
        for (const dr of [0, 1, -1, 2, -2]) {
          const r = p.r + dr;
          if (r < 0 || r + (n.sub ? 1 : 0) >= rows) continue;
          const b = mk(w, r, !!n.sub);
          if (rank(n) === 0 || !clash(b)) {
            box = b;
            p.r = r;
            shown.add(n.id);
            break;
          }
        }
      }
      box ??= mk(1, p.r, false);
      placed.push(box);
      boxFor.set(n.id, box);
    }
    const showLabel = (n: AsciiNode) => shown.has(n.id);
    const bxs: Box[] = nodes.map((n) => boxFor.get(n.id)!);
    boxes.current = bxs;
    const boxOf = new Map(bxs.map((b) => [b.id, b]));
    const inside = (b: Box, c: number, r: number) => c >= b.c0 - 1 && c <= b.c1 + 1 && r >= b.r0 && r <= b.r1;

    const paths = edges.map((e) => {
      const a = pos.get(e.a);
      const b = pos.get(e.b);
      if (!a || !b) return null;
      const ba = boxOf.get(e.a)!;
      const bb = boxOf.get(e.b)!;
      const cells = line(a.c, a.r, b.c, b.r).filter(([c, r]) => !inside(ba, c, r) && !inside(bb, c, r));
      return { e, cells, a, b };
    });

    let frame = 0;
    const draw = () => {
      ctx.clearRect(0, 0, size.w, size.h);
      ctx.font = fontSpec;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      const put = (s: string, c: number, r: number, color: string, alpha: number) => {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fillText(s, c * cw, r * ch + 1);
      };
      for (const p of paths) {
        if (!p) continue;
        const { e, cells, a, b } = p;
        const lit = !neighbors || (neighbors.has(e.a) && neighbors.has(e.b) && (e.a === focus || e.b === focus));
        const alpha = (lit ? 0.3 + 0.7 * e.strength : 0.06) * (neighbors && lit ? 1.15 : 1);
        const dx = (b.c - a.c) * cw;
        const dy = (b.r - a.r) * ch;
        const ang = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
        const dir = ang < 22.5 || ang > 157.5 ? "-" : ang > 67.5 && ang < 112.5 ? "|" : (dx > 0) === (dy > 0) ? "\\" : "/";
        const glyph = e.strength < 0.28 ? "·" : e.strength > 0.6 && dir === "-" ? "=" : dir;
        cells.forEach(([c, r], i) => {
          if (e.dashed && i % 2 === 1) return;
          put(glyph, c, r, col(e.tone), Math.min(1, alpha));
        });
        if (e.arrow && cells.length) {
          const [c, r] = cells.at(-1)!;
          const head = Math.abs(dx) * 0.6 > Math.abs(dy) ? (dx > 0 ? ">" : "<") : dy > 0 ? "v" : "^";
          put(head, c, r, col(e.tone), lit ? 1 : 0.15);
        }
        if (e.label && lit && cells.length > e.label.length + 4) {
          const [c, r] = cells[Math.floor(cells.length / 2)]!;
          const c0 = Math.max(0, Math.min(cols - e.label.length, c - Math.floor(e.label.length / 2)));
          ctx.globalAlpha = 1;
          ctx.fillStyle = bg;
          ctx.fillRect(c0 * cw, r * ch, e.label.length * cw, ch);
          put(e.label, c0, r, col(e.tone), neighbors ? 1 : 0.85);
        }
        if (e.flow && cells.length) {
          const k = frame % (cells.length + 6);
          if (k < cells.length) put("●", cells[k]![0], cells[k]![1], col("bad"), 1);
        }
      }
      // Dots first, labels last, so a label is never overwritten by a neighbouring dot.
      for (const n of [...nodes].sort((a, b) => Number(showLabel(a)) - Number(showLabel(b)) || rank(b) - rank(a))) {
        const bx = boxOf.get(n.id)!;
        const lit = !neighbors || neighbors.has(n.id);
        const show = showLabel(n);
        const s = show ? text(n) : n.ring ? "@" : "o";
        ctx.globalAlpha = 1;
        ctx.fillStyle = bg;
        ctx.fillRect(bx.c0 * cw, bx.r0 * ch, (bx.c1 - bx.c0 + 1) * cw, (bx.r1 - bx.r0 + 1) * ch);
        const tone = n.id === selected ? "fg" : (n.tone ?? "fg");
        if (n.id === selected || n.id === focus) {
          ctx.fillStyle = col(n.tone ?? "fg");
          ctx.globalAlpha = 0.12;
          ctx.fillRect(bx.c0 * cw, bx.r0 * ch, (bx.c1 - bx.c0 + 1) * cw, (bx.r1 - bx.r0 + 1) * ch);
        }
        put(s, bx.c0, bx.r0, col(n.ring && frame % 10 < 5 ? "bad" : tone), lit ? 1 : 0.2);
        if (n.sub && show) put(n.sub, bx.c0 + Math.max(0, Math.floor((s.length - n.sub.length) / 2)), bx.r0 + 1, col(n.subTone ?? "muted"), lit ? 1 : 0.2);
      }
      ctx.globalAlpha = 1;
    };
    draw();
    const animated = edges.some((e) => e.flow) || nodes.some((n) => n.ring);
    if (!animated || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || t - last < 90) return;
      last = t;
      frame += 1;
      draw();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [nodes, edges, size, font, dark, focus, selected, neighbors]);

  const hit = (ev: React.MouseEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    const c = (ev.clientX - rect.left) / geo.current.cw;
    const r = (ev.clientY - rect.top) / geo.current.ch;
    let best: string | null = null;
    let bestD = 2.5;
    for (const b of boxes.current) {
      const dc = c < b.c0 ? b.c0 - c : c > b.c1 + 1 ? c - b.c1 - 1 : 0;
      const dr = r < b.r0 ? b.r0 - r : r > b.r1 + 1 ? r - b.r1 - 1 : 0;
      const d = Math.hypot(dc, dr * 1.6);
      if (d < bestD) {
        bestD = d;
        best = b.id;
      }
    }
    return best;
  };

  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={ariaLabel}
      className={cn("block w-full", (onHover || onSelect) && "cursor-crosshair", className)}
      style={{ height }}
      onMouseMove={onHover ? (e) => onHover(hit(e)) : undefined}
      onMouseLeave={onHover ? () => onHover(null) : undefined}
      onClick={onSelect ? (e) => onSelect(hit(e)) : undefined}
    />
  );
}

/** Block-character sparkline, e.g. ▁▂▄▆█▅. Values are scaled to [min, max] (or the given domain). */
export function asciiSpark(values: number[], domain?: [number, number]): string {
  const ramp = "▁▂▃▄▅▆▇█";
  const lo = domain?.[0] ?? Math.min(...values);
  const hi = domain?.[1] ?? Math.max(...values);
  return values.map((v) => ramp[Math.max(0, Math.min(7, Math.round(((v - lo) / (hi - lo || 1)) * 7)))]).join("");
}

/** A text bar like ██████░░░░ for a 0..1 share. */
export const asciiBar = (share: number, width = 12) => {
  const n = Math.max(0, Math.min(width, Math.round(share * width)));
  return "█".repeat(n) + "░".repeat(width - n);
};
