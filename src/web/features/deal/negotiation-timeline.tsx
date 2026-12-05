import type { RoundRow } from "@shared/desk-api";
import type { Mode } from "@shared/envelope";
import { CaretDown, FileX } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import { Hash } from "@/components/ui/hash";
import { ms } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DecisionPanel } from "./decision-panel";
import { EnvelopePacket, type TitleLookup } from "./envelope-packet";

const EASE = [0.2, 0.7, 0.2, 1] as const;

/**
 * Two-lane timeline: buyer agent on the left, seller agent on the right, the round spine in between. On first load
 * packets slide into their lanes one after another; rounds arriving by polling just appear.
 */
export function NegotiationTimeline({ rounds, mode, titleOf }: { rounds: RoundRow[]; mode: Mode; titleOf: TitleLookup }) {
  const initial = useRef<number | null>(null);
  if (initial.current === null) initial.current = rounds.length;
  // Open the most recent decision that actually ranked counters; fall back to the last decision.
  const lastWithDecision =
    [...rounds].reverse().find((r) => (r.decision?.candidates.length ?? 0) > 0)?.round_number ??
    [...rounds].reverse().find((r) => r.decision)?.round_number;
  const [open, setOpen] = useState<Set<number>>(() => new Set(lastWithDecision !== undefined ? [lastWithDecision] : []));
  const toggle = (n: number) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });

  return (
    <div className="relative">
      {/* lane headers */}
      <div className="grid grid-cols-[minmax(0,1fr)_64px_minmax(0,1fr)] items-end pb-3">
        <p className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Buyer agent</p>
        <p className="text-center text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Round</p>
        <p className="text-right text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Seller agent</p>
      </div>
      <div className="relative">
        {/* spine */}
        <div className="absolute top-0 bottom-0 left-1/2 w-px -translate-x-1/2 bg-border" />
        <ol className="space-y-6">
          {rounds.map((r, idx) => {
            const seq = idx < (initial.current ?? 0);
            const base = seq ? idx * 0.32 : 0;
            const isOpen = open.has(r.round_number);
            const blocked = r.outbound?.rationale_code === "MANDATE_VIOLATION" || r.decision?.outcome === "VIOLATION";
            return (
              <li key={r.round_number} className="relative">
                <div className="grid grid-cols-[minmax(0,1fr)_64px_minmax(0,1fr)] items-start">
                  {/* buyer lane */}
                  <motion.div
                    initial={{ opacity: 0, x: -28 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: base, duration: 0.5, ease: EASE }}
                    className="relative pr-1"
                  >
                    {r.inbound ? (
                      <EnvelopePacket env={r.inbound} side="BUYER" titleOf={titleOf} tone={blocked ? "error" : undefined} />
                    ) : r.rejected_payload_sha256 ? (
                      <RejectedPayload sha={r.rejected_payload_sha256} />
                    ) : (
                      <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">no inbound envelope</div>
                    )}
                    <Connector side="left" delay={base + 0.2} danger={blocked} />
                  </motion.div>

                  {/* spine node */}
                  <motion.div
                    initial={{ opacity: 0, scale: 0.6 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ delay: base + 0.1, duration: 0.35 }}
                    className="relative z-10 flex flex-col items-center pt-3"
                  >
                    <span
                      className={cn(
                        "grid size-9 place-items-center rounded-full border bg-card font-mono text-[11px] font-medium",
                        blocked ? "border-red-300 text-red-600 dark:border-red-500/50 dark:text-red-400" : "border-border text-foreground",
                      )}
                    >
                      R{r.round_number}
                    </span>
                    <span className="mt-1.5 rounded bg-background px-1 font-mono text-[10px] text-muted-foreground">{ms(r.latency_ms)}</span>
                  </motion.div>

                  {/* seller lane */}
                  <motion.div
                    initial={{ opacity: 0, x: 28 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: base + 0.18, duration: 0.5, ease: EASE }}
                    className="relative pl-1"
                  >
                    {r.outbound ? (
                      <EnvelopePacket
                        env={r.outbound}
                        side="SELLER"
                        titleOf={titleOf}
                        tone={blocked ? "error" : r.outbound.action === "ACCEPT" ? "positive" : undefined}
                      />
                    ) : (
                      <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                        {r.decision ? "no reply sent" : "awaiting vault…"}
                      </div>
                    )}
                    <Connector side="right" delay={base + 0.38} danger={blocked} />
                    {r.decision && (
                      <button
                        type="button"
                        onClick={() => toggle(r.round_number)}
                        className={cn(
                          "mt-2 ml-auto flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-muted",
                          isOpen ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {isOpen ? "Hide" : "Inspect"} decision
                        <CaretDown className={cn("size-3 transition-transform", isOpen && "rotate-180")} />
                      </button>
                    )}
                  </motion.div>
                </div>

                <AnimatePresence initial={false}>
                  {r.decision && isOpen && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.35, ease: EASE }}
                      className="relative z-10 overflow-hidden"
                    >
                      <div className="pt-3">
                        <div className="bg-card">
                          <DecisionPanel d={r.decision} mode={mode} titleOf={titleOf} />
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

/** Short hairline from the packet into the spine. */
function Connector({ side, delay, danger }: { side: "left" | "right"; delay: number; danger?: boolean }) {
  return (
    <motion.span
      initial={{ scaleX: 0 }}
      animate={{ scaleX: 1 }}
      transition={{ delay, duration: 0.3 }}
      className={cn(
        "absolute top-[30px] h-px w-[31px]",
        side === "left" ? "-right-[31px] origin-left" : "-left-[31px] origin-right",
        danger ? "bg-red-400/70" : "bg-border",
      )}
    />
  );
}

function RejectedPayload({ sha }: { sha: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-red-300 bg-red-50/60 dark:border-red-500/40 dark:bg-red-500/10">
      <header className="flex items-center gap-2 border-b border-red-200 px-3.5 py-2 dark:border-red-500/30">
        <FileX className="size-3.5 text-red-600 dark:text-red-400" />
        <span className="text-[10px] font-medium tracking-wider text-red-700 uppercase dark:text-red-400">Rejected at firewall</span>
      </header>
      <div className="px-3.5 py-3">
        <p className="text-sm text-foreground">Payload failed the nudge/1 schema and was never parsed into an envelope.</p>
        <p className="mt-1 text-xs text-muted-foreground">Only its hash is kept, so a prompt-injection string never reaches a model or the ledger.</p>
        <p className="mt-2.5 flex items-center gap-2 text-[11px] text-muted-foreground">
          sha256 <Hash value={sha} head={12} tail={6} label="payload sha256" />
        </p>
      </div>
    </div>
  );
}
