import { createFileRoute } from "@tanstack/react-router";
import { ChartLineUp, Gauge, Handshake, Seal, ShieldWarning } from "@phosphor-icons/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { KpiCard } from "@/components/ui/kpi-card";
import { LoadBoundary } from "@/components/ui/load-boundary";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { ActivityLog } from "@/features/live/activity-log";
import { InProgress } from "@/features/live/in-progress";
import { SystemSignals } from "@/features/live/system-signals";
import { int, ms, usd } from "@/lib/format";
import { useOverview } from "@/lib/queries";

export const Route = createFileRoute("/")({
  component: LivePage,
});

function LivePage() {
  const overview = useOverview();
  const data = overview.data;
  const active = data?.deals.filter((d) => d.status === "NEGOTIATING").length ?? 0;
  const waiting = data?.open_escrows.length ?? 0;

  return (
    <div className="p-8">
      <PageHeader
        eyebrow={`Seller desk · ${data?.seller_id ?? "…"}`}
        title="Live"
        description="What the desk is doing right now: negotiations in flight, escrows waiting on a step, and the audit stream. Refreshes every 3 seconds."
        actions={data ? <StatusPill status={data.vault.reachable && data.database.ok ? "online" : "down"} label={data.vault.reachable && data.database.ok ? "All systems online" : "Degraded"} /> : undefined}
      />

      <LoadBoundary
        loading={!data}
        error={!data ? overview.error : null}
        onRetry={() => void overview.refetch()}
        skeleton={
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-28" />
              ))}
            </div>
            <Skeleton className="h-64" />
          </div>
        }
      >
        {data && (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
              <KpiCard label="Active negotiations" value={int(active)} hint={`${int(data.totals.deals)} deals total`} icon={Handshake} />
              <KpiCard label="Agreements signed" value={int(data.totals.agreed)} hint="Ed25519, signed in the vault" icon={Seal} />
              <KpiCard label="Gross agreed" value={usd(data.totals.gross_agreed, { whole: true })} hint="Escrow-backed" icon={ChartLineUp} />
              <KpiCard label="Violations blocked" value={int(data.totals.violations_blocked)} hint="Firewall and policy gate" icon={ShieldWarning} />
              <KpiCard label="Policy gate · avg" value={data.totals.deals ? ms(data.totals.avg_gate_latency_ms) : "—"} hint="Deterministic, budget 100ms" icon={Gauge} />
            </div>

            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 space-y-0">
                <div className="space-y-1.5">
                  <CardTitle className="text-base">In progress</CardTitle>
                  <CardDescription>Negotiations in flight and escrows waiting on their next step.</CardDescription>
                </div>
                <div className="flex gap-2">
                  <StatusPill status="negotiating" label={`${active} negotiating`} />
                  <StatusPill status="policy_verified" label={`${waiting} escrow${waiting === 1 ? "" : "s"} waiting`} />
                </div>
              </CardHeader>
              <CardContent>
                <InProgress deals={data.deals} escrows={data.open_escrows} />
              </CardContent>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader>
                <CardTitle className="text-base">Activity</CardTitle>
                <CardDescription>System signals and the hash-chained audit stream across every deal, newest first.</CardDescription>
              </CardHeader>
              <CardContent className="grid min-h-0 gap-6 lg:grid-cols-5">
                <div className="lg:col-span-2">
                  <SystemSignals data={data} />
                </div>
                <div className="flex max-h-[34rem] min-h-[20rem] flex-col overflow-hidden rounded-lg border border-border lg:col-span-3">
                  <ActivityLog rows={data.activity} />
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </LoadBoundary>
    </div>
  );
}
