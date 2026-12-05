import { ArrowCounterClockwise, CircleNotch, Lightning, Shuffle, Warning } from "@phosphor-icons/react";
import type { SeasonResult } from "@shared/world-api";
import { Action } from "@/components/kit";
import { usd } from "@/lib/format";
import { approve, monthLabel, partyNames, removeCustomShock, resetScenario, setMonth, setPlaying, setSeed, SHOCKS, toggleShock, unapprove, useSeason } from "@/lib/season";
import { cn } from "@/lib/utils";

/** What-if controls: market shocks to replay and the random path seed. Any change re-runs the season. */
export function ScenarioBar() {
  const { state, run } = useSeason();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lightning className="size-3.5" /> Shocks
      </span>
      {SHOCKS.map((s) => {
        const on = state.shocks.includes(s.id);
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => toggleShock(s.id)}
            title={`${s.label} (M${s.month})`}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
              on ? "border-red-500/50 bg-red-500/10 text-red-600 dark:text-red-400" : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {s.short} <span className="font-mono opacity-70">M{s.month}</span>
          </button>
        );
      })}
      {state.custom.map((s, i) => (
        <button
          key={`${s.index}-${s.month}-${i}`}
          type="button"
          onClick={() => removeCustomShock(i)}
          title={`${s.label} (M${s.month}) · click to remove`}
          className="rounded-full border border-red-500/50 bg-red-500/10 px-2.5 py-0.5 text-xs text-red-600 dark:text-red-400"
        >
          {s.label} <span className="font-mono opacity-70">M{s.month}</span> ×
        </button>
      ))}
      <span className="mx-1 h-4 w-px bg-border" />
      <button
        type="button"
        onClick={() => setSeed((state.seed % 997) + 1)}
        title="Draw a different market path"
        className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <Shuffle className="size-3" /> path #{state.seed}
      </button>
      <button type="button" onClick={resetScenario} title="Back to the default scenario" className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground">
        <ArrowCounterClockwise className="size-3" /> reset
      </button>
      {run.isFetching && (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <CircleNotch className="size-3.5 animate-spin" /> agents re-running the season…
        </span>
      )}
    </div>
  );
}

/** Escalations visible by the viewed month, with approve & re-run. */
export function Decisions({ result, month }: { result: SeasonResult; month: number }) {
  const { state } = useSeason();
  const names = partyNames(result);
  const open = result.decisions.filter((d) => d.month <= month);
  const approved = state.approvals
    .map((id) => ({ id, ev: result.events.find((e) => e.kind === "APPROVED" && e.tender === id) }))
    .filter((x) => x.ev && x.ev.month <= month);
  if (!open.length && !approved.length)
    return <p className="text-sm text-muted-foreground">Nothing needs you. Autopilot books quotes inside each buyer's projected range and escalates the rest.</p>;
  return (
    <div className="space-y-3">
      {open.map((d) => {
        const t = result.tenders.find((x) => x.id === d.tender)!;
        return (
          <div key={d.tender} className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
            <div className="flex items-start gap-2">
              <Warning weight="fill" className="mt-0.5 size-4 shrink-0 text-amber-500" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">
                  {t.title} <span className="font-normal text-muted-foreground">· {names.get(d.buyer)} · M{d.month}</span>
                </p>
                <p className="mt-0.5 text-[13px] text-muted-foreground">{d.reason}.</p>
                {d.range && (
                  <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                    range {usd(d.range.low)}–{usd(d.range.high)} · budget {usd(d.range.budget)}
                    {d.quote !== null && <> · quote {usd(d.quote)}</>}
                  </p>
                )}
                <p className="mt-1 text-[11px] text-muted-foreground">Blocks: {result.tenders.filter((x) => x.depends_on.includes(d.tender)).map((x) => x.title).join(", ") || "nothing downstream"}</p>
              </div>
            </div>
            <div className="mt-2.5 flex items-center gap-2">
              <Action
                className="flex-1"
                onClick={() => {
                  approve(d.tender);
                  setPlaying(false);
                  setMonth(d.month);
                }}
              >
                Approve & re-run
              </Action>
            </div>
          </div>
        );
      })}
      {approved.map(({ id, ev }) => (
        <div key={id} className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-[13px]">
          <span className="min-w-0 truncate text-muted-foreground">
            You approved <span className="text-foreground">{result.tenders.find((t) => t.id === id)?.title}</span> in {monthLabel(result, ev!.month)}
          </span>
          <button type="button" onClick={() => unapprove(id)} className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline">
            undo
          </button>
        </div>
      ))}
    </div>
  );
}
