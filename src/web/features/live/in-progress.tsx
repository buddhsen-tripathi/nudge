import type { DealSummary, EscrowView } from "@shared/desk-api";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, CircleNotch, Handshake } from "@phosphor-icons/react";
import { DealStatusPill, EscrowPill, TierPill } from "@/components/domain";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { ESCROW_LABEL } from "@/lib/domain";
import { relTime, usd } from "@/lib/format";
import { useAdvanceEscrow } from "@/lib/queries";
import { Link } from "@tanstack/react-router";

type Row = { kind: "deal"; deal: DealSummary } | { kind: "escrow"; escrow: EscrowView; deal: DealSummary | undefined };

export function InProgress({ deals, escrows }: { deals: DealSummary[]; escrows: EscrowView[] }) {
  const navigate = useNavigate();
  const advance = useAdvanceEscrow();
  const byId = new Map(deals.map((d) => [d.deal_id, d]));
  const rows: Row[] = [
    ...deals.filter((d) => d.status === "NEGOTIATING").map((deal) => ({ kind: "deal" as const, deal })),
    ...escrows.map((escrow) => ({ kind: "escrow" as const, escrow, deal: byId.get(escrow.deal_id) })),
  ];

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Handshake}
        title="No live negotiations"
        description={
          <>
            Buyer agents open deals with <code className="font-mono text-foreground">POST /api/v1/deals</code>. Negotiations and escrows that need a step show up here.
          </>
        }
        action={
          <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/protocol" />}>
            Read the protocol
          </Button>
        }
      />
    );
  }

  const columns: Column<Row>[] = [
    {
      key: "deal",
      header: "Deal",
      render: (r) => {
        const d = r.deal;
        const id = r.kind === "deal" ? r.deal.deal_id : r.escrow.deal_id;
        return (
          <div className="min-w-0">
            <div className="truncate text-sm text-foreground">{d?.listing_title ?? "—"}</div>
            <div className="font-mono text-xs text-muted-foreground">{id}</div>
          </div>
        );
      },
    },
    {
      key: "buyer",
      header: "Buyer",
      render: (r) =>
        r.deal ? (
          <div className="flex items-center gap-2">
            <TierPill tier={r.deal.tier} />
            <span className="truncate text-sm text-muted-foreground">{r.deal.buyer_name}</span>
          </div>
        ) : (
          "—"
        ),
    },
    { key: "mode", header: "Mode", render: (r) => <span className="font-mono text-xs">{r.kind === "deal" ? r.deal.mode : r.escrow.mode}</span> },
    {
      key: "stage",
      header: "Stage",
      render: (r) => (r.kind === "deal" ? <DealStatusPill status={r.deal.status} /> : <EscrowPill state={r.escrow.state} />),
    },
    {
      key: "detail",
      header: "Detail",
      render: (r) =>
        r.kind === "deal" ? (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            round {r.deal.rounds} · {usd(r.deal.opening?.unit_price)} → {usd(r.deal.latest?.unit_price)}
          </span>
        ) : (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            locked {usd(r.escrow.locked)} / {usd(r.escrow.required_lock)}
            {r.escrow.next ? ` · next: ${ESCROW_LABEL[r.escrow.next].toLowerCase()}` : ""}
          </span>
        ),
    },
    {
      key: "updated",
      header: "Updated",
      render: (r) => {
        const at = r.kind === "deal" ? r.deal.updated_at : (r.escrow.history.at(-1)?.at ?? r.deal?.updated_at);
        return <span className="text-xs whitespace-nowrap text-muted-foreground">{relTime(at)}</span>;
      },
    },
    {
      key: "action",
      header: "",
      className: "text-right",
      render: (r) =>
        r.kind === "escrow" && r.escrow.next ? (
          <Button
            size="xs"
            variant="outline"
            disabled={advance.isPending}
            onClick={(e) => {
              e.stopPropagation();
              advance.mutate(r.escrow.deal_id);
            }}
          >
            {advance.isPending && advance.variables === r.escrow.deal_id ? <CircleNotch className="h-3.5 w-3.5 animate-spin" /> : null}
            Advance
          </Button>
        ) : (
          <ArrowRight className="ml-auto h-4 w-4 text-muted-foreground" />
        ),
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      rowKey={(r) => `${r.kind}-${r.kind === "deal" ? r.deal.deal_id : r.escrow.deal_id}`}
      onRowClick={(r) => void navigate({ to: "/deals/$dealId", params: { dealId: r.kind === "deal" ? r.deal.deal_id : r.escrow.deal_id } })}
    />
  );
}
