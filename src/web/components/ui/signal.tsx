import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** ab1 SignalRow / SignalGroup: label-value rows in a bordered, divided group. */
export function SignalRow({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 py-1.5", className)}>
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right font-mono text-sm text-foreground tabular-nums">{value}</span>
    </div>
  );
}

export function SignalGroup({ title, children, className }: { title: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <p className="mb-1.5 text-[10px] font-medium tracking-wider text-muted-foreground/70 uppercase">{title}</p>
      <div className="divide-y divide-border/60 rounded-md border border-border bg-muted/20 px-3">{children}</div>
    </div>
  );
}

/** ab1 Stat: small label over a mono value. */
export function Stat({ label, value, hint, className }: { label: ReactNode; value: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <p className="text-[11px] tracking-wider text-muted-foreground uppercase">{label}</p>
      <p className="mt-0.5 truncate font-mono text-sm font-semibold text-foreground tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Uppercase section label (ab1 SectionLabel). */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-xs font-medium tracking-wider text-muted-foreground uppercase", className)}>{children}</p>;
}
