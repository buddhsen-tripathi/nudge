import { TIER_REQUIREMENTS } from "@shared/catalog";
import type { DealDetail } from "@shared/desk-api";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, ChatsCircle, MagnifyingGlass } from "@phosphor-icons/react";
import { useCallback, type ReactNode } from "react";
import { DealStatusPill, TierPill } from "@/components/domain";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Hash } from "@/components/ui/hash";
import { DeskError } from "@/components/ui/load-boundary";
import { PageHeader } from "@/components/ui/page-header";
import { SignalGroup, SignalRow } from "@/components/ui/signal";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { AgreementCard } from "@/features/deal/agreement-card";
import { BlockedBanner } from "@/features/deal/blocked-banner";
import { ConvergenceChart } from "@/features/deal/convergence-chart";
import { EscrowPanel } from "@/features/deal/escrow-panel";
import { AuditChain, DealViolations, ModelCallsPanel } from "@/features/deal/ledger-panels";
import { NegotiationTimeline } from "@/features/deal/negotiation-timeline";
import { grossOf } from "@/features/deal/util";
import { ApiError } from "@/lib/api";
import { pct, relTime, usd } from "@/lib/format";
import { useDeal, useOverview } from "@/lib/queries";

export const Route = createFileRoute("/deals/$dealId")({
  component: DealRoom,
});

