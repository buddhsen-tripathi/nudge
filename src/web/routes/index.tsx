import { createFileRoute } from "@tanstack/react-router";
import { Metric, Page, Panel } from "@/components/kit";
import { usd } from "@/lib/format";
import { useLive } from "@/lib/live";
import { awardAt, monthLabel, statusAt } from "@/lib/season";
import { DetailDrawer } from "@/features/detail/drawer";
import { ChainGraph } from "@/features/season/chain-graph";
import { Decisions, ScenarioBar } from "@/features/season/controls";
import { EventFeed } from "@/features/season/events";
import { Scrubber } from "@/features/season/scrubber";
import { SeasonGate } from "@/features/season/season-shell";
import { TenderTable } from "@/features/season/tender-table";
import { NegotiationRoom } from "@/features/sim/room";
import { RunBar } from "@/features/sim/run-bar";

export const Route = createFileRoute("/")({ component: SimulationPage });

function SimulationPage() {
  const live = useLive();
  return (
    <SeasonGate>
      {({ result, world, month, playing, scenario, view }) => {
        const awarded = result.tenders.filter((t) => awardAt(t, month)).length;
        const contracted = result.tenders.reduce((s, t) => {
          const a = awardAt(t, month);
          return s + (a ? a.terms.unit_price * (t.quantity ?? 0) : 0);
        }, 0);
        const auto = result.events.filter((e) => e.month <= month && (e.kind === "AWARDED" || e.kind === "PILOT_BOOKED" || e.kind === "RETENDER")).length;
        const waiting = result.decisions.filter((d) => d.month <= month).length;
        const quoting = result.tenders.filter((t) => statusAt(t, month) === "OPEN").length;
        return (
          <Page
            wide
            title="Simulation"
            meta={
              <span className="text-xs text-muted-foreground">
                {result.world.name} · {result.parties.length} parties, each with its own agent and memory · real company names, illustrative numbers
              </span>
            }
          >
            <Panel bodyClassName="space-y-3">
              <RunBar result={result} scenario={scenario} view={view} />
              <ScenarioBar />
              <Scrubber result={result} month={month} playing={playing} />
            </Panel>

            <div className="grid grid-cols-2 gap-4 rounded-lg border border-border bg-card px-4 py-3 md:grid-cols-5">
              <Metric label="Viewing" value={`M${month} · ${monthLabel(result, month, "long")}`} sub={`${quoting} tender${quoting === 1 ? "" : "s"} quoting`} />
              <Metric label="Awarded" value={`${awarded} / ${result.tenders.length}`} sub="contracts signed" />
              <Metric label="Contracted" value={usd(contracted, { compact: true })} sub="across the chain" />
              <Metric label="Autopilot actions" value={auto} sub="awards, pilots, re-tenders" />
              <Metric label="Waiting on you" value={<span className={waiting ? "text-amber-600 dark:text-amber-400" : undefined}>{waiting}</span>} sub={waiting ? "escalated above range" : "all inside authority"} />
            </div>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
              <Panel title="Negotiation room" bodyClassName="pt-2">
                <NegotiationRoom result={result} month={month} live={live} />
              </Panel>
              <div className="flex min-h-0 flex-col gap-4">
                <Panel title="Needs you">
                  <Decisions result={result} month={month} />
                </Panel>
                <Panel title="Activity" className="flex min-h-0 flex-1 flex-col" bodyClassName="max-h-[640px] overflow-y-auto">
                  <EventFeed result={result} month={month} hideMinor />
                </Panel>
              </div>
            </div>

            <ChainGraph result={result} month={month} />

            <Panel title="Tenders">
              <TenderTable result={result} month={month} />
            </Panel>

            <DetailDrawer result={result} world={world} month={month} scenario={scenario} />
          </Page>
        );
      }}
    </SeasonGate>
  );
}
