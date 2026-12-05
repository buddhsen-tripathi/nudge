/**
 * Real-world signal: recent news on each input index (You.com search), set beside the simulation's own estimate.
 * Live agents read the same headlines when they plan; the replay ignores them.
 */
import { ArrowSquareOut, CircleNotch } from "@phosphor-icons/react";
import type { SeasonResult } from "@shared/world-api";
import { asciiSpark } from "@/components/ascii-graph";
import { errorMessage } from "@/lib/api";
import { useHeadlines } from "@/lib/queries";
import { ticker } from "./short";

export function RealWorldSignal({ result, month }: { result: SeasonResult; month: number }) {
  const q = useHeadlines();
  // A stored live run keeps the headlines its agents actually read; otherwise show today's.
  const used = result.run?.headlines ?? null;
  const data = used ?? (q.data?.enabled ? q.data : null);
  const est = result.market.by_month[Math.min(month, result.market.by_month.length - 1)];

  if (!data) {
    return (
      <p className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
        {q.isLoading ? (
          <>
            <CircleNotch className="size-3.5 animate-spin" /> searching recent news on every input…
          </>
        ) : q.error ? (
          errorMessage(q.error)
        ) : q.data && !q.data.enabled ? (
          q.data.reason
        ) : (
          "No headlines."
        )}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <p className="font-mono text-[11px] text-muted-foreground">
        {used ? "> what this run's agents read before planning" : "> today's news; live agents read these when they plan, the replay does not"} · fetched {data.fetched_at.slice(0, 16).replace("T", " ")} UTC
      </p>
      <div className="grid gap-x-6 gap-y-4 lg:grid-cols-2">
        {Object.entries(data.indices).map(([id, rows]) => {
          const idx = result.indices.find((i) => i.id === id);
          const series = idx ? [...idx.history.slice(-12), ...idx.path.slice(0, month + 1)] : [];
          const vol = est?.vol[id];
          return (
            <div key={id} className="min-w-0 font-mono text-[11px] leading-relaxed">
              <div className="flex items-baseline gap-2 border-b border-dashed border-border pb-0.5">
                <span className="font-semibold text-foreground">{ticker(id, idx?.name ?? id)}</span>
                <span className="truncate text-muted-foreground">{idx?.name ?? id}</span>
                <span className="ml-auto shrink-0 text-muted-foreground">
                  sim {asciiSpark(series)}
                  {vol !== undefined ? ` σ${Math.round(vol * 100)}%` : ""}
                </span>
              </div>
              {rows.length ? (
                rows.map((r, k) => (
                  <div key={r.url} className="mt-1 min-w-0">
                    <span className="text-muted-foreground">{k === rows.length - 1 ? "└─ " : "├─ "}</span>
                    <a href={r.url} target="_blank" rel="noreferrer" className="text-foreground hover:underline">
                      {r.title}
                      <ArrowSquareOut className="ml-0.5 inline size-3 align-[-2px] text-muted-foreground" />
                    </a>
                    <div className="truncate pl-6 text-muted-foreground">
                      {r.source}
                      {r.date ? ` · ${r.date}` : ""}
                      {r.text ? ` · ${r.text}` : ""}
                    </div>
                  </div>
                ))
              ) : (
                <p className="mt-1 text-muted-foreground">└─ nothing recent</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
