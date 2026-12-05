import type { Listing } from "@shared/catalog";
import type { RoundRow } from "@shared/desk-api";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowCounterClockwise, CircleNotch, Flask, Play, Sparkle, UploadSimple } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CodeChip, TierPill } from "@/components/domain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SectionLabel, Stat } from "@/components/ui/signal";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { StatusPill } from "@/components/ui/status-pill";
import { ConvergenceChart } from "@/features/deal/convergence-chart";
import { NegotiationTimeline } from "@/features/deal/negotiation-timeline";
import { Knob } from "@/features/vault/knob";
import { allKnobs, buildPatch, changedKnobs, knobValue, type KnobDef } from "@/features/vault/knobs";
import { errorMessage, type LiquidityMode, type SellerMandate, type SimPersona, type SimulationInput, type SimulationResult } from "@/lib/api";
import { pct, usd } from "@/lib/format";
import { useMandate, useOverview, usePatchMandate, useSimulate, useVaultInfo, useVaultUrl } from "@/lib/queries";
import { cn } from "@/lib/utils";

export interface SimSearch {
  /** Staged knob values handed over from the Vault page, by knob id. */
  knobs?: Record<string, number>;
}

export const Route = createFileRoute("/simulate")({
  validateSearch: (s: Record<string, unknown>): SimSearch => {
    const k = s.knobs;
    if (!k || typeof k !== "object") return {};
    const knobs = Object.fromEntries(Object.entries(k as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === "number"));
    return Object.keys(knobs).length ? { knobs } : {};
  },
  component: SimulatePage,
});

const PERSONAS: Array<{ id: SimPersona; buyer: string; line: string; quantity: number; commitment: number; index: boolean }> = [
  { id: "frame_12m", buyer: "Acme Automation", line: "12-month frame · 250 units · Net-30", quantity: 250, commitment: 12, index: true },
  { id: "acme_spot", buyer: "Acme Robotics", line: "Spot order · 120 units · asks Net-45", quantity: 120, commitment: 0, index: false },
  { id: "volt_credit", buyer: "Volt Resale", line: "60 units on open credit · thin history", quantity: 60, commitment: 0, index: false },
];

/** Seller knobs worth sweeping in a B2B what-if. The rest stay as written in the vault. */
const SIM_KNOBS = [
  "target_utility",
  "min_margin_pct",
  "b2b.capital_rate_annual",
  "b2b.max_early_pay_discount_pct",
  "b2b.tenure_risk_z",
  "b2b.index_band_pct",
  "b2b.loyalty_discount_max",
  "b2b.scarcity_premium_max",
];

