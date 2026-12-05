/**
 * End-to-end check of the vault's Cognee Cloud memory: auth, ingest + cognify, graph search, cleanup.
 * Uses a scratch dataset that is deleted afterwards. Costs a few Cognee credits.
 *
 *   pnpm memory:check
 */
import { CogneeMemory, memoryConfig } from "../src/vault/memory.ts";

const { config, status } = memoryConfig(process.env);
if (!config) {
  console.error(`✗ memory disabled: ${status.enabled ? "" : status.reason}`);
  process.exit(1);
}
const mem = new CogneeMemory(config);
const t = () => `${(performance.now() / 1000).toFixed(1)}s`;
const SCRATCH = `nudge-check-${Date.now().toString(36)}`;

// Clean up scratch datasets left by earlier (interrupted) checks.
for (const d of await mem.datasets()) if (d.name.startsWith("nudge-check-") || d.name === "nudge-probe") await mem.deleteDataset(d.id);
const existing = await mem.datasets();
console.log(`✓ authenticated to ${config.url} (${existing.length} datasets: ${existing.map((d) => d.name).join(", ") || "none"}) ${t()}`);

// Synthetic, structured facts of the kind the vault will write (no real buyer data).
const remembered = await mem.remember(SCRATCH, [
  "Buyer CHECK-CO (B2B, tier A). Q3 2026: ordered 120 units of EG-200 at $1,176/unit on Net-45; paid on day 44.",
  "Buyer CHECK-CO. Q4 2026: ordered 180 units (+50% QoQ). Accepted a 3.9% early-pay discount for Net-0 instead of a price cut.",
  "Buyer CHECK-CO conceded commitment length (12 to 6 months) before conceding price in two consecutive negotiations.",
], { wait: true });
console.log(`✓ remembered 3 facts into ${SCRATCH} (ingest + cognify: ${remembered.status}) ${t()}`);

const answer = await mem.search("How did CHECK-CO's order volume change quarter over quarter, and which lever did they accept instead of a price cut?", {
  datasets: [SCRATCH],
});
console.log(`✓ graph search ${t()}:\n  ${JSON.stringify(answer).slice(0, 600)}`);

const scratch = (await mem.datasets()).find((d) => d.name === SCRATCH);
if (scratch) {
  await mem.deleteDataset(scratch.id);
  console.log(`✓ deleted scratch dataset ${t()}`);
}
