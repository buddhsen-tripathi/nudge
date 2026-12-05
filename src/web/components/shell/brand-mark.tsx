import { cn } from "@/lib/utils";

/** The nudge mark: a buyer ring nudged by an arrow. Inherits currentColor. */
export function NudgeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("h-4 w-4", className)} aria-hidden fill="none" stroke="currentColor">
      <circle cx="11" cy="21" r="4.2" strokeWidth="2.6" />
      <path d="M15.5 16.5 L24 8 M18 8 H24 V14" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
