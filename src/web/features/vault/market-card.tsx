import { ArrowCounterClockwise, Check, CircleNotch, PencilSimple, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tooltip";
import type { FeedSummary } from "@/lib/api";
import { pct, relTime, usd } from "@/lib/format";
import { useMarket, useObservePrice, useResetMarket } from "@/lib/queries";
import { cn } from "@/lib/utils";

/** Index-point feeds are unitless; everything else is priced in cents. */
const isPoints = (f: FeedSummary) => f.unit.includes("index");
const fmtValue = (f: FeedSummary, v: number) => (isPoints(f) ? v.toFixed(1) : usd(Math.round(v)));

export function MarketCard({ url }: { url: string }) {
  const market = useMarket(url);
  const reset = useResetMarket(url);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(t);
  }, [armed]);

  if (market.isError) return null; // vault runs without feeds: static mandate costs
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Partner &amp; market feeds</CardTitle>
          <CardDescription>
            The input prices your cost models follow. Recording a price re-prices floors at once; moves of 3% or more are remembered without partner names.
          </CardDescription>
        </div>
        <Button
          variant={armed ? "destructive" : "ghost"}
          size="sm"
          disabled={reset.isPending}
          onClick={() => {
            if (!armed) return setArmed(true);
            setArmed(false);
            reset.mutate();
          }}
        >
          {reset.isPending ? <CircleNotch className="animate-spin" /> : <ArrowCounterClockwise />}
          {armed ? "Confirm reset" : "Reset"}
        </Button>
      </CardHeader>
      <CardContent>
        {!market.data ? (
          <Skeleton className="h-56" />
        ) : (
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-left">
                  {["Feed", "Latest", "30d", "90d", "Volatility", ""].map((h) => (
                    <th key={h} className="px-4 py-2.5 text-xs font-medium tracking-wider text-muted-foreground uppercase">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {market.data.feeds.map((f) => (
                  <FeedRow key={f.id} url={url} f={f} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function FeedRow({ url, f }: { url: string; f: FeedSummary }) {
  const observe = useObservePrice(url);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const points = isPoints(f);
  const parsed = Number(text);
  const value = points ? parsed : Math.round(parsed * 100);
  const valid = text.trim() !== "" && Number.isFinite(parsed) && parsed > 0;
  const move = valid ? value / f.latest.value - 1 : null;

  const start = () => {
    setText(points ? f.latest.value.toFixed(1) : (f.latest.value / 100).toFixed(2));
    setEditing(true);
  };
  const save = () => {
    if (!valid) return;
    observe.mutate({ feed_id: f.id, value }, { onSuccess: () => setEditing(false) });
  };

  return (
    <tr className="border-b border-border/60 last:border-b-0">
      <td className="px-4 py-3">
        <div className="flex items-center gap-2">
          <Badge variant={f.kind === "PARTNER" ? "default" : "muted"} className="text-[10px]">
            {f.kind === "PARTNER" ? "Partner" : "Index"}
          </Badge>
          <span className="text-foreground">{f.partner ?? f.name}</span>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {f.partner ? f.name : `per ${f.unit}`}
          {f.tracks && <span className="ml-1.5 font-mono">→ follows {f.tracks}</span>}
        </p>
      </td>
      <td className="px-4 py-3">
        {editing ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <span className="text-xs text-muted-foreground">{points ? "pts" : "$"}</span>
            <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" className="h-7 w-24 font-mono text-xs" />
            {move !== null && Math.abs(move) > 1e-4 && (
              <span className={cn("font-mono text-[11px] tabular-nums", move > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")}>
                {move > 0 ? "+" : ""}
                {pct(move, 1)}
              </span>
            )}
          </form>
        ) : (
          <>
            <p className="font-mono tabular-nums">
              {fmtValue(f, f.latest.value)}
              <span className="ml-1 text-xs text-muted-foreground">/ {f.unit}</span>
            </p>
            <p className="text-xs text-muted-foreground">{relTime(f.latest.at)}</p>
          </>
        )}
      </td>
      <td className="px-4 py-3">
        <Change v={f.change_30d} />
      </td>
      <td className="px-4 py-3">
        <Change v={f.change_90d} />
      </td>
      <td className="px-4 py-3">
        <Tip content="Annualized volatility of monthly moves. Drives the premium on long fixed-price terms.">
          <span className="font-mono text-xs tabular-nums">{pct(f.vol_annual, 1)}</span>
        </Tip>
      </td>
      <td className="px-3 py-3 text-right whitespace-nowrap">
        {editing ? (
          <>
            <Button variant="ghost" size="icon" className="size-7" onClick={() => setEditing(false)} aria-label="Cancel">
              <X />
            </Button>
            <Button size="icon" className="size-7" disabled={!valid || observe.isPending} onClick={save} aria-label="Record price">
              {observe.isPending ? <CircleNotch className="animate-spin" /> : <Check />}
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="xs" onClick={start}>
            <PencilSimple /> Record
          </Button>
        )}
      </td>
    </tr>
  );
}

function Change({ v }: { v: number }) {
  if (Math.abs(v) < 0.0005) return <span className="font-mono text-xs text-muted-foreground">0.0%</span>;
  return (
    <span className={cn("font-mono text-xs whitespace-nowrap tabular-nums", v > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")}>
      {v > 0 ? "▲" : "▼"} {pct(Math.abs(v), 1)}
    </span>
  );
}
