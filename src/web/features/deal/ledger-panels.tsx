import type { AuditRow, ViolationRow } from "@shared/desk-api";
import type { ModelCall } from "@shared/vault-api";
import { LinkBreak, LinkSimple, ListChecks, ShieldWarning, Sparkle } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Hash } from "@/components/ui/hash";
import { StatusPill } from "@/components/ui/status-pill";
import { Tip } from "@/components/ui/tooltip";
import { auditToneClass, routeMeta } from "@/lib/domain";
import { clock, int, ms, shortHash } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Hash-chained audit log: each block shows prev → hash, and the link between blocks is checked here too. */
export function AuditChain({ rows, valid }: { rows: AuditRow[]; valid: boolean }) {
  const sorted = [...rows].sort((a, b) => a.seq - b.seq);
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Audit log</CardTitle>
          <CardDescription>MongoDB · append-only · sha256(prev_hash ‖ entry)</CardDescription>
        </div>
        <StatusPill status={valid ? "ok" : "violation"} label={valid ? "Chain valid" : "Chain broken"} />
      </CardHeader>
      <CardContent>
        {sorted.length === 0 ? (
          <EmptyState icon={ListChecks} title="No audit entries" className="py-8" />
        ) : (
          <ol className="max-h-[520px] overflow-y-auto pr-1">
            {sorted.map((r, i) => {
              const prev = sorted[i - 1];
              const linked = !prev || prev.hash === r.prev_hash;
              return (
                <motion.li key={r.seq} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 20) * 0.02 }}>
                  {i > 0 && (
                    <Tip content={linked ? `prev_hash ${shortHash(r.prev_hash, 10, 6)} = hash of #${prev!.seq}` : "prev_hash does not match the previous block"}>
                      <div className="flex h-5 items-center pl-[22px]">
                        <span className={cn("h-full w-px", linked ? "bg-border" : "bg-red-500")} />
                        {linked ? (
                          <LinkSimple className="-ml-[7px] size-3.5 rotate-90 bg-card text-muted-foreground" />
                        ) : (
                          <LinkBreak className="-ml-[7px] size-3.5 bg-card text-red-600 dark:text-red-400" />
                        )}
                      </div>
                    </Tip>
                  )}
                  <div
                    className={cn(
                      "grid grid-cols-[46px_minmax(0,1fr)_auto] items-start gap-3 rounded-md border px-3 py-2.5",
                      linked ? "border-border bg-muted/20" : "border-red-300 dark:border-red-500/50",
                    )}
                  >
                    <span className="pt-0.5 font-mono text-xs text-muted-foreground">#{String(r.seq).padStart(3, "0")}</span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                        <span className={cn("font-medium", auditToneClass(r.type))}>{r.type}</span>
                        <span className="text-muted-foreground">{clock(r.at)}</span>
                      </div>
                      <p className="mt-1 text-sm leading-snug text-foreground">{r.summary}</p>
                    </div>
                    <div className="flex flex-col items-end gap-0.5 text-[11px] text-muted-foreground">
                      <span className="flex items-center gap-1">
                        prev <Hash value={r.prev_hash} head={6} tail={0} className="text-[11px]" label="prev_hash" />
                      </span>
                      <span className="flex items-center gap-1">
                        hash <Hash value={r.hash} head={6} tail={0} className="text-[11px]" label="hash" />
                      </span>
                    </div>
                  </div>
                </motion.li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

export function ModelCallsPanel({ calls }: { calls: ModelCall[] }) {
  const tokens = calls.reduce((s, c) => s + c.input_tokens + c.output_tokens, 0);
  const route = calls[0]?.route;
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Model calls</CardTitle>
          <CardDescription>
            {calls.length ? (
              <>
                Governed by Coder · {routeMeta(route).label} · <span className="font-mono">{int(tokens)}</span> tokens this deal
              </>
            ) : (
              "Governed by Coder: allowlist, per-deal budgets and audit on every call."
            )}
          </CardDescription>
        </div>
        <Badge variant="muted" className="text-xs">
          <span className="font-mono">{calls.length}</span> calls
        </Badge>
      </CardHeader>
      <CardContent>
        {calls.length === 0 ? (
          <EmptyState
            icon={Sparkle}
            title="No model calls on this deal"
            description="The strategist ran deterministically: either the route is disabled or the gate decided without ranking."
            className="py-8"
          />
        ) : (
          <>
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-[640px] text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/30 text-left">
                    {["Round", "Route", "Model", "In / out tok", "Latency", "Outcome", "Prompt sha256"].map((h) => (
                      <th key={h} className="px-3 py-2 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {calls.map((c, i) => {
                    const meta = routeMeta(c.route);
                    const statusKey = c.outcome === "ok" ? "ok" : c.outcome === "policy_blocked" || c.outcome === "budget_exceeded" ? "waiting" : "violation";
                    return (
                      <tr key={i} className="border-b border-border/60 last:border-b-0">
                        <td className="px-3 py-2.5 font-mono text-muted-foreground">R{c.round_number}</td>
                        <td className="px-3 py-2.5">
                          <Tip content={meta.desc || meta.label}>
                            <span className="text-foreground">{meta.label}</span>
                          </Tip>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-foreground">{c.model}</td>
                        <td className="px-3 py-2.5 font-mono text-muted-foreground tabular-nums">
                          {int(c.input_tokens)} / {int(c.output_tokens)}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-muted-foreground tabular-nums">{ms(c.latency_ms)}</td>
                        <td className="px-3 py-2.5">
                          <Tip content={c.detail ?? c.outcome}>
                            <span className="inline-flex">
                              <StatusPill status={statusKey} label={c.outcome} className="normal-case" />
                            </span>
                          </Tip>
                        </td>
                        <td className="px-3 py-2.5">
                          <Hash value={c.prompt_sha256} head={8} tail={0} label="prompt sha256" />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Prompts carry public context only; the mandate stays in the vault. Only the prompt hash is stored.</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function DealViolations({ rows }: { rows: ViolationRow[] }) {
  if (rows.length === 0) return null;
  return (
    <Card className="border-red-200 dark:border-red-500/30">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Violations</CardTitle>
          <CardDescription>Every refusal on this deal, with the stage that caught it.</CardDescription>
        </div>
        <StatusPill status="violation" label={`${rows.length} blocked`} />
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border rounded-md border border-border">
          {rows.map((v, i) => (
            <li key={i} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 px-4 py-3">
              <ShieldWarning className="mt-0.5 size-4 text-red-600 dark:text-red-400" />
              <div className="min-w-0">
                <p className="font-mono text-sm text-red-700 dark:text-red-400">{v.code}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{v.detail}</p>
              </div>
              <div className="text-right">
                <Badge variant="default">{v.stage === "POLICY_GATE" ? "Policy gate" : "Firewall"}</Badge>
                <p className="mt-1 font-mono text-[11px] text-muted-foreground">{clock(v.at)}</p>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
