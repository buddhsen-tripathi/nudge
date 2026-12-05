import type { BuyerSummary, DealStatus, DealSummary } from "@shared/desk-api";
import type { Tier } from "@shared/catalog";
import type { Mode } from "@shared/envelope";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Handshake, MagnifyingGlass, UsersThree } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { DealStatusPill, EscrowPill, TierPill } from "@/components/domain";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Chip, FilterRow } from "@/components/ui/chip";
import { DataTable, type Column } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { LoadBoundary } from "@/components/ui/load-boundary";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { STATUS_LABEL } from "@/lib/domain";
import { int, pct, relTime, usd } from "@/lib/format";
import { useOverview } from "@/lib/queries";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/deals/")({
  component: DealsPage,
});

const STATUSES: DealStatus[] = ["NEGOTIATING", "AGREED", "CLOSED", "TERMINATED"];
const MODES: Mode[] = ["D2C", "B2B"];
const TIERS: Tier[] = ["A", "B", "C"];

function DealsPage() {
  const overview = useOverview();
  const data = overview.data;
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<DealStatus | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [tier, setTier] = useState<Tier | null>(null);

  const all = data?.deals ?? [];
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...all]
      .filter((d) => {
        if (status && d.status !== status) return false;
        if (mode && d.mode !== mode) return false;
        if (tier && d.tier !== tier) return false;
        if (q && !`${d.deal_id} ${d.listing_title} ${d.buyer_name} ${d.buyer_id}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }, [all, search, status, mode, tier]);

  const columns: Column<DealSummary>[] = [
    {
      key: "deal",
      header: "Deal",
      render: (d) => (
        <div className="min-w-0">
          <div className="truncate text-sm text-foreground">{d.listing_title}</div>
          <div className="font-mono text-xs text-muted-foreground">{d.deal_id}</div>
        </div>
      ),
    },
    {
      key: "buyer",
      header: "Buyer",
      render: (d) => (
        <div className="flex items-center gap-2">
          <TierPill tier={d.tier} />
          <span className="truncate text-sm text-muted-foreground">{d.buyer_name}</span>
        </div>
      ),
    },
    { key: "mode", header: "Mode", render: (d) => <span className="font-mono text-xs">{d.mode}</span> },
    {
      key: "status",
      header: "Status",
      render: (d) => (
        <div>
          <DealStatusPill status={d.status} />
          {d.status === "NEGOTIATING" && (d.quote_expired || d.quote_valid_until) && (
            <p className={cn("mt-1 text-[11px]", d.quote_expired ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
              {d.quote_expired ? "quote expired" : `quote valid ${new Date(d.quote_valid_until!).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`}
            </p>
          )}
        </div>
      ),
    },
    { key: "rounds", header: "Rounds", className: "text-right", render: (d) => <span className="font-mono text-xs tabular-nums">{d.rounds}</span> },
    {
      key: "price",
      header: "Opening → latest",
      render: (d) =>
        d.violation ? (
          <span className="font-mono text-xs text-red-600 dark:text-red-400">{d.violation}</span>
        ) : (
          <span className="font-mono text-xs whitespace-nowrap tabular-nums">
            {usd(d.opening?.unit_price)} → {usd(d.latest?.unit_price)}
            {d.latest && d.latest.bundle_addon_items.length > 0 && <span className="ml-1 text-muted-foreground">+{d.latest.bundle_addon_items.length}</span>}
          </span>
        ),
    },
    {
      key: "gross",
      header: "Gross",
      className: "text-right",
      render: (d) => <span className="font-mono text-xs tabular-nums">{d.status === "TERMINATED" ? "—" : usd(d.gross, { compact: true })}</span>,
    },
    { key: "escrow", header: "Escrow", render: (d) => (d.escrow_state ? <EscrowPill state={d.escrow_state} /> : <span className="text-xs text-muted-foreground">—</span>) },
    { key: "updated", header: "Updated", render: (d) => <span className="text-xs whitespace-nowrap text-muted-foreground">{relTime(d.updated_at)}</span> },
  ];

  return (
    <div className="p-8">
      <PageHeader
        eyebrow="Seller desk"
        title="Deals"
        description="Every negotiation on the desk with its outcome and escrow state. Open a deal for the full round-by-round record."
      />
      <LoadBoundary loading={!data} error={!data ? overview.error : null} onRetry={() => void overview.refetch()} skeleton={<Skeleton className="h-96" />}>
        {data && (
          <div className="space-y-8">
            <div className="space-y-4">
              <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-4">
                <div className="relative w-full max-w-xs">
                  <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search deal, listing or buyer…" className="pl-8" />
                </div>
                <FilterRow label="Status">
                  <Chip active={status === null} onClick={() => setStatus(null)}>All</Chip>
                  {STATUSES.map((s) => (
                    <Chip key={s} active={status === s} onClick={() => setStatus(s)}>
                      {STATUS_LABEL[s]}
                    </Chip>
                  ))}
                </FilterRow>
                <FilterRow label="Mode">
                  <Chip active={mode === null} onClick={() => setMode(null)}>All</Chip>
                  {MODES.map((m) => (
                    <Chip key={m} active={mode === m} onClick={() => setMode(m)}>
                      {m}
                    </Chip>
                  ))}
                </FilterRow>
                <FilterRow label="Tier">
                  <Chip active={tier === null} onClick={() => setTier(null)}>All</Chip>
                  {TIERS.map((t) => (
                    <Chip key={t} active={tier === t} onClick={() => setTier(t)}>
                      Tier {t}
                    </Chip>
                  ))}
                </FilterRow>
              </div>

              <p className="text-xs text-muted-foreground">
                Showing <span className="font-mono text-foreground">{int(rows.length)}</span> of <span className="font-mono text-foreground">{int(all.length)}</span> deals
              </p>

              {rows.length > 0 ? (
                <DataTable
                  columns={columns}
                  data={rows}
                  rowKey={(d) => d.deal_id}
                  onRowClick={(d) => void navigate({ to: "/deals/$dealId", params: { dealId: d.deal_id } })}
                />
              ) : all.length === 0 ? (
                <EmptyState
                  icon={Handshake}
                  title="No deals yet"
                  description={
                    <>
                      Buyer agents open deals with <code className="font-mono text-foreground">POST /api/v1/deals</code> and negotiate with typed envelopes.
                    </>
                  }
                  action={
                    <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/protocol" />}>
                      Read the protocol
                    </Button>
                  }
                />
              ) : (
                <EmptyState icon={Handshake} title="No matching deals" description="No deals match these filters. Try clearing some." />
              )}
            </div>

            <BuyersCard buyers={data.buyers} />
          </div>
        )}
      </LoadBoundary>
    </div>
  );
}

function BuyersCard({ buyers }: { buyers: BuyerSummary[] }) {
  const columns: Column<BuyerSummary>[] = [
    {
      key: "name",
      header: "Buyer agent",
      render: (b) => (
        <div>
          <div className="text-sm text-foreground">{b.name}</div>
          <div className="font-mono text-xs text-muted-foreground">
            {b._id}
            {b.group_name && <span className="ml-1.5 font-sans">· {b.group_name}</span>}
          </div>
        </div>
      ),
    },
    {
      key: "rel",
      header: "With you",
      render: (b) => {
        const r = b.relationship;
        if (!r || r.tenure_months < 1) return <span className="text-xs text-muted-foreground">new</span>;
        const q = r.qoq_units_change;
        return (
          <div className="font-mono text-xs tabular-nums">
            <span>{Math.floor(r.tenure_months)} mo</span>
            {q !== null && (
              <span className={cn("ml-2", q >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400")}>
                {q >= 0 ? "▲" : "▼"} {pct(Math.abs(q))} QoQ
              </span>
            )}
          </div>
        );
      },
    },
    { key: "kind", header: "Kind", render: (b) => <span className="font-mono text-xs text-muted-foreground">{b.kind}</span> },
    { key: "tier", header: "Tier", render: (b) => <TierPill tier={b.underwriting.tier} /> },
    { key: "done", header: "Completed", className: "text-right", render: (b) => <span className="font-mono text-xs tabular-nums">{b.underwriting.stats.completed_deals}</span> },
    { key: "disp", header: "Disputes", className: "text-right", render: (b) => <span className="font-mono text-xs tabular-nums">{b.underwriting.stats.disputes}</span> },
    { key: "cb", header: "Chargebacks", className: "text-right", render: (b) => <span className="font-mono text-xs tabular-nums">{b.underwriting.stats.chargebacks}</span> },
    { key: "late", header: "Late", className: "text-right", render: (b) => <span className="font-mono text-xs tabular-nums">{pct(b.underwriting.late_rate)}</span> },
    {
      key: "reasons",
      header: "Underwriting",
      className: "max-w-md",
      render: (b) => <span className="line-clamp-2 text-xs text-muted-foreground">{b.underwriting.reasons.join(" · ")}</span>,
    },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Buyers</CardTitle>
        <CardDescription>
          The buyer registry, underwritten from the MongoDB reputation graph before round 1. Tenure and quarter-over-quarter volume are group-wide. The vault may escalate a tier, never relax it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {buyers.length > 0 ? (
          <DataTable columns={columns} data={buyers} rowKey={(b) => b._id} />
        ) : (
          <EmptyState icon={UsersThree} title="No buyers registered" description="Buyer agents are registered with an API key in the desk database." />
        )}
      </CardContent>
    </Card>
  );
}
