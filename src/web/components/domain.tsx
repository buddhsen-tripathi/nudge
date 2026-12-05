import type { DealStatus, EscrowState } from "@shared/desk-api";
import type { Tier } from "@shared/catalog";
import type { Action, RationaleCode } from "@shared/envelope";
import { Badge } from "@/components/ui/badge";
import { StatusPill } from "@/components/ui/status-pill";
import { Tip } from "@/components/ui/tooltip";
import { ESCROW_LABEL, RATIONALE_META, STATUS_LABEL, TIER_LABEL } from "@/lib/domain";
import { cn } from "@/lib/utils";

export function DealStatusPill({ status, className }: { status: DealStatus; className?: string }) {
  return <StatusPill status={status} label={STATUS_LABEL[status]} className={className} />;
}

export function EscrowPill({ state, className }: { state: EscrowState; className?: string }) {
  return <StatusPill status={state} label={ESCROW_LABEL[state]} className={className} />;
}

export function TierPill({ tier, escalated, className }: { tier: Tier; escalated?: boolean; className?: string }) {
  return (
    <Tip content={<span>{TIER_LABEL[tier]}{escalated ? " · escalated by the vault’s private cutoff" : ""}</span>}>
      <span className="inline-flex">
        <StatusPill status={`tier_${tier}`} label={`Tier ${tier}`} className={cn("normal-case", className)} />
      </span>
    </Tip>
  );
}

/** Rationale / breach codes are mono chips; only a violation is coloured. */
export function CodeChip({ code, className }: { code: RationaleCode | string | null; className?: string }) {
  if (!code) return null;
  const meta = RATIONALE_META[code as RationaleCode];
  const bad = code === "MANDATE_VIOLATION";
  const chip = (
    <Badge variant="code" className={cn(bad && "border-red-200 bg-red-50 text-red-700 dark:border-red-500/30 dark:bg-red-500/15 dark:text-red-400", className)}>
      {code}
    </Badge>
  );
  if (!meta) return chip;
  return (
    <Tip content={<span><span className="font-medium">{meta.label}.</span> {meta.desc}</span>}>
      <span className="inline-flex">{chip}</span>
    </Tip>
  );
}

export function ActionLabel({ action, className }: { action: Action; className?: string }) {
  return <span className={cn("font-mono text-[11px] font-semibold tracking-wide text-foreground", className)}>{action.replace("_", " ")}</span>;
}
