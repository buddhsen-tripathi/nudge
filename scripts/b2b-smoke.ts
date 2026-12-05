/**
 * Live check of B2B v2 end to end, in-process (no desk, no database): market-priced costs, the
 * real LLM strategist, and real Cognee memory in a scratch dataset that is deleted afterwards.
 *
 *   1. Acme Robotics negotiates a spot order        → facts written to memory
 *   2. Acme Automation (same group) asks for a 12-month frame agreement → the strategist gets a
 *      recall brief that includes what its parent company did in deal 1
 *
 *   pnpm b2b:smoke      (costs a few model calls and Cognee credits)
 */
import { ACME_PROFILE, FRAME_PROFILE } from "../src/shared/buyer-agent.ts";
import { buildRelationship, ordersFromHistory } from "../src/shared/relationship.ts";
import { SEED_BUYERS } from "../src/shared/seed-data.ts";
import { GovernedModel } from "../src/vault/governance.ts";
import { defaultMandate } from "../src/vault/mandate.ts";
import { defaultMarket } from "../src/vault/market.ts";
import { CogneeMemory, memoryConfig } from "../src/vault/memory.ts";
import { CogneeNegotiationMemory } from "../src/vault/recall.ts";
import { negotiate, transcript } from "../src/vault/test-harness.ts";

const model = new GovernedModel(process.env);
const { config } = memoryConfig(process.env);
if (model.route === "disabled" || !config) {
  console.error("Needs an LLM route (OPENROUTER_API_KEY) and Cognee (COGNEE_URL, COGNEE_API_KEY) in .dev.vars");
  process.exit(1);
}
const now = new Date();
const t0 = performance.now();
const t = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
const cognee = new CogneeMemory(config);
const scratchSeller = `smoke-${Date.now().toString(36)}`;
const memory = new CogneeNegotiationMemory(cognee, scratchSeller);
const market = defaultMarket(now);

function relationshipOf(buyerId: string) {
  const b = SEED_BUYERS.find((x) => x._id === buyerId)!;
  const members = b.group_id ? SEED_BUYERS.filter((x) => x.group_id === b.group_id) : [b];
  return buildRelationship(members.flatMap((x) => ordersFromHistory(x.history, "seller_northwind", now)), now, { group_id: b.group_id ?? null, group_name: b.group_name ?? null });
}

try {
  for (const [label, profile] of [
    ["Acme Robotics · spot order", ACME_PROFILE],
    ["Acme Automation · 12-month frame agreement", FRAME_PROFILE],
  ] as const) {
    const r = await negotiate(profile, defaultMandate(), {
      model: new GovernedModel(process.env),
      market,
      memory,
      relationship: relationshipOf(profile.buyer_id),
      dealId: `deal_smoke${Date.now().toString(36)}`,
      clock: () => now,
    });
    console.log(`━━ ${label} → ${r.last.status} ${t()}`);
    for (const line of transcript(r.history)) console.log(`  ${line}`);
    for (const res of r.responses) {
      const d = res.decision;
      if (d.strategist) console.log(`  · R${d.round_number} ${d.strategist.source}: ${d.strategist.summary}`);
      if (d.memory) console.log(`    memory: recalled=${d.memory.recalled} (${d.memory.brief_chars} chars), facts queued ${d.memory.facts_queued}`);
      if (d.market) console.log(`    market: inputs ${(d.market.cost_drift_pct * 100).toFixed(1)}% vs plan, tenure risk ${(d.market.tenure_risk_pct * 100).toFixed(1)}%, clause ${d.market.index_clause ?? "none"}`);
    }
    // Make deal 1's facts searchable before deal 2 recalls.
    await memory.flush();
    const ds = (await cognee.datasets()).find((d) => d.name === memory.datasetName);
    if (ds) await cognee.waitForDataset(ds.id);
    memory.invalidate();
    console.log(`  memory flushed + cognified ${t()}\n`);
  }
  const brief = await memory.recall({ deal_id: "deal_smoke_final", buyer_id: FRAME_PROFILE.buyer_id, group_id: "grp_acme", listing_title: "EG-200 Edge AI Gateway" });
  console.log(`━━ recall brief for the group now:\n${brief ?? "(none)"}\n`);
  for (const l of memory.log) console.log(`  ${l.at.slice(11, 19)} ${l.event}: ${l.detail}`);
} finally {
  const ds = (await cognee.datasets()).find((d) => d.name === memory.datasetName);
  if (ds) await cognee.deleteDataset(ds.id);
  console.log(`\n✓ scratch dataset ${memory.datasetName} deleted ${t()}`);
}