function SimulatePage() {
  const { url } = useVaultUrl();
  const mandate = useMandate(url);
  const m = mandate.data;
  return (
    <div className="p-8">
      <PageHeader
        eyebrow="What-if · nothing is saved"
        title="Simulate"
        description="Replay a procurement agent against your live mandate and market feeds, then bend the scenario: a price shock, a booked-up quarter, a group near its credit line, different settings. Runs inside the vault; no deal, ledger entry or memory is written."
      />
      {mandate.isError ? (
        <Card>
          <CardContent className="pt-6">
            <EmptyState
              icon={Flask}
              title="Vault unreachable"
              description={`${errorMessage(mandate.error)}. Simulations run inside the seller vault; start it with pnpm vault.`}
              action={
                <Button variant="outline" size="sm" nativeButton={false} render={<Link to="/vault" />}>
                  Open Vault
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : !m ? (
        <div className="grid gap-6 xl:grid-cols-[380px_minmax(0,1fr)]">
          <Skeleton className="h-[640px]" />
          <Skeleton className="h-[640px]" />
        </div>
      ) : (
        <Workbench url={url} mandate={m} />
      )}
    </div>
  );
}

function Workbench({ url, mandate }: { url: string; mandate: SellerMandate }) {
  const search = Route.useSearch();
  const info = useVaultInfo(url);
  const overview = useOverview();
  const sim = useSimulate(url);
  const patch = usePatchMandate(url);
  const titleOf = (id: string) => overview.data?.listings.find((l) => l._id === id)?.title ?? id;

  const [persona, setPersona] = useState<SimPersona>("frame_12m");
  const p = PERSONAS.find((x) => x.id === persona)!;
  const [history, setHistory] = useState<"verified" | "none">("verified");
  const [quantity, setQuantity] = useState(p.quantity);
  const [commitment, setCommitment] = useState(p.commitment);
  const [acceptsIndex, setAcceptsIndex] = useState(p.index);
  const [shock, setShock] = useState(0);
  const [capacityUsed, setCapacityUsed] = useState(0);
  const [openCredit, setOpenCredit] = useState(0);
  const [mode, setMode] = useState<LiquidityMode>(mandate.b2b.liquidity_mode);
  const [overrides, setOverrides] = useState<Record<string, number>>(search.knobs ?? {});
  const [strategist, setStrategist] = useState<"deterministic" | "llm">("deterministic");
  const [result, setResult] = useState<SimulationResult | null>(null);

  const pickPersona = (id: SimPersona) => {
    const next = PERSONAS.find((x) => x.id === id)!;
    setPersona(id);
    setQuantity(next.quantity);
    setCommitment(next.commitment);
    setAcceptsIndex(next.index);
  };

  const knobs = allKnobs(mandate, titleOf);
  const shown = [...SIM_KNOBS, ...Object.keys(overrides).filter((id) => !SIM_KNOBS.includes(id))].map((id) => knobs.find((k) => k.id === id)).filter((k): k is KnobDef => !!k);
  const changed = changedKnobs(mandate, overrides, knobs);
  const settingsPatch = useMemo(() => {
    const p = buildPatch(mandate, Object.fromEntries(changed.map((k) => [k.id, overrides[k.id]!])));
    if (mode !== mandate.b2b.liquidity_mode) p.b2b = { ...p.b2b, liquidity_mode: mode };
    return Object.keys(p).length ? p : null;
  }, [changed, overrides, mode, mandate]);
  const settingsChanged = changed.length + (mode !== mandate.b2b.liquidity_mode ? 1 : 0);
  const creditLimit = overrides["b2b.group_credit_limit"] ?? mandate.b2b.group_credit_limit;

  const input: SimulationInput = {
    persona,
    history,
    buyer: { quantity, commitment_months: commitment, accepts_index_clause: acceptsIndex },
    scenario: { ...(settingsPatch ? { mandate: settingsPatch } : {}), input_shock_pct: shock, capacity_used_pct: capacityUsed, group_open_credit: openCredit },
    strategist,
  };
  const key = JSON.stringify(input) + mandate.version;

  // Deterministic runs take milliseconds: re-run as the scenario changes. LLM runs are on demand.
  const run = () => sim.mutate(input, { onSuccess: setResult });
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    if (strategist !== "deterministic" || lastKey.current === key) return;
    const t = setTimeout(() => {
      lastKey.current = key;
      run();
    }, 220);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, strategist]);

  const resetScenario = () => {
    pickPersona(persona);
    setHistory("verified");
    setShock(0);
    setCapacityUsed(0);
    setOpenCredit(0);
    setMode(mandate.b2b.liquidity_mode);
    setOverrides({});
  };
  const llmAvailable = info.data ? info.data.model_route !== "disabled" : false;

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[380px_minmax(0,1fr)]">
      {/* ---------------- scenario ---------------- */}
      <div className="space-y-4 xl:sticky xl:top-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Buyer agent</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              {PERSONAS.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => pickPersona(x.id)}
                  className={cn(
                    "w-full rounded-md border px-3 py-2 text-left transition-colors",
                    persona === x.id ? "border-foreground/40 bg-muted/60" : "border-border hover:bg-muted/30",
                  )}
                >
                  <p className="text-sm font-medium text-foreground">{x.buyer}</p>
                  <p className="text-xs text-muted-foreground">{x.line}</p>
                </button>
              ))}
            </div>
            <Segment label="History" value={history} onChange={setHistory} options={[["verified", "Verified orders"], ["none", "First deal"]]} />
            <Field label="Quantity" value={`${quantity} units`}>
              <Slider min={10} max={1500} step={10} value={[quantity]} onValueChange={(v) => setQuantity(first(v, quantity))} />
            </Field>
            <Field label="Fixed-price term" value={commitment ? `${commitment} months` : "spot"}>
              <Slider min={0} max={24} step={3} value={[commitment]} onValueChange={(v) => setCommitment(first(v, commitment))} />
            </Field>
            <Segment label="Index clause" value={acceptsIndex ? "yes" : "no"} onChange={(v) => setAcceptsIndex(v === "yes")} options={[["yes", "Would accept"], ["no", "Fixed only"]]} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Market &amp; network</CardTitle>
            <CardDescription>Applied on top of today’s feeds and bookings, for this run only.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="Input price shock" value={`${shock > 0 ? "+" : ""}${pct(shock)}`} tone={shock > 0 ? "warn" : shock < 0 ? "good" : undefined}>
              <Slider min={-0.3} max={0.5} step={0.05} value={[shock]} onValueChange={(v) => setShock(round2(first(v, shock)))} />
            </Field>
            <Field label="Quarter already booked" value={pct(capacityUsed)} tone={capacityUsed >= 0.75 ? "warn" : undefined}>
              <Slider min={0} max={1.1} step={0.05} value={[capacityUsed]} onValueChange={(v) => setCapacityUsed(round2(first(v, capacityUsed)))} />
            </Field>
            <Field label="Group open credit" value={`${openCredit ? usd(openCredit, { compact: true }) : "$0"} of ${usd(creditLimit, { compact: true })}`} tone={openCredit >= creditLimit ? "warn" : undefined}>
              <Slider min={0} max={Math.round(creditLimit * 1.25)} step={10_000_00} value={[openCredit]} onValueChange={(v) => setOpenCredit(first(v, openCredit))} />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              Seller settings
              {settingsChanged > 0 && <Badge variant="muted">{settingsChanged} what-if</Badge>}
            </CardTitle>
            <CardDescription>Starts from mandate v{mandate.version}. Changes here only affect the simulation until you save them.</CardDescription>
          </CardHeader>
          <CardContent>
            <Segment label="Liquidity" value={mode} onChange={setMode} options={[["CASH_RICH", "Cash-Rich"], ["RUNWAY", "Runway"]]} />
            <div className="mt-2 divide-y divide-border">
              {shown.map((k) => (
                <Knob key={k.id} dense k={k} value={overrides[k.id] ?? knobValue(mandate, k)} original={knobValue(mandate, k)} onChange={(v) => setOverrides((o) => ({ ...o, [k.id]: v }))} />
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-2 border-t border-border pt-3">
              <Button variant="ghost" size="sm" onClick={resetScenario}>
                <ArrowCounterClockwise /> Reset scenario
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                disabled={!settingsPatch || patch.isPending}
                onClick={() => settingsPatch && patch.mutate(settingsPatch, { onSuccess: () => setOverrides({}) })}
              >
                {patch.isPending ? <CircleNotch className="animate-spin" /> : <UploadSimple />}
                Save settings to vault
              </Button>
            </div>
          </CardContent>
        </Card>

        <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
          <span className="text-xs text-muted-foreground">Strategist</span>
          <Chip active={strategist === "deterministic"} onClick={() => setStrategist("deterministic")}>
            Deterministic · live
          </Chip>
          <Chip active={strategist === "llm"} onClick={() => llmAvailable && setStrategist("llm")}>
            <span className={cn(!llmAvailable && "opacity-50")}>LLM</span>
          </Chip>
          {strategist === "llm" && (
            <Button size="sm" className="ml-auto" onClick={run} disabled={sim.isPending}>
              {sim.isPending ? <CircleNotch className="animate-spin" /> : <Play />} Run
            </Button>
          )}
        </div>
      </div>

      {/* ---------------- result ---------------- */}
      <div className="min-w-0 space-y-6">
        {sim.isError && !result ? (
          <Card>
            <CardContent className="pt-6">
              <EmptyState icon={Flask} title="Simulation failed" description={errorMessage(sim.error)} />
            </CardContent>
          </Card>
        ) : !result ? (
          <Skeleton className="h-[220px]" />
        ) : (
          <Result
            r={result}
            mandate={mandate}
            listing={overview.data?.listings.find((l) => l._id === result.listing_id)}
            pending={sim.isPending}
            error={sim.isError ? errorMessage(sim.error) : null}
            titleOf={titleOf}
          />
        )}
      </div>
    </div>
  );
}

function Result({
  r,
  mandate,
  listing,
  pending,
  error,
  titleOf,
}: {
  r: SimulationResult;
  mandate: SellerMandate;
  listing: Listing | undefined;
  pending: boolean;
  error: string | null;
  titleOf: (id: string) => string;
}) {
  const rounds: RoundRow[] = r.rounds.map((x) => ({
    round_number: x.round,
    inbound: x.buyer,
    rejected_payload_sha256: null,
    outbound: x.seller,
    decision: x.decision,
    latency_ms: x.decision.gate_latency_ms,
    at: x.buyer.issued_at,
  }));
  const agreed = r.outcome === "AGREED" && r.final_terms;
  const t = r.final_terms ?? [...r.rounds].reverse().find((x) => x.seller?.terms)?.seller?.terms ?? null;
  const last = r.rounds.at(-1)?.decision;
  const sticker = stickerFor(listing, t?.quantity ?? 0);
  const econ = r.economics;
  const lastSeller = [...r.rounds].reverse().find((x) => x.seller?.rationale_code)?.seller;

  return (
    <>
      <Card className={cn("relative overflow-hidden transition-opacity", pending && "opacity-70")}>
        <CardContent className="space-y-5 pt-6">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={agreed ? "agreed" : r.outcome === "NEGOTIATING" ? "negotiating" : "violation"} label={agreed ? "Agreed" : r.outcome === "NEGOTIATING" ? "Open" : "No deal"} />
            <span className="text-sm text-muted-foreground">
              {r.rounds.length} round{r.rounds.length === 1 ? "" : "s"} · {titleOf(r.listing_id)}
            </span>
            <span className="ml-auto flex items-center gap-2">
              <TierPill tier={r.tier as "A" | "B" | "C"} />
              {last?.liquidity_mode && <Badge variant="muted">{last.liquidity_mode.replace("_", "-")}</Badge>}
              {pending && <CircleNotch className="size-4 animate-spin text-muted-foreground" />}
            </span>
          </div>

          {t ? (
            <div>
              <p className="font-mono text-2xl font-semibold tracking-tight tabular-nums">
                {usd(t.unit_price)} <span className="text-base font-normal text-muted-foreground">× {t.quantity}</span>
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {agreed ? "Signed at" : "Seller’s last offer:"} {termsLine(t)}
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No terms on the table.</p>
          )}
          {!agreed && lastSeller && (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              Seller’s last move <CodeChip code={lastSeller.rationale_code} /> · the buyer agent walked when its budget couldn’t meet it.
            </p>
          )}

          <div className="grid grid-cols-2 gap-4 border-t border-border pt-4 md:grid-cols-4">
            <Stat label="vs list price" value={t && sticker ? `${t.unit_price >= sticker ? "+" : "−"}${pct(Math.abs(t.unit_price / sticker - 1), 1)}` : "—"} hint={sticker ? `list ${usd(sticker)}` : undefined} />
            <Stat label="Seller U" value={last?.outbound_utility?.total.toFixed(3) ?? last?.inbound_utility?.toFixed(3) ?? "—"} hint={last ? `target ${last.base_target.toFixed(2)}` : undefined} />
            <Stat
              label="Unit cost"
              value={econ ? usd(econ.unit_cost) : "—"}
              hint={econ && econ.unit_cost !== econ.baseline_unit_cost ? `today ${usd(econ.baseline_unit_cost)}` : "today’s market"}
            />
            <Stat label="Floor" value={econ ? usd(econ.floor) : "—"} hint={econ && econ.floor !== econ.baseline_floor ? `today ${usd(econ.baseline_floor)}` : `margin ≥ ${pct(mandate.min_margin_pct)}`} />
          </div>

          <ContextStrip r={r} />
          {error && <p className="text-xs text-red-600 dark:text-red-400">Last run failed: {error}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Convergence</CardTitle>
          <CardDescription>Seller utility per round against the target, with the buyer’s asks climbing toward it.</CardDescription>
        </CardHeader>
        <CardContent>
          <ConvergenceChart rounds={rounds} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Rounds</CardTitle>
          <CardDescription>
            The same engine, gate and strategist as live deals{r.model_calls ? ` · ${r.model_calls} model call${r.model_calls === 1 ? "" : "s"}` : ""} · {r.elapsed_ms}ms. Agreements are signed with a throwaway key.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AnimatePresence mode="wait">
            <motion.div key={r.rounds.map((x) => x.seller?.envelope_id ?? x.round).join()} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
              <NegotiationTimeline rounds={rounds} mode="B2B" titleOf={titleOf} />
            </motion.div>
          </AnimatePresence>
        </CardContent>
      </Card>
    </>
  );
}

/** Tenure, market and network signals the vault used, from the last decision. */
function ContextStrip({ r }: { r: SimulationResult }) {
  const d = [...r.rounds].reverse().find((x) => x.decision.market || x.decision.network)?.decision;
  const rel = r.relationship;
  const items: Array<{ label: string; value: ReactNode; tone?: "warn" | "good" }> = [];
  if (rel) {
    items.push({ label: "Relationship", value: rel.tenure_months ? `${Math.floor(rel.tenure_months)} mo${rel.group_name ? ` · ${rel.group_name}` : ""}` : "new" });
    if (rel.qoq_units_change !== null) items.push({ label: "QoQ units", value: `${rel.qoq_units_change > 0 ? "+" : ""}${pct(rel.qoq_units_change)}`, tone: rel.qoq_units_change >= 0 ? "good" : "warn" });
  } else items.push({ label: "Relationship", value: "first deal" });
  if (d?.relationship?.loyalty_discount_pct) items.push({ label: "Loyalty", value: pct(d.relationship.loyalty_discount_pct, 1), tone: "good" });
  if (d?.market) {
    items.push({ label: "Inputs vs plan", value: `${d.market.cost_drift_pct > 0 ? "+" : ""}${pct(d.market.cost_drift_pct, 1)}`, tone: d.market.cost_drift_pct > 0 ? "warn" : "good" });
    if (d.market.tenure_risk_pct > 0) items.push({ label: "Tenure premium", value: pct(d.market.tenure_risk_pct, 1), tone: "warn" });
    if (d.market.index_clause) items.push({ label: "Index clause", value: d.market.index_clause });
  }
  if (d?.network) {
    if (d.network.capacity_utilization !== null) items.push({ label: "Capacity", value: pct(d.network.capacity_utilization), tone: d.network.capacity_utilization > 1 ? "warn" : undefined });
    if (d.network.scarcity_pct > 0) items.push({ label: "Scarcity", value: pct(d.network.scarcity_pct, 1), tone: "warn" });
    if (!d.network.credit_ok) items.push({ label: "Group credit", value: "at limit", tone: "warn" });
  }
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-border pt-4">
      <SectionLabel className="w-full text-[10px]">
        <Sparkle className="mr-1 inline size-3" />
        What the vault weighed
      </SectionLabel>
      {items.map((i) => (
        <div key={i.label} className="text-xs">
          <span className="text-muted-foreground">{i.label} </span>
          <span className={cn("font-mono tabular-nums", i.tone === "warn" ? "text-amber-600 dark:text-amber-400" : i.tone === "good" ? "text-emerald-600 dark:text-emerald-400" : "text-foreground")}>{i.value}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Field({ label, value, tone, children }: { label: string; value: string; tone?: "warn" | "good"; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className="text-sm text-foreground">{label}</span>
        <span className={cn("font-mono text-sm tabular-nums", tone === "warn" ? "text-amber-600 dark:text-amber-400" : tone === "good" ? "text-emerald-600 dark:text-emerald-400" : "")}>{value}</span>
      </div>
      {children}
    </div>
  );
}

function Segment<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: Array<[T, string]> }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="mr-auto text-sm text-foreground">{label}</span>
      {options.map(([id, text]) => (
        <Chip key={id} active={value === id} onClick={() => onChange(id)}>
          {text}
        </Chip>
      ))}
    </div>
  );
}

const first = (v: number | readonly number[], fallback: number) => (Array.isArray(v) ? (v[0] ?? fallback) : (v as number));
const round2 = (x: number) => Math.round(x * 100) / 100;

function termsLine(t: NonNullable<SimulationResult["final_terms"]>): string {
  const parts = [t.net_days ? `Net-${t.net_days}` : "paid on delivery"];
  if (t.upfront_pct > 0 && t.upfront_pct < 1) parts.push(`${pct(t.upfront_pct)} upfront`);
  if (t.upfront_pct >= 1) parts.push("100% prepaid");
  parts.push(t.commitment_months ? `${t.commitment_months}-month term` : "spot");
  if (t.price_adjustment) parts.push(`indexed to ${t.price_adjustment.index_id.replace(/^idx_/, "")} at ${pct(t.price_adjustment.pass_through_pct)} beyond ±${pct(t.price_adjustment.band_pct, 1)}`);
  return parts.join(" · ");
}

/** Rate-card unit price for a quantity (same rule as stickerPrice() in shared/catalog.ts). */
function stickerFor(listing: Listing | undefined, qty: number): number | null {
  if (!listing) return null;
  const tier = [...listing.rate_card].sort((a, b) => b.min_qty - a.min_qty).find((r) => qty >= r.min_qty);
  return tier?.unit_price ?? listing.list_price;
}
