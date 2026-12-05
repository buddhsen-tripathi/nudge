import { CircleNotch, HourglassMedium, Money } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Slider } from "@/components/ui/slider";
import { StatusPill } from "@/components/ui/status-pill";
import type { LiquidityMode, SellerMandate } from "@/lib/api";
import { cn } from "@/lib/utils";
import { dMax, UTILITY_WEIGHTS } from "./knobs";

const MODES: Array<{ id: LiquidityMode; title: string; icon: typeof Money; line: string }> = [
  { id: "CASH_RICH", title: "Cash-Rich", icon: Money, line: "Plenty of runway. Hold price, grant standard terms, weight margin." },
  { id: "RUNWAY", title: "Runway", icon: HourglassMedium, line: "Payroll is close. Trade a capped discount for cash now." },
];

const PART_SHADE = { margin: "bg-foreground", cash: "bg-foreground/55", volume: "bg-foreground/25" } as const;

export function LiquidityToggle({ mandate, onSwitch, pending }: { mandate: SellerMandate; onSwitch: (m: LiquidityMode) => void; pending: LiquidityMode | null }) {
  const mode = mandate.b2b.liquidity_mode;
  const std = mandate.b2b.standard_net_days;
  const [days, setDays] = useState(std);
  const pulled = Math.min(days, std);
  const runway = dMax(mandate, pulled, "RUNWAY");
  const live = dMax(mandate, pulled);
  const w = UTILITY_WEIGHTS[mode];

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">B2B liquidity mode</CardTitle>
          <CardDescription>
            Switches how the vault trades price against cash. <code className="font-mono text-xs">POST /owner/mandate/liquidity</code>
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {MODES.map((m) => {
            const active = mode === m.id;
            const Icon = m.icon;
            return (
              <button
                key={m.id}
                type="button"
                disabled={active || pending !== null}
                onClick={() => onSwitch(m.id)}
                className={cn(
                  "relative rounded-lg border p-4 text-left transition-colors",
                  active ? "border-foreground/30 bg-muted/50" : "border-border hover:bg-muted/30 disabled:opacity-60",
                )}
              >
                <span className="flex items-center gap-2.5">
                  {pending === m.id ? <CircleNotch className="size-5 animate-spin" /> : <Icon className={cn("size-5", active ? "text-foreground" : "text-muted-foreground")} />}
                  <span className={cn("font-serif text-xl leading-none font-medium", !active && "text-muted-foreground")}>{m.title}</span>
                  {active && <StatusPill status="active" label="Active" className="ml-auto" />}
                </span>
                <span className={cn("mt-2 block text-sm leading-snug", active ? "text-foreground" : "text-muted-foreground")}>{m.line}</span>
              </button>
            );
          })}
        </div>

        <div className="grid gap-6 border-t border-border pt-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <div>
            <p className="text-xs font-medium tracking-wider text-muted-foreground uppercase">Early-pay authorization</p>
            <p className="mt-3 rounded-md bg-muted px-3 py-2 font-mono text-[13px] leading-relaxed">
              D_max = min(D_cap, r_cap × days pulled in / 365)
              <span className="mt-1 block text-xs text-muted-foreground">
                = min({(mandate.b2b.max_early_pay_discount_pct * 100).toFixed(1)}%, {(mandate.b2b.capital_rate_annual * 100).toFixed(0)}% × {pulled}/365 = {(runway.raw * 100).toFixed(2)}%)
              </span>
            </p>
            <div className="mt-4 flex items-center gap-4">
              <span className="w-28 shrink-0 text-xs text-muted-foreground">
                Pull in <span className="font-mono text-foreground">{pulled}d</span>
              </span>
              <Slider min={0} max={Math.max(std, 1)} step={1} value={[pulled]} onValueChange={(v) => setDays(Array.isArray(v) ? (v[0] ?? 0) : v)} />
            </div>
            <div className="mt-4 flex items-end gap-6">
              <div>
                <p className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Authorized now</p>
                <motion.p
                  key={`${mode}-${live.value}`}
                  initial={{ opacity: 0.4 }}
                  animate={{ opacity: 1 }}
                  className={cn("mt-1.5 font-mono text-[1.75rem] leading-none font-semibold tabular-nums", mode === "RUNWAY" ? "text-foreground" : "text-muted-foreground")}
                >
                  {(live.value * 100).toFixed(2)}%
                </motion.p>
              </div>
              <p className="pb-1 text-xs leading-snug text-muted-foreground">
                {mode === "RUNWAY"
                  ? live.capped
                    ? "Capped by D_cap: r_cap alone would allow more."
                    : `Net-${std} → Net-${std - pulled}: worth ${(runway.raw * 100).toFixed(2)}% to you at r_cap.`
                  : `Cash-Rich authorizes no early-pay discount. In Runway this would be ${(runway.value * 100).toFixed(2)}%.`}
              </p>
            </div>
          </div>
          <div>
            <p className="text-xs font-medium tracking-wider text-muted-foreground uppercase">Utility weights in this mode</p>
            <div className="mt-3 space-y-2.5">
              {(["margin", "cash", "volume"] as const).map((k) => (
                <div key={k} className="grid grid-cols-[60px_1fr_36px] items-center gap-3">
                  <span className="text-xs text-muted-foreground capitalize">{k}</span>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <motion.div className={cn("h-full rounded-full", PART_SHADE[k])} animate={{ width: `${w[k] * 100}%` }} transition={{ type: "spring", stiffness: 120, damping: 20 }} />
                  </div>
                  <span className="text-right font-mono text-xs tabular-nums">{w[k].toFixed(2)}</span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs leading-snug text-muted-foreground">
              Runway shifts weight from margin to cash, so faster settlement can clear the target at a lower price, but never below the floor.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
