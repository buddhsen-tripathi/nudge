/** Small layout pieces shared by the console pages. */
import type { ReactNode } from "react";
import { DitherButton } from "dither-kit/DitherButton";
import { DitherProgress } from "dither-kit/DitherProgress";
import { Slider } from "@/components/ui/slider";
import { Tip } from "@/components/ui/tooltip";
import { useDarkMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** Tone as a hex colour for dither-kit canvases (they can't read CSS variables). */
export function useDitherColor(tone: "primary" | "warn" | "bad" = "primary"): string {
  const dark = useDarkMode();
  if (tone === "bad") return dark ? "#f87171" : "#dc2626";
  if (tone === "warn") return dark ? "#fbbf24" : "#d97706";
  return dark ? "#34d399" : "#059669";
}

export function Page({ title, meta, actions, children, wide }: { title: string; meta?: ReactNode; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn("mx-auto w-full space-y-6 px-4 py-6 md:px-8 md:py-8", wide ? "max-w-[1600px]" : "max-w-6xl")}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="font-serif text-2xl font-medium text-foreground">{title}</h1>
          {meta}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Panel({ title, actions, children, className, bodyClassName }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return (
    <section className={cn("rounded-lg border border-border bg-card", className)}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
          <h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">{title}</h2>
          {actions && <div className="flex items-center gap-1.5">{actions}</div>}
        </div>
      )}
      <div className={cn("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

export function KV({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 py-1 text-sm", className)}>
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-mono text-[13px] text-foreground tabular-nums">{children}</span>
    </div>
  );
}

export function Metric({ label, value, sub, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <p className="text-[11px] tracking-wider text-muted-foreground uppercase">{label}</p>
      <p className="mt-0.5 truncate font-mono text-lg text-foreground tabular-nums">{value}</p>
      {sub && <p className="truncate text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, disabled, size = "md" }: { value: T; options: Array<{ value: T; label: ReactNode }>; onChange: (v: T) => void; disabled?: boolean; size?: "sm" | "md" }) {
  return (
    <div className={cn("inline-flex rounded-md border border-border bg-muted/40 p-0.5", disabled && "opacity-60")}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          disabled={disabled}
          onClick={() => o.value !== value && onChange(o.value)}
          className={cn(
            "rounded-[5px] font-medium transition-colors",
            size === "sm" ? "px-2 py-0.5 text-xs" : "px-3 py-1 text-sm",
            o.value === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Slider with a label and formatted value; `dirty` marks a staged change. */
export function SliderField({
  label,
  hint,
  value,
  display,
  min,
  max,
  step,
  dirty,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  dirty?: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        {hint ? (
          <Tip content={hint}>
            <span className="cursor-help text-sm text-foreground decoration-dotted underline-offset-4 hover:underline">{label}</span>
          </Tip>
        ) : (
          <span className="text-sm text-foreground">{label}</span>
        )}
        <span className={cn("font-mono text-xs tabular-nums", dirty ? "text-primary" : "text-muted-foreground")}>{display}</span>
      </div>
      <Slider value={value} min={min} max={max} step={step} onValueChange={(v) => onChange(Array.isArray(v) ? v[0]! : (v as number))} />
    </div>
  );
}

export function FieldLabel({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block space-y-1", className)}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

export function Delta({ v, invert, digits = 1 }: { v: number | null | undefined; invert?: boolean; digits?: number }) {
  if (v === null || v === undefined || Math.abs(v) < 0.0005) return <span className="font-mono text-xs text-muted-foreground">0%</span>;
  const up = v > 0;
  const bad = invert ? !up : up;
  return (
    <span className={cn("font-mono text-xs whitespace-nowrap tabular-nums", bad ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")}>
      {up ? "▲" : "▼"} {(Math.abs(v) * 100).toFixed(digits)}%
    </span>
  );
}

export function Bar({ value, max, className, tone = "primary", label }: { value: number; max: number; className?: string; tone?: "primary" | "warn" | "bad"; label?: string }) {
  const color = useDitherColor(tone);
  const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <div className={cn("dither-kit dk w-full", className)}>
      <DitherProgress value={share * 100} color={color} aria-label={label ?? "share"} />
    </div>
  );
}

/** Primary call to action: a dithered phosphor button. */
export function Action({ children, onClick, disabled, loading, className, type = "button" }: { children: ReactNode; onClick?: () => void; disabled?: boolean; loading?: boolean; className?: string; type?: "button" | "submit" }) {
  const color = useDitherColor();
  return (
    <span className={cn("dither-kit dk inline-flex", className)}>
      <DitherButton type={type} color={color} variant="solid" bloom="low" cell={2} loading={loading} disabled={disabled} onClick={onClick} className="min-h-8 w-full rounded-md px-3 text-[13px] font-medium !text-white">
        <span className="inline-flex items-center gap-2 whitespace-nowrap [&_svg]:size-3.5">{children}</span>
      </DitherButton>
    </span>
  );
}
