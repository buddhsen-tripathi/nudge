/**
 * Drifting ASCII noise field ("· - + o x X" clouds) used behind figures. Decorative: aria-hidden, low frame
 * rate, paused while the tab is hidden, a single static frame under prefers-reduced-motion.
 */
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

const RAMP = [" ", " ", "·", "-", "+", "+", "o", "x", "x", "X"];

function makeNoise(seed: number) {
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  let s = seed >>> 0 || 1;
  for (let i = 255; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [p[i], p[j]] = [p[j]!, p[i]!];
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]!;
  const grad = (h: number) => (h & 255) / 255;
  const fade = (t: number) => t * t * (3 - 2 * t);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return (x: number, y: number) => {
    const xi = Math.floor(x) & 255;
    const yi = Math.floor(y) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const u = fade(xf);
    const v = fade(yf);
    const aa = grad(perm[perm[xi]! + yi]!);
    const ab = grad(perm[perm[xi]! + yi + 1]!);
    const ba = grad(perm[perm[xi + 1]! + yi]!);
    const bb = grad(perm[perm[xi + 1]! + yi + 1]!);
    return lerp(lerp(aa, ba, u), lerp(ab, bb, u), v);
  };
}

export function AsciiField({
  className,
  cell = 12,
  speed = 0.25,
  intensity = 1,
  seed = 7,
  fps = 10,
  vignette = true,
  color = "#059669",
}: {
  className?: string;
  /** Glyph colour as #rrggbb. */
  color?: string;
  /** Glyph pitch in CSS px. */
  cell?: number;
  speed?: number;
  /** 0..1.5: how much of the field is inked. */
  intensity?: number;
  seed?: number;
  fps?: number;
  vignette?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const noise = makeNoise(seed);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = 0;
    let t = seed * 13.37;
    let cols = 0;
    let rows = 0;
    const hex = color.replace("#", "");
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0).join(" ");

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const { width, height } = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(width / cell);
      rows = Math.ceil(height / cell);
      draw();
    };

    const draw = () => {
      const w = cols * cell;
      const h = rows * cell;
      ctx.clearRect(0, 0, w, h);
      ctx.font = `${Math.round(cell * 0.95)}px "IBM Plex Mono", ui-monospace, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const nx = x * 0.06;
          const ny = y * 0.09;
          let v = noise(nx + t * 0.6, ny - t * 0.3) * 0.6 + noise(nx * 2.1 - t, ny * 2.1 + t * 0.4) * 0.3 + noise(nx * 4.3, ny * 4.3 + t * 1.3) * 0.1;
          if (vignette) {
            const dx = x / cols - 0.5;
            const dy = y / rows - 0.5;
            v *= 1.15 - Math.min(1, Math.sqrt(dx * dx + dy * dy) * 1.5);
          }
          v = Math.max(0, (v - 0.32) * 1.9 * intensity);
          const i = Math.min(RAMP.length - 1, Math.floor(v * RAMP.length));
          const ch = RAMP[i]!;
          if (ch === " ") continue;
          ctx.fillStyle = `rgb(${rgb} / ${(0.18 + Math.min(v, 1) * 0.75).toFixed(2)})`;
          ctx.fillText(ch, x * cell + cell / 2, y * cell + cell / 2);
        }
      }
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || now - last < 1000 / fps) return;
      t += (speed * (now - (last || now))) / 1000;
      last = now;
      draw();
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    if (!reduced) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [cell, speed, intensity, seed, fps, vignette, color]);

  return <canvas ref={ref} aria-hidden className={cn("pointer-events-none block h-full w-full", className)} />;
}
