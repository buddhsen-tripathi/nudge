import { createFileRoute } from "@tanstack/react-router";
import { ArrowCounterClockwise, ArrowUUpLeft, CircleNotch, Eye, EyeSlash, Key, LockSimple, PlugsConnected } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SignalGroup, SignalRow } from "@/components/ui/signal";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { StatusPill } from "@/components/ui/status-pill";
import { Tip } from "@/components/ui/tooltip";
import { ApiError, errorMessage, type LiquidityMode, type SellerMandate } from "@/lib/api";
import { routeMeta } from "@/lib/domain";
import { fingerprint, pct, relTime, usd } from "@/lib/format";
import { useMandate, useOverview, usePatchMandate, useResetMandate, useSetLiquidity, useVaultInfo, useVaultUrl } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { buildPatch, formatKnob, KNOBS, knobValue, type KnobDef, type KnobGroup } from "@/features/vault/knobs";
import { LiquidityToggle } from "@/features/vault/liquidity-toggle";

export const Route = createFileRoute("/vault")({
  component: VaultConsole,
});

function VaultConsole() {
  const { url, source } = useVaultUrl();
  const info = useVaultInfo(url);
  const mandate = useMandate(url);
  const setLiquidity = useSetLiquidity(url);
  const m = mandate.data;

  return (
    <div className="p-8">
      <PageHeader
        eyebrow={`Seller vault${m ? ` · ${m.seller_id}` : ""}`}
        title="Vault"
        description="Floors, costs, margin and liquidity mode live on the vault’s private disk. This page talks to the vault directly from your browser with the owner token; the desk can run rounds against it but can never read or change these values."
        actions={m ? <Badge variant="code">mandate v{m.version}</Badge> : undefined}
      />

      <div className="space-y-6">
        <DirectChannel url={url} source={source} ok={info.isSuccess} />

        {mandate.isError ? (
          <VaultUnreachable error={mandate.error} url={url} onRetry={() => void mandate.refetch()} />
        ) : !m ? (
          <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
            <Skeleton className="h-[380px]" />
            <Skeleton className="h-[380px]" />
          </div>
        ) : (
          <>
            <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
              <LiquidityToggle mandate={m} pending={setLiquidity.isPending ? (setLiquidity.variables ?? null) : null} onSwitch={(mode: LiquidityMode) => setLiquidity.mutate(mode)} />
              <IdentityCard url={url} mandate={m} info={info.data} />
            </div>
            <MandateEditor url={url} mandate={m} />
            <ItemsTable mandate={m} />
          </>
        )}
      </div>
    </div>
  );
}

function DirectChannel({ url, source, ok }: { url: string; source: string; ok: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-muted/20 px-4 py-3">
      <StatusPill status={ok ? "reachable" : "unreachable"} label={ok ? "Vault reachable" : "Vault unreachable"} />
      <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{url}</span>
      <span className="text-xs text-muted-foreground">{source === "override" ? "Browser override" : source === "desk" ? "From desk config" : "Local default"}</span>
      <p className="flex w-full items-start gap-2 text-xs leading-snug text-muted-foreground">
        <LockSimple className="mt-0.5 size-3.5 shrink-0" />
        Direct channel: mandate reads and writes never transit the desk. The desk only ever sees rationale codes and signed agreements.
      </p>
    </div>
  );
}

function IdentityCard({ url, mandate, info }: { url: string; mandate: SellerMandate; info: ReturnType<typeof useVaultInfo>["data"] }) {
  const reset = useResetMandate(url);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(t);
  }, [armed]);
  const route = routeMeta(info?.model_route);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Vault identity</CardTitle>
        <CardDescription>{info?.runtime === "archil-sandbox" ? "Archil · Firecracker microVM" : "Local runtime (dev)"}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SignalGroup title="Runtime">
          <SignalRow label="Seller" value={mandate.seller_id} />
          <SignalRow label="Runtime" value={info?.runtime ?? "—"} />
          <SignalRow label="Sandbox" value={info?.sandbox_id ?? "—"} />
          <SignalRow label="Signing key" value={info ? fingerprint(info.public_key, 4) : "—"} />
        </SignalGroup>
        <SignalGroup title="Governance">
          <SignalRow label="Model route" value={<Tip content={route.desc || route.label}><span>{route.label}</span></Tip>} />
          <SignalRow label="Model" value={info?.model_route === "disabled" ? "—" : (info?.model ?? "—")} />
          <SignalRow label="Mandate updated" value={relTime(mandate.updated_at)} />
        </SignalGroup>
        <Button
          variant={armed ? "destructive" : "outline"}
          size="sm"
          className="w-full"
          disabled={reset.isPending}
          onClick={() => {
            if (!armed) return setArmed(true);
            setArmed(false);
            reset.mutate();
          }}
        >
          {reset.isPending ? <CircleNotch className="animate-spin" /> : <ArrowCounterClockwise />}
          {armed ? "Click again to restore defaults" : "Reset mandate to defaults"}
        </Button>
      </CardContent>
    </Card>
  );
}

