/**
 * Which season the screen shows (the deterministic replay or a stored live run), starting a live run where every
 * party's agent plans and negotiates with the model from its own Cognee memory, and the state of that memory.
 */
import { Brain, CircleNotch, Play, Sparkle, Stop } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import type { SeasonResult, SeasonScenario } from "@shared/world-api";
import { toast } from "sonner";
import { relTime } from "@/lib/format";
import { detachLive, resetLive, startLive, useLive } from "@/lib/live";
import { useRuns, useSeedMemory, useVaultInfo, useVaultUrl, useWorldMemory } from "@/lib/queries";
import { useSetting } from "@/lib/settings";
import { setView } from "@/lib/season";
import { cn } from "@/lib/utils";

export function RunBar({ result, scenario, view }: { result: SeasonResult; scenario: SeasonScenario; view: string }) {
  const url = useVaultUrl();
  const token = useSetting("vaultToken");
  const qc = useQueryClient();
  const live = useLive();
  const runs = useRuns();
  const info = useVaultInfo();
  const mem = useWorldMemory();
  const seed = useSeedMemory();
  const running = live.status === "running";
  const modelOk = info.data ? info.data.model_route !== "disabled" : true;
  const datasets = mem.data?.parties.filter((p) => p.exists).length ?? 0;
  const seeded = mem.data?.seed?.status === "done" || (datasets > 0 && datasets === mem.data?.parties.length);
  const seeding = mem.data?.seed?.status === "running" || seed.isPending;

  const run = () => {
    void startLive(url, scenario, (r) => {
      if (!r.run) return;
      qc.setQueryData(["vault", "run", url, token, r.run.id], r);
      void qc.invalidateQueries({ queryKey: ["vault", "runs"] });
      void qc.invalidateQueries({ queryKey: ["vault", "memory-graph"] });
      setView(r.run.id, r.scenario);
      toast.success("Live run stored", { description: `${r.run.model_calls} model calls · ${r.run.recalls} memory recalls · ${r.run.facts_written} facts written back` });
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={view}
        onChange={(e) => setView(e.target.value)}
        disabled={running}
        className="max-w-[360px] rounded-md border border-border bg-background px-2 py-1.5 text-xs"
        aria-label="Season shown"
      >
        <option value="replay">Replay · rules only (instant, current scenario)</option>
        {(runs.data?.runs ?? []).map((r) => (
          <option key={r.id} value={r.id}>
            Live run · {relTime(r.started_at)} · {r.shocks.length ? r.shocks.join(", ") : "no shocks"} · {r.model_calls} calls
          </option>
        ))}
        {view !== "replay" && !(runs.data?.runs ?? []).some((r) => r.id === view) && <option value={view}>{view}</option>}
      </select>

      {running ? (
        <button type="button" onClick={detachLive} className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted" title={info.data?.runtime === "cloudflare-workers" ? "Stop: on Workers the run ends with the stream" : "Stop following; the vault finishes and stores the run"}>
          <Stop className="size-3.5" /> {info.data?.runtime === "cloudflare-workers" ? "Stop run" : "Stop following"}
        </button>
      ) : (
        <button
          type="button"
          onClick={run}
          disabled={!modelOk || runs.data?.live != null}
          title={!modelOk ? "The vault has no model route" : runs.data?.live ? `Run ${runs.data.live} is in progress` : "Every party's agent plans and negotiates with the model, recalling its own Cognee memory"}
          className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          <Sparkle weight="fill" className="size-3.5" /> Run live agents
        </button>
      )}

      {running && (
        <span className="inline-flex items-center gap-1.5 text-xs text-primary">
          <CircleNotch className="size-3.5 animate-spin" />
          M{live.month} · {live.plans.length} plans · {live.rounds.length} rounds
          {live.note ? ` · ${live.note}` : ""}
        </span>
      )}
      {live.status === "error" && (
        <span className="text-xs text-red-600 dark:text-red-400">
          Live run failed: {live.error}{" "}
          <button type="button" className="underline" onClick={resetLive}>
            dismiss
          </button>
        </span>
      )}

      <span className={cn("ml-auto inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]", seeded ? "border-violet-500/30 text-violet-700 dark:text-violet-300" : "border-border text-muted-foreground")}>
        <Brain className="size-3.5" />
        {!mem.data?.enabled ? "Cognee memory off" : seeding ? `Seeding memory: ${mem.data?.seed?.detail ?? "starting"}` : seeded ? `Cognee: ${mem.data?.seed?.status === "done" ? mem.data.seed.detail : `${datasets} party datasets`}` : "Cognee: no prior seasons yet"}
        {mem.data?.enabled && !seeding && (
          <button type="button" onClick={() => seed.mutate()} className="ml-1 inline-flex items-center gap-0.5 underline-offset-2 hover:underline" title="Write two earlier seasons into every party's own dataset">
            <Play className="size-3" /> {seeded ? "re-seed" : "seed prior seasons"}
          </button>
        )}
      </span>
      {result.mode === "live" && result.run && (
        <span className="w-full text-[11px] text-muted-foreground">
          Showing live run {result.run.id}: {result.run.model} · {result.run.model_calls} model calls · {result.run.recalls} recalls from Cognee · {result.run.facts_written} facts written back
        </span>
      )}
    </div>
  );
}