function DealRoom() {
  const { dealId } = Route.useParams();
  const deal = useDeal(dealId);
  const overview = useOverview();
  const listings = overview.data?.listings;
  const d = deal.data;

  const titleOf = useCallback(
    (id: string) => listings?.find((l) => l._id === id)?.title ?? (d?.listing._id === id ? d.listing.title : id.replace(/^lst_/, "").replaceAll("_", " ")),
    [listings, d],
  );

  if (deal.isError && !d) {
    const notFound = deal.error instanceof ApiError && deal.error.status === 404;
    return (
      <div className="p-8">
        <BackLink />
        <div className="mt-8">
          {notFound ? (
            <EmptyState
              icon={MagnifyingGlass}
              title="Deal not found"
              description={
                <>
                  No deal with id <code className="font-mono text-foreground">{dealId}</code> exists on this desk.
                </>
              }
              action={
                <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/deals" />}>
                  All deals
                </Button>
              }
            />
          ) : (
            <DeskError error={deal.error} onRetry={() => void deal.refetch()} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="p-8">
      <BackLink />
      {!d ? (
        <LoadingRoom />
      ) : (
        <div className="mt-4">
          <DealHeader d={d} />
          <div className="space-y-6">
            {d.deal.status === "TERMINATED" && <BlockedBanner detail={d} />}
            <Figures d={d} />

            <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
              <div className="min-w-0 space-y-6">
                <Card>
                  <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
                    <div className="space-y-1.5">
                      <CardTitle className="text-base">Negotiation</CardTitle>
                      <CardDescription>
                        <span className="font-mono">{d.rounds.length}</span> round{d.rounds.length === 1 ? "" : "s"} · typed nudge/1 envelopes · seller decisions audited in the vault
                      </CardDescription>
                    </div>
                    {d.deal.status === "NEGOTIATING" && <StatusPill status="negotiating" label="Live" />}
                  </CardHeader>
                  <CardContent className="space-y-6">
                    {d.rounds.some((r) => r.decision) && d.rounds.length > 1 && (
                      <div className="rounded-md border border-border p-4">
                        <p className="mb-3 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Utility convergence</p>
                        <ConvergenceChart rounds={d.rounds} />
                      </div>
                    )}
                    {d.rounds.length === 0 ? (
                      <EmptyState icon={ChatsCircle} title="Waiting for the first envelope" description="The deal is open. The buyer agent hasn’t sent its first offer yet." className="py-10" />
                    ) : (
                      <NegotiationTimeline rounds={d.rounds} mode={d.deal.mode} titleOf={titleOf} />
                    )}
                  </CardContent>
                </Card>
                <DealViolations rows={d.violations} />
                <ModelCallsPanel calls={d.model_calls} />
                <AuditChain rows={d.audit} valid={d.audit_chain_valid} />
              </div>

              <aside className="space-y-6 xl:sticky xl:top-6 xl:self-start">
                <EscrowPanel dealId={d.deal.deal_id} escrow={d.escrow} />
                <AgreementCard
                  agreement={d.agreement}
                  deskVerified={d.agreement_verified}
                  vaultKey={overview.data?.vault.reachable ? overview.data.vault.public_key : null}
                  titleOf={titleOf}
                />
                <UnderwritingCard d={d} />
                <ListingCard d={d} />
              </aside>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/deals" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground">
      <ArrowLeft className="size-3.5" /> Deals
    </Link>
  );
}

function DealHeader({ d }: { d: DealDetail }) {
  const s = d.deal;
  return (
    <PageHeader
      eyebrow={`Deal room · ${s.mode}`}
      title={
        <>
          {s.listing_title} <span className="text-muted-foreground">×</span> {s.buyer_name}
        </>
      }
      description={
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          Updated {relTime(s.updated_at)} · <Hash value={s.deal_id} head={18} tail={0} label="deal_id" className="text-xs" />
        </span>
      }
      actions={
        <>
          <TierPill tier={s.tier} />
          <DealStatusPill status={s.status} />
        </>
      }
    />
  );
}

function Figures({ d }: { d: DealDetail }) {
  const s = d.deal;
  const list = d.listing.list_price;
  const open = s.opening?.unit_price ?? null;
  const latest = s.latest?.unit_price ?? null;
  const agreedTerms = d.agreement?.agreement.terms ?? s.latest;
  const terminated = s.status === "TERMINATED";
  const gross = terminated ? null : (s.gross ?? (agreedTerms ? grossOf(agreedTerms) : null));
  const addons = agreedTerms?.bundle_addon_items.length ?? 0;
  return (
    <Card>
      <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 [&>*]:border-border max-lg:[&>*]:border-b lg:divide-x lg:divide-border">
        <Fig k="List price" v={usd(list)} />
        <Fig k="Buyer opened" v={usd(open)} sub={open ? `${pct(1 - open / list)} under list` : undefined} />
        <Fig
          k={s.status === "AGREED" || s.status === "CLOSED" ? "Agreed unit" : terminated ? "Last ask" : "Latest unit"}
          v={usd(latest)}
          sub={latest ? `${pct(latest / list)} of list` : undefined}
        />
        <Fig k="Basket" v={agreedTerms ? `${1 + addons} item${addons ? "s" : ""}` : "—"} sub={addons ? "Bundle nudge" : agreedTerms ? `Qty ${agreedTerms.quantity}` : undefined} />
        <Fig k="Gross" v={usd(gross)} sub={terminated ? "Nothing agreed" : undefined} />
        <Fig k="Rounds" v={String(s.rounds)} sub={`Tier ${s.tier}`} />
      </dl>
    </Card>
  );
}

function Fig({ k, v, sub }: { k: string; v: ReactNode; sub?: string }) {
  return (
    <div className="px-5 py-4">
      <dt className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">{k}</dt>
      <dd className="mt-2 font-mono text-xl leading-none font-semibold tracking-tight text-foreground tabular-nums">{v}</dd>
      {sub && <p className="mt-1.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function UnderwritingCard({ d }: { d: DealDetail }) {
  const u = d.underwriting;
  const req = TIER_REQUIREMENTS[d.deal.tier];
  const escalated = d.deal.tier !== u.tier;
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Underwriting</CardTitle>
          <CardDescription>Desk gate before round 1. The vault may only escalate.</CardDescription>
        </div>
        <TierPill tier={d.deal.tier} escalated={escalated} />
      </CardHeader>
      <CardContent className="space-y-3">
        <div>
          <p className="text-sm text-foreground">
            {req.label}
            {escalated && <span className="text-red-600 dark:text-red-400"> · escalated from {u.tier}</span>}
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
            {u.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
        <SignalGroup title="Tier requirements">
          <SignalRow label="Min upfront" value={pct(req.min_upfront_pct)} />
          <SignalRow label="Max net days" value={req.max_net_days} />
          <SignalRow label="Escrow" value={req.escrow.replace("_", " ").toLowerCase()} />
          <SignalRow label="Dispute / return / late" value={`${pct(u.dispute_rate)} / ${pct(u.return_rate)} / ${pct(u.late_rate)}`} />
        </SignalGroup>
      </CardContent>
    </Card>
  );
}

function ListingCard({ d }: { d: DealDetail }) {
  const l = d.listing;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Listing</CardTitle>
        <CardDescription>
          Public catalogue entry · <span className="font-mono">{l.sku}</span> · {l.category}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <SignalGroup title="Public terms">
          <SignalRow label="List price" value={usd(l.list_price)} />
          {l.rate_card.length > 1 && <SignalRow label="Rate card" value={l.rate_card.map((t) => `${t.min_qty}+ ${usd(t.unit_price, { whole: true })}`).join(" · ")} />}
          <SignalRow label="Inventory" value={l.inventory.toLocaleString("en-US")} />
          <SignalRow label="Offer band" value={`${pct(l.offer_band.min_pct)}–${pct(l.offer_band.max_pct)}`} />
          <SignalRow label="Rails" value={l.accepted_rails.map((r) => r.split("_").pop()!.toLowerCase()).join(", ")} />
        </SignalGroup>
        <p className="text-xs text-muted-foreground">The floor isn’t on this card. It lives only on the vault’s private disk.</p>
      </CardContent>
    </Card>
  );
}

function LoadingRoom() {
  return (
    <div className="mt-6 space-y-6">
      <Skeleton className="h-5 w-64" />
      <Skeleton className="h-10 w-2/3" />
      <Skeleton className="h-24" />
      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <Skeleton className="h-[520px]" />
        <Skeleton className="h-[520px]" />
      </div>
    </div>
  );
}
