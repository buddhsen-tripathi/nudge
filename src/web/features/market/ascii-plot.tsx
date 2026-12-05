/** Line plot drawn in characters: each series is a run of its glyph on a monospace grid, with a text axis. */
import { useEffect, useRef, useState } from "react";
import { useDarkMode } from "@/lib/theme";

export interface PlotSeries {
  /** y values at x = 0..n-1 (null = gap). */
  values: Array<number | null>;
  glyph: string;
  color: [string, string];
  label: string;
}

export function AsciiPlot({ series, height = 180, font = 12, marks = [], yFormat = (v) => v.toFixed(0), xLabels }: { series: PlotSeries[]; height?: number; font?: number; marks?: Array<{ x: number; glyph: string; color: [string, string] }>; yFormat?: (v: number) => string; xLabels?: Array<{ x: number; text: string }> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dark = useDarkMode();
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.getBoundingClientRect().width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !w) return;
    const ctx = canvas.getContext("2d")!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, height);
    const spec = `${font}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.font = spec;
    ctx.textBaseline = "top";
    const cw = ctx.measureText("M").width;
    const ch = Math.round(font * 1.2);
    const cols = Math.floor(w / cw);
    const rows = Math.floor(height / ch);
    const left = 8;
    const plotRows = rows - 2;
    const plotCols = cols - left - 1;
    const n = Math.max(...series.map((s) => s.values.length));
    const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const pad = (hi - lo) * 0.08 || 1;
    const y0 = lo - pad;
    const y1 = hi + pad;
    const fg = dark ? "#a1a1aa" : "#71717a";
    const put = (s: string, c: number, r: number, color: string, a = 1) => {
      ctx.globalAlpha = a;
      ctx.fillStyle = color;
      ctx.fillText(s, c * cw, r * ch);
    };
    // axis
    for (let r = 0; r < plotRows; r++) put("|", left - 1, r, fg, 0.5);
    for (let c = left - 1; c < cols; c++) put("-", c, plotRows, fg, 0.5);
    put("+", left - 1, plotRows, fg, 0.6);
    for (const [r, v] of [
      [0, y1],
      [Math.floor(plotRows / 2), (y0 + y1) / 2],
      [plotRows - 1, y0],
    ] as const)
      put(yFormat(v).padStart(left - 2).slice(-(left - 2)), 0, r, fg, 0.8);
    const colOf = (x: number) => left + Math.round((x / Math.max(1, n - 1)) * (plotCols - 1));
    const rowOf = (v: number) => Math.round(((y1 - v) / (y1 - y0)) * (plotRows - 1));
    for (const m of marks) for (let r = 0; r < plotRows; r++) if (r % 2 === 0) put(m.glyph, colOf(m.x), r, m.color[dark ? 1 : 0], 0.45);
    for (const l of xLabels ?? []) put(l.text, Math.min(cols - l.text.length, Math.max(left, colOf(l.x) - Math.floor(l.text.length / 2))), plotRows + 1, fg, 0.85);
    for (const s of series) {
      const color = s.color[dark ? 1 : 0];
      for (let c = 0; c < plotCols; c++) {
        const x = (c / Math.max(1, plotCols - 1)) * (n - 1);
        const i = Math.floor(x);
        const a = s.values[i];
        const b = s.values[Math.min(n - 1, i + 1)];
        if (a == null || b == null) continue;
        const v = a + (b - a) * (x - i);
        put(s.glyph, left + c, rowOf(v), color, 0.95);
      }
    }
    ctx.globalAlpha = 1;
  }, [series, w, height, font, dark, marks, yFormat, xLabels]);
  return <canvas ref={ref} aria-hidden className="block w-full" style={{ height }} />;
}
