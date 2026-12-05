/**
 * Runs the preset world's season and prints the event log, tender outcomes and party outlooks.
 *   pnpm season            default scenario
 *   pnpm season --calm     no shocks
 *   pnpm season --approve t_soc,t_assembly
 */
import { DEFAULT_SCENARIO, IPAD_HOLIDAY } from "../src/vault/world/presets.ts";
import { runSeason } from "../src/vault/world/season.ts";

const args = process.argv.slice(2);
const approve = args.find((a) => a.startsWith("--approve"))?.split("=")[1] ?? (args.includes("--approve") ? args[args.indexOf("--approve") + 1] : undefined);
const scenario = {
  ...DEFAULT_SCENARIO,
  shocks: args.includes("--calm") ? [] : DEFAULT_SCENARIO.shocks,
  approvals: approve ? approve.split(",") : DEFAULT_SCENARIO.approvals,
};

const r = await runSeason(IPAD_HOLIDAY, scenario);
const $ = (c: number | null | undefined) => (c == null ? "—" : `$${(c / 100).toFixed(2)}`);

console.log(`\n${r.world.name} · ${r.events.length} events · ${r.elapsed_ms} ms\n`);
let month = -1;
for (const e of r.events) {
  if (e.month !== month) {
    month = e.month;
    console.log(`M${e.month}  ${r.months[e.month]!.slice(0, 7)}`);
  }
  console.log(`   ${e.kind.padEnd(17)} ${e.summary}`);
}

console.log("\nTenders");
for (const t of r.tenders) {
  const rg = t.range;
  console.log(
    `  ${t.id.padEnd(16)} ${t.status.padEnd(10)} qty ${String(t.quantity ?? "—").padEnd(8)} range ${$(rg?.low)}–${$(rg?.high)} fair ${$(rg?.fair)} ceil ${$(rg?.ceiling)} budget ${$(rg?.budget)}  →  ${t.award ? `${t.award.bidder} ${$(t.award.terms.unit_price)} eff ${$(t.award.effective)} (${t.award.by})` : "—"}${t.settlement ? `  settled ${$(t.settlement.unit_price)}` : ""}`,
  );
  for (const b of t.bids) console.log(`      M${b.month} ${b.bidder.padEnd(16)} ${b.outcome.padEnd(10)} ${b.rounds.length}r  cost p50 ${$(b.seller_cost.p50)}  ${b.rounds.map((x) => `${$(x.buyer)}/${$(x.seller)}`).join(" ")}`);
}

console.log("\nOutlooks");
for (const o of r.outlooks) {
  const sells = o.selling.filter((s) => s.price !== null);
  if (!sells.length && !o.committed_spend) continue;
  console.log(`  ${o.party.padEnd(16)} spend ${$(o.committed_spend)} revenue ${$(o.committed_revenue)}`);
  for (const s of sells) console.log(`      ${s.title}: price ${$(s.price)} margin ${s.margin.map((m) => `${(m.p50 * 100).toFixed(0)}%`).join(" ")} realized ${s.realized_margin == null ? "—" : `${(s.realized_margin * 100).toFixed(1)}%`}`);
}
if (r.decisions.length) {
  console.log("\nDecisions");
  for (const d of r.decisions) console.log(`  ${d.tender}: ${d.reason}`);
}
