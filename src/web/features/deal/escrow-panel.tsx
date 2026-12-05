import { ESCROW_STATES, type EscrowState, type EscrowView } from "@shared/desk-api";
import { ArrowRight, Check, CircleNotch, Lock, Vault, X } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { EscrowPill } from "@/components/domain";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ESCROW_LABEL, ESCROW_PATH } from "@/lib/domain";
import { clock, usd } from "@/lib/format";
import { useAdvanceEscrow } from "@/lib/queries";
import { cn } from "@/lib/utils";

const REQ_LABEL: Record<EscrowView["requirement"], string> = {
  STANDARD: "Standard",
  SPLIT_MILESTONE: "Split milestone",
  PREFUNDED_100: "100% pre-funded",
};

/** Canonical path for the mode, plus any state the history actually visited, in protocol order. */
function pathFor(e: EscrowView): EscrowState[] {
  const seen = new Set<EscrowState>(e.history.map((h) => h.to));
  const path: EscrowState[] = ESCROW_STATES.filter((s) => ESCROW_PATH[e.mode].includes(s) || seen.has(s));
  if (e.state === "CANCELLED") path.push("CANCELLED");
  return path;
}

export function EscrowPanel({ dealId, escrow }: { dealId: string; escrow: EscrowView | null }) {
  const advance = useAdvanceEscrow();
  if (!escrow) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Escrow</CardTitle>
          <CardDescription>Opens only on a signed agreement.</CardDescription>
        </CardHeader>
        <CardContent>
          <EmptyState icon={Vault} title="No escrow" description="Nothing was agreed on this deal, so nothing can be locked or released." className="py-8" />
        </CardContent>
      </Card>
    );
  }
  const path = pathFor(escrow);
  const cur = path.indexOf(escrow.state);
  const at = (s: EscrowState) => escrow.history.find((h) => h.to === s);
  const lockShare = escrow.required_lock > 0 ? Math.min(1, escrow.locked / escrow.required_lock) : 1;
  const pending = advance.isPending && advance.variables === dealId;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Escrow</CardTitle>
          <CardDescription>
            <span className="font-mono">{escrow.mode}</span> · {REQ_LABEL[escrow.requirement]}
          </CardDescription>
        </div>
        <EscrowPill state={escrow.state} />
      </CardHeader>
      <CardContent>
        <ol className="relative">
          {path.map((s, i) => {
            const done = i < cur || escrow.state === "SETTLED";
            const current = i === cur && escrow.state !== "SETTLED";
            const h = at(s);
            const cancelled = s === "CANCELLED";
            return (
              <li key={s} className="relative flex gap-3 pb-4 last:pb-0">
                {i < path.length - 1 && (
                  <span className="absolute top-5 bottom-0 left-[9px] w-px bg-border">
                    <motion.span
                      className="absolute inset-x-0 top-0 bg-foreground"
                      initial={{ height: 0 }}
                      animate={{ height: done ? "100%" : "0%" }}
                      transition={{ duration: 0.4, delay: 0.08 * i }}
                    />
                  </span>
                )}
                <span
                  className={cn(
                    "relative z-10 mt-0.5 grid size-[19px] shrink-0 place-items-center rounded-full border font-mono text-[10px]",
                    cancelled
                      ? "border-red-300 bg-red-50 text-red-600 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-400"
                      : done
                        ? "border-foreground bg-foreground text-background"
                        : current
                          ? "border-sky-400 bg-sky-50 text-sky-700 dark:border-sky-500/50 dark:bg-sky-500/15 dark:text-sky-400"
                          : "border-border bg-card text-muted-foreground",
                  )}
                >
                  {cancelled ? <X className="size-2.5" weight="bold" /> : done ? <Check className="size-2.5" weight="bold" /> : i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className={cn("text-sm", current || done ? "font-medium text-foreground" : "text-muted-foreground")}>{ESCROW_LABEL[s]}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">{h ? `${clock(h.at)} · ${h.actor}` : current ? "current" : escrow.next === s ? "next" : "pending"}</p>
                </div>
              </li>
            );
          })}
        </ol>

        <div className="mt-5 rounded-md border border-border bg-muted/20 p-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Locked / required</span>
            <span className="font-mono text-xs tabular-nums">
              <span className="text-foreground">{usd(escrow.locked)}</span>
              <span className="text-muted-foreground"> / {usd(escrow.required_lock)}</span>
            </span>
          </div>
          <div className="relative mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <motion.div className="h-full rounded-full bg-foreground" initial={{ width: 0 }} animate={{ width: `${lockShare * 100}%` }} transition={{ duration: 0.6 }} />
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <Money k="Gross" v={usd(escrow.gross)} />
            <Money k="Released" v={usd(escrow.released)} />
            <Money k="Balance due" v={usd(escrow.balance_due)} />
            <Money k="Due" v={escrow.balance_due_at ? new Date(escrow.balance_due_at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—"} />
          </dl>
        </div>

        {escrow.ledger.length > 0 && (
          <ul className="mt-3 space-y-1">
            {escrow.ledger.map((l, i) => (
              <li key={i} className="flex items-center gap-2 font-mono text-[11px]">
                <Lock className="size-3 text-muted-foreground" />
                <span className="text-muted-foreground">{l.type.replace("_", " ").toLowerCase()}</span>
                <span className="text-muted-foreground/70">{l.rail.toLowerCase().replace("_", " ")}</span>
                <span className="ml-auto text-foreground tabular-nums">{usd(l.amount)}</span>
              </li>
            ))}
          </ul>
        )}

        <Button className="mt-4 w-full" variant={escrow.next ? "default" : "outline"} disabled={!escrow.next || advance.isPending} onClick={() => advance.mutate(dealId)}>
          {pending && <CircleNotch className="animate-spin" />}
          {escrow.next ? (
            <>
              Advance to {ESCROW_LABEL[escrow.next].toLowerCase()} <ArrowRight />
            </>
          ) : escrow.state === "SETTLED" ? (
            "Settled · funds released"
          ) : (
            "No transition available"
          )}
        </Button>
      </CardContent>
    </Card>
  );
}

function Money({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="font-mono text-foreground tabular-nums">{v}</dd>
    </div>
  );
}
