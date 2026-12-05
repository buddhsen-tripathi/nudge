import type { DealDetail } from "@shared/desk-api";
import type { Envelope } from "@shared/envelope";
import { ShieldWarning } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { CodeChip } from "@/components/domain";
import { cn } from "@/lib/utils";

const VAULT_SECRETS = ["Floor price", "Unit cost", "Min margin", "Target utility", "Decay rules", "Capital rate"];

/**
 * Shown when a deal ended in a violation: what was blocked, where, and the exact bytes the buyer got back. The
 * reply is a code; the right column shows what stayed behind in the vault.
 */
export function BlockedBanner({ detail }: { detail: DealDetail }) {
  const v = detail.violations[0];
  const code = detail.deal.violation ?? v?.code ?? "MANDATE_VIOLATION";
  const reply: Envelope | null =
    [...detail.rounds].reverse().find((r) => r.outbound?.rationale_code === "MANDATE_VIOLATION")?.outbound ??
    [...detail.rounds].reverse().find((r) => r.outbound)?.outbound ??
    null;
  const replyJson = reply ? JSON.stringify(reply, null, 2) : null;
  const bytes = replyJson ? new TextEncoder().encode(JSON.stringify(reply)).length : 0;

  return (
    <motion.section
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35 }}
      className="rounded-lg border border-red-200 bg-red-50/50 dark:border-red-500/30 dark:bg-red-500/5"
    >
      <div className="grid gap-6 p-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.8fr)]">
        <div>
          <p className="flex items-center gap-2 text-xs font-medium tracking-wider text-red-700 uppercase dark:text-red-400">
            <ShieldWarning className="size-4" /> Attempt blocked · deal terminated
          </p>
          <h2 className="mt-3 font-serif text-2xl font-medium tracking-tight text-foreground">
            Refused at the {v?.stage === "ENVELOPE_FIREWALL" ? "envelope firewall" : "policy gate"}.
          </h2>
          <div className="mt-3">
            <CodeChip code={code} className="px-2 py-1 text-xs" />
          </div>
          {v?.detail && <p className="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">{v.detail}</p>}
        </div>

        <div className="min-w-0">
          <p className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">What the buyer received</p>
          {replyJson ? (
            <pre className="mt-2 max-h-[230px] overflow-auto rounded-md border border-border bg-muted p-3 font-mono text-[11px] leading-relaxed">
              {replyJson.split("\n").map((line, i) => (
                <span key={i} className={cn("block", /rationale_code|"action"/.test(line) ? "font-semibold text-red-700 dark:text-red-400" : "text-muted-foreground")}>
                  {line}
                </span>
              ))}
            </pre>
          ) : (
            <p className="mt-2 rounded-md border border-border bg-muted p-3 text-xs text-muted-foreground">No envelope at all: the payload was dropped at the firewall.</p>
          )}
          <p className="mt-2 font-mono text-[11px] text-muted-foreground">{bytes ? `${bytes} bytes total · terms: null · no free text` : "0 bytes"}</p>
        </div>

        <div>
          <p className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">What stayed in the vault</p>
          <ul className="mt-2 divide-y divide-border/60 rounded-md border border-border bg-card px-3">
            {VAULT_SECRETS.map((s) => (
              <li key={s} className="flex items-center justify-between gap-3 py-1.5 text-xs">
                <span className="text-muted-foreground">{s}</span>
                <span className="redacted h-3 w-16" />
              </li>
            ))}
          </ul>
          <p className="mt-3 flex items-baseline gap-2">
            <span className="font-mono text-2xl leading-none font-semibold">0</span>
            <span className="text-xs text-muted-foreground">bytes of mandate disclosed</span>
          </p>
        </div>
      </div>
    </motion.section>
  );
}
