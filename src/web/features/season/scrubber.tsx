import { ArrowCounterClockwise, Pause, Play } from "@phosphor-icons/react";
import { useEffect } from "react";
import type { SeasonResult } from "@shared/world-api";
import { TONE_CLASS } from "@/components/charts";
import { monthLabel, setMonth, setPlaying } from "@/lib/season";
import { cn } from "@/lib/utils";
import { EVENT_META, KEY_EVENTS } from "./events";

const STEP_MS = 1100;

/** Advances the viewed month while playing. Mount once per page. */
export function usePlayback(result: SeasonResult | null, month: number, playing: boolean) {
  useEffect(() => {
    if (!playing || !result) return;
    if (month >= result.world.horizon_months) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setMonth(month + 1), STEP_MS);
    return () => clearTimeout(t);
  }, [playing, month, result]);
}

/** Month timeline: one cell per month with its key events; click to jump, play to watch the season unfold. */
export function Scrubber({ result, month, playing, compact }: { result: SeasonResult; month: number; playing: boolean; compact?: boolean }) {
  const horizon = result.world.horizon_months;
  const play = () => {
    if (month >= horizon) setMonth(0);
    setPlaying(!playing);
  };
  return (
    <div className="flex items-stretch gap-2">
      <div className="flex shrink-0 flex-col gap-1">
        <button
          type="button"
          onClick={play}
          aria-label={playing ? "Pause" : "Play the season"}
          className="inline-flex size-9 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
        >
          {playing ? <Pause weight="fill" className="size-4" /> : <Play weight="fill" className="size-4" />}
        </button>
        {!compact && (
          <button
            type="button"
            onClick={() => {
              setMonth(0);
              setPlaying(true);
            }}
            aria-label="Replay from the start"
            title="Replay from M0"
            className="inline-flex size-9 items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground"
          >
            <ArrowCounterClockwise className="size-4" />
          </button>
        )}
      </div>
      <div className="grid min-w-0 flex-1 gap-1" style={{ gridTemplateColumns: `repeat(${horizon + 1}, minmax(0, 1fr))` }}>
        {Array.from({ length: horizon + 1 }, (_, m) => {
          const evs = result.events.filter((e) => e.month === m && KEY_EVENTS.has(e.kind));
          const shock = evs.some((e) => e.kind === "SHOCK");
          const active = m === month;
          const past = m < month;
          return (
            <button
              key={m}
              type="button"
              onClick={() => {
                setPlaying(false);
                setMonth(m);
              }}
              className={cn(
                "group relative flex min-w-0 flex-col items-start rounded-md border px-1.5 text-left transition-colors",
                compact ? "py-1" : "py-1.5",
                active ? "border-primary bg-primary/10" : past ? "border-border bg-muted/40 hover:bg-muted" : "border-dashed border-border hover:bg-muted/50",
                shock && !active && "border-red-500/40",
              )}
            >
              <span className={cn("font-mono text-[10px] tabular-nums", active ? "text-primary" : "text-muted-foreground")}>M{m}</span>
              <span className={cn("truncate text-[11px] font-medium", active ? "text-foreground" : "text-muted-foreground")}>{monthLabel(result, m)}</span>
              {!compact && (
                <span className="mt-1 flex min-h-3 flex-wrap gap-0.5">
                  {evs.slice(0, 8).map((e, i) => {
                    const I = EVENT_META[e.kind].icon;
                    return <I key={i} weight="fill" className={cn("size-3", TONE_CLASS[EVENT_META[e.kind].tone])} />;
                  })}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