const GROUPS: Array<{ id: KnobGroup; title: string; hint: string }> = [
  { id: "core", title: "Deal bar", hint: "Applies to every deal." },
  { id: "d2c", title: "D2C · consumer agents", hint: "Bundles, discounts, reputation." },
  { id: "b2b", title: "B2B · procurement agents", hint: "Capital, terms, volume." },
];

function MandateEditor({ url, mandate }: { url: string; mandate: SellerMandate }) {
  const patch = usePatchMandate(url);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const changed = useMemo(() => KNOBS.filter((k) => draft[k.id] !== undefined && Math.abs(draft[k.id]! - knobValue(mandate, k)) > 1e-9), [draft, mandate]);

  // Drop staged values that the server now agrees with (e.g. after save).
  useEffect(() => {
    setDraft((d) => {
      const next: Record<string, number> = {};
      for (const k of KNOBS) if (d[k.id] !== undefined && Math.abs(d[k.id]! - knobValue(mandate, k)) > 1e-9) next[k.id] = d[k.id]!;
      return next;
    });
  }, [mandate]);

  const save = () => {
    const values: Record<string, number> = {};
    for (const k of changed) values[k.id] = draft[k.id]!;
    patch.mutate(buildPatch(values));
  };

  return (
    <div className="relative">
      <div className="grid gap-6 lg:grid-cols-3">
        {GROUPS.map((g) => (
          <Card key={g.id}>
            <CardHeader>
              <CardTitle className="text-base">{g.title}</CardTitle>
              <CardDescription>{g.hint}</CardDescription>
            </CardHeader>
            <div className="divide-y divide-border border-t border-border">
              {KNOBS.filter((k) => k.group === g.id).map((k) => (
                <Knob key={k.id} k={k} value={draft[k.id] ?? knobValue(mandate, k)} original={knobValue(mandate, k)} onChange={(v) => setDraft((d) => ({ ...d, [k.id]: v }))} />
              ))}
              {g.id === "d2c" && <DecayRules mandate={mandate} />}
              {g.id === "b2b" && <Levers mandate={mandate} />}
            </div>
          </Card>
        ))}
      </div>

      <AnimatePresence>
        {changed.length > 0 && (
          <motion.div
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 24, opacity: 0 }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            className="sticky bottom-5 z-30 mt-6 flex justify-center"
          >
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-popover py-2 pr-2 pl-4 shadow-lg">
              <span className="size-1.5 rounded-full bg-amber-500" />
              <span className="text-sm">
                {changed.length} staged change{changed.length > 1 ? "s" : ""}
                <span className="ml-2 font-mono text-xs text-muted-foreground">
                  PATCH /owner/mandate · v{mandate.version} → v{mandate.version + 1}
                </span>
              </span>
              <Button variant="ghost" size="sm" onClick={() => setDraft({})}>
                <ArrowUUpLeft /> Discard
              </Button>
              <Button size="sm" onClick={save} disabled={patch.isPending}>
                {patch.isPending && <CircleNotch className="animate-spin" />}
                Write to vault
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Knob({ k, value, original, onChange }: { k: KnobDef; value: number; original: number; onChange: (v: number) => void }) {
  const dirty = Math.abs(value - original) > 1e-9;
  return (
    <div className={cn("px-6 py-4 transition-colors", dirty && "bg-amber-50/60 dark:bg-amber-500/5")}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          {dirty && <span className="size-1.5 rounded-full bg-amber-500" />}
          {k.label}
        </span>
        <span className="font-mono text-sm tabular-nums">
          {formatKnob(value, k.fmt)}
          {dirty && <span className="ml-1.5 text-[11px] text-muted-foreground line-through">{formatKnob(original, k.fmt)}</span>}
        </span>
      </div>
      <p className="mt-1 text-xs leading-snug text-muted-foreground">{k.desc}</p>
      <Slider
        className="mt-2.5"
        min={k.min}
        max={Math.max(k.max, value)}
        step={k.step}
        value={[value]}
        onValueChange={(v) => onChange(Array.isArray(v) ? (v[0] ?? value) : (v as number))}
      />
    </div>
  );
}

function DecayRules({ mandate }: { mandate: SellerMandate }) {
  return (
    <div className="px-6 py-4">
      <p className="text-sm font-medium">Stale-inventory decay</p>
      <p className="mt-1 text-xs text-muted-foreground">As a listing ages, the vault releases margin and utility points. Read-only here.</p>
      <ol className="mt-3 space-y-1.5">
        {mandate.d2c.decay.map((r) => (
          <li key={r.after_days} className="grid grid-cols-[70px_1fr_1fr] gap-2 font-mono text-xs">
            <span className="text-muted-foreground">≥ {r.after_days}d</span>
            <span>−{pct(r.margin_relax)} margin</span>
            <span>−{r.utility_relax.toFixed(2)} U</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Levers({ mandate }: { mandate: SellerMandate }) {
  const b = mandate.b2b;
  return (
    <div className="px-6 py-4">
      <p className="text-sm font-medium">Approved nudge levers</p>
      <div className="mt-2.5 space-y-2">
        <LeverRow label="Upfront" items={b.upfront_levels.map((u) => pct(u))} />
        <LeverRow label="Commitment" items={b.commitment_levels.map((c) => `${c}mo`)} />
        <LeverRow label="Rail fees" items={Object.entries(mandate.rail_fee_pct).map(([r, f]) => `${r.split("_").pop()!.toLowerCase()} ${pct(f, 1)}`)} />
      </div>
    </div>
  );
}

function LeverRow({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="w-24 text-xs text-muted-foreground">{label}</span>
      {items.map((i) => (
        <Badge key={i} variant="code">
          {i}
        </Badge>
      ))}
    </div>
  );
}

function ItemsTable({ mandate }: { mandate: SellerMandate }) {
  const overview = useOverview();
  const [revealed, setRevealed] = useState(false);
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!revealed) return;
    setLeft(20);
    const t = setInterval(() => setLeft((s) => (s <= 1 ? 0 : s - 1)), 1000);
    return () => clearInterval(t);
  }, [revealed]);
  useEffect(() => {
    if (revealed && left === 0) setRevealed(false);
  }, [left, revealed]);

  const rows = Object.entries(mandate.items).map(([id, e]) => {
    const l = overview.data?.listings.find((x) => x._id === id);
    return { id, e, l };
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Per-item private economics</CardTitle>
          <CardDescription>Hard floors on net unit payout and landed cost. These values never leave this card.</CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={() => setRevealed((r) => !r)}>
          {revealed ? <EyeSlash /> : <Eye />}
          {revealed ? `Mask (${left}s)` : "Reveal"}
        </Button>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <EmptyState icon={LockSimple} title="No private item economics" description="The mandate has no per-item floors yet." className="py-8" />
        ) : (
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-left">
                  {["Listing", "Mode", "List price (public)", "Floor (private)", "Unit cost (private)", "Floor / list"].map((h) => (
                    <th key={h} className="px-4 py-2.5 text-xs font-medium tracking-wider text-muted-foreground uppercase">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ id, e, l }) => (
                  <tr key={id} className="border-b border-border/60 last:border-b-0">
                    <td className="px-4 py-3">
                      <p className="text-foreground">{l?.title ?? id}</p>
                      <p className="font-mono text-xs text-muted-foreground">{id}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{l?.mode ?? "—"}</td>
                    <td className="px-4 py-3 font-mono tabular-nums">{l ? usd(l.list_price) : "—"}</td>
                    <td className="px-4 py-3">
                      <Secret show={revealed} value={usd(e.floor)} />
                    </td>
                    <td className="px-4 py-3">
                      <Secret show={revealed} value={usd(e.unit_cost)} />
                    </td>
                    <td className="px-4 py-3">
                      <Secret show={revealed} value={l ? pct(e.floor / l.list_price, 1) : "—"} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Secret({ show, value }: { show: boolean; value: string }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      {show ? (
        <motion.span key="v" initial={{ opacity: 0, filter: "blur(4px)" }} animate={{ opacity: 1, filter: "blur(0px)" }} exit={{ opacity: 0 }} className="font-mono tabular-nums">
          {value}
        </motion.span>
      ) : (
        <motion.span key="m" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="redacted inline-block h-3.5 w-20 align-middle" aria-label="hidden" />
      )}
    </AnimatePresence>
  );
}

function VaultUnreachable({ error, url, onRetry }: { error: unknown; url: string; onRetry: () => void }) {
  const api = error instanceof ApiError ? error : null;
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:5173";
  return (
    <Card>
      <CardContent className="pt-6">
        <EmptyState
          icon={api?.isAuth ? Key : PlugsConnected}
          title={api?.isAuth ? "Vault owner token rejected" : `Vault unreachable${api?.status ? ` · ${api.status}` : ""}`}
          description={
            api?.isAuth ? (
              <>
                Your browser’s vault owner token doesn’t match <code className="font-mono text-foreground">VAULT_OWNER_TOKEN</code>. Update it under Owner credentials in the sidebar.
              </>
            ) : (
              <div className="space-y-3">
                <p>
                  {errorMessage(error)}. Couldn’t reach <code className="font-mono text-foreground">{url}</code> from this browser. Start the vault with{" "}
                  <code className="font-mono text-foreground">pnpm vault</code>.
                </p>
                <p className="text-xs">
                  If it’s running, check that <code className="font-mono text-foreground">VAULT_ALLOWED_ORIGINS</code> includes <code className="font-mono text-foreground">{origin}</code>: the browser calls the vault cross-origin.
                </p>
              </div>
            )
          }
          action={
            <Button variant="outline" size="sm" onClick={onRetry}>
              <ArrowCounterClockwise /> Retry
            </Button>
          }
        />
      </CardContent>
    </Card>
  );
}
