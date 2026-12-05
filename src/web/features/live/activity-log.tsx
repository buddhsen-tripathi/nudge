import type { ActivityRow } from "@shared/desk-api";
import { Link } from "@tanstack/react-router";
import { Terminal } from "@phosphor-icons/react";
import { auditToneClass } from "@/lib/domain";
import { clock } from "@/lib/format";
import { cn } from "@/lib/utils";

/** ab1 EventLog, fed by overview.activity (latest audit-chain records across deals, newest first). */
export function ActivityLog({ rows, className }: { rows: ActivityRow[]; className?: string }) {
  return (
    <div className={cn("flex h-full flex-col", className)}>
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="text-xs font-medium tracking-wider text-muted-foreground uppercase">Audit stream</span>
        <span className="ml-auto font-mono text-[11px] text-muted-foreground/70">{rows.length} events</span>
      </div>
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
        {rows.length === 0 ? (
          <p className="font-mono text-xs text-muted-foreground/60">
            No activity yet. Audit-chain records appear here as soon as a buyer agent opens a deal.
          </p>
        ) : (
          <div className="space-y-0.5">
            {rows.map((r) => (
              <Link
                key={`${r.deal_id}-${r.seq}`}
                to="/deals/$dealId"
                params={{ dealId: r.deal_id }}
                className={cn("group block font-mono text-xs leading-relaxed break-words whitespace-pre-wrap hover:underline", auditToneClass(r.type))}
                title={`hash ${r.hash}`}
              >
                <span className="text-muted-foreground/70">{clock(r.at)}</span> <span className="text-muted-foreground/70">{r.deal_id.slice(0, 13)}</span>{" "}
                <span className="font-medium">#{String(r.seq).padStart(3, "0")} {r.type}</span> {r.summary}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
