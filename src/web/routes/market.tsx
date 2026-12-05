import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Page, Panel } from "@/components/kit";
import { monthLabel } from "@/lib/season";
import { DetailDrawer } from "@/features/detail/drawer";
import { CorrelationMatrix, PairView } from "@/features/market/correlation-matrix";
import { CorrelationNetwork } from "@/features/market/correlation-network";
import { RealWorldSignal } from "@/features/market/headlines";
import { MemoryGraphView } from "@/features/market/memory-graph";
import { ScenarioBar } from "@/features/season/controls";
import { Scrubber } from "@/features/season/scrubber";
import { SeasonGate } from "@/features/season/season-shell";

export const Route = createFileRoute("/market")({ component: MarketPage });

function MarketPage() {
  const [pair, setPair] = useState<[string, string]>(["idx_dram_8gb", "idx_nand_128gb"]);
  const [party, setParty] = useState("apple");
  return (
    <SeasonGate>
      {({ result, world, month, playing, scenario }) => {
        const est = result.market.by_month[Math.min(month, result.market.by_month.length - 1)];
        return (
          <Page
            wide
            title="Market & memory"
            meta={
              <span className="font-mono text-xs text-muted-foreground">
                what every agent estimates from public prices · what each one remembers · M{month} {monthLabel(result, month, "long")}
              </span>
            }
          >
            <Panel bodyClassName="space-y-3">
              <ScenarioBar />
              <Scrubber result={result} month={month} playing={playing} compact />
            </Panel>

            <Panel title={`Correlation network · ${est?.window_months ?? 0}-month window`}>
              <CorrelationNetwork result={result} month={month} />
            </Panel>

            <div className="grid gap-4 xl:grid-cols-[auto_minmax(0,1fr)]">
              <Panel title="Correlation matrix">
                <CorrelationMatrix result={result} month={month} pair={pair} onPair={setPair} />
              </Panel>
              <Panel title="Pair">
                <PairView result={result} month={month} pair={pair} />
              </Panel>
            </div>

            <Panel title="Real-world signal · You.com news on each input">
              <RealWorldSignal result={result} month={month} />
            </Panel>

            <Panel title="Memory · Cognee knowledge graph per party">
              <MemoryGraphView result={result} month={month} party={party} onParty={setParty} />
            </Panel>

            <DetailDrawer result={result} world={world} month={month} scenario={scenario} />
          </Page>
        );
      }}
    </SeasonGate>
  );
}
