import { cn } from "@/lib/utils";

// The one sanctioned color exception: record state mapped to meaning.
export type Bucket = "positive" | "caution" | "progress" | "error" | "neutral";

export const BUCKETS: Record<Bucket, { pill: string; dot: string; text: string }> = {
  positive: {
    pill: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
    dot: "bg-emerald-500",
    text: "text-emerald-600 dark:text-emerald-400",
  },
  caution: {
    pill: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400",
    dot: "bg-amber-500",
    text: "text-amber-600 dark:text-amber-400",
  },
  progress: {
    pill: "bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400",
    dot: "bg-sky-500",
    text: "text-sky-600 dark:text-sky-400",
  },
  error: {
    pill: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-400",
    dot: "bg-red-500",
    text: "text-red-600 dark:text-red-400",
  },
  neutral: {
    pill: "bg-zinc-100 text-zinc-600 dark:bg-zinc-500/15 dark:text-zinc-400",
    dot: "bg-zinc-400",
    text: "text-muted-foreground",
  },
};

const KEYWORDS: Record<string, Bucket> = {
  // Nudge deal / escrow states
  agreed: "positive",
  settled: "positive",
  negotiating: "progress",
  funds_locked: "progress",
  policy_verified: "caution",
  proposed: "caution",
  milestone_attested: "caution",
  delivery_confirmed: "caution",
  terminated: "error",
  violation: "error",
  closed: "neutral",
  cancelled: "neutral",
  // Underwriting tiers
  tier_a: "positive",
  tier_b: "caution",
  tier_c: "error",
  // Generic (from ab1)
  complete: "positive",
  completed: "positive",
  done: "positive",
  verified: "positive",
  active: "positive",
  live: "positive",
  ok: "positive",
  healthy: "positive",
  online: "positive",
  reachable: "positive",
  accept: "positive",
  pending: "caution",
  waiting: "caution",
  review: "caution",
  running: "progress",
  in_progress: "progress",
  counter: "progress",
  failed: "error",
  error: "error",
  reject: "error",
  rejected: "error",
  invalid: "error",
  offline: "error",
  down: "error",
  unreachable: "error",
  blocked: "error",
  idle: "neutral",
  neutral: "neutral",
  deterministic: "neutral",
};

export function bucketFor(status: string): Bucket {
  return KEYWORDS[status.toLowerCase().replace(/[\s-]+/g, "_")] ?? "neutral";
}

export interface StatusPillProps {
  status: string;
  label?: string;
  /** Force a bucket instead of looking the status up. */
  bucket?: Bucket;
  className?: string;
}

export function StatusPill({ status, label, bucket, className }: StatusPillProps) {
  const b = BUCKETS[bucket ?? bucketFor(status)];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap capitalize", b.pill, className)}>
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", b.dot)} />
      {label ?? status.replace(/_/g, " ").toLowerCase()}
    </span>
  );
}
