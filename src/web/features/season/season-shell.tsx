import { CircleNotch, PlugsConnected } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import type { SeasonResult, WorldDef } from "@shared/world-api";
import { EmptyState } from "@/components/ui/empty-state";
import { errorMessage } from "@/lib/api";
import { useSeason } from "@/lib/season";
import { usePlayback } from "./scrubber";

export type SeasonView = ReturnType<typeof useSeason> & { result: SeasonResult; world: WorldDef };

/** Loads the world and the season, drives playback, and renders children once both are in. */
export function SeasonGate({ children }: { children: (v: SeasonView) => ReactNode }) {
  const v = useSeason();
  usePlayback(v.result, v.month, v.playing);
  const err = v.run.error ?? v.worldQuery.error;
  if (err && !v.result)
    return (
      <div className="p-8">
        <EmptyState icon={PlugsConnected} title="Can't reach the vault" description={`${errorMessage(err)}. Start it with \`pnpm vault\` and check the owner token in the sidebar.`} />
      </div>
    );
  if (!v.result || !v.world)
    return (
      <div className="flex items-center gap-2 p-8 text-sm text-muted-foreground">
        <CircleNotch className="size-4 animate-spin" /> Every party's agent is working through the season…
      </div>
    );
  return <>{children(v as SeasonView)}</>;
}
