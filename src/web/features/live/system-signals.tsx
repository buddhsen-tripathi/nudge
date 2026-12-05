import type { Overview } from "@shared/desk-api";
import { SignalGroup, SignalRow } from "@/components/ui/signal";
import { StatusPill } from "@/components/ui/status-pill";
import { routeMeta } from "@/lib/domain";
import { fingerprint, int, ms } from "@/lib/format";

export function SystemSignals({ data }: { data: Overview }) {
  const v = data.vault;
  const collections = Object.entries(data.database.collections).sort((a, b) => a[0].localeCompare(b[0]));
  return (
    <div className="space-y-4">
      <SignalGroup title="Seller vault · Archil">
        <SignalRow label="Status" value={<StatusPill status={v.reachable ? "reachable" : "unreachable"} />} />
        {v.reachable ? (
          <>
            <SignalRow label="Runtime" value={v.runtime === "archil-sandbox" ? `archil · ${v.sandbox_id ?? "sandbox"}` : "local"} />
            <SignalRow label="Model route" value={routeMeta(v.model_route).label} />
            {v.model_route !== "disabled" && <SignalRow label="Model" value={v.model} />}
            <SignalRow label="Liquidity mode" value={v.liquidity_mode === "RUNWAY" ? "Runway" : "Cash-rich"} />
            <SignalRow label="Mandate" value={`v${v.mandate_version}`} />
            <SignalRow label="Signing key" value={fingerprint(v.public_key, 3)} />
          </>
        ) : (
          <SignalRow label="Error" value={<span className="text-xs">{v.error}</span>} />
        )}
        <SignalRow label="Policy gate avg" value={ms(data.totals.avg_gate_latency_ms)} />
      </SignalGroup>
      <SignalGroup title="Ledger · MongoDB">
        <SignalRow label="Database" value={<span className="inline-flex items-center gap-2">{data.database.name} <StatusPill status={data.database.ok ? "ok" : "down"} /></span>} />
        {collections.map(([name, n]) => (
          <SignalRow key={name} label={name} value={int(n)} />
        ))}
      </SignalGroup>
      <SignalGroup title="Governance · Coder">
        <SignalRow label="Model calls" value={int(data.totals.model_calls)} />
        <SignalRow label="Tokens" value={int(data.totals.model_tokens)} />
      </SignalGroup>
    </div>
  );
}
