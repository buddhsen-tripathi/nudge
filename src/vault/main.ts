/**
 * Vault entrypoint. Locally: `pnpm vault`. In production this runs as a
 * supervised service inside the seller's Archil sandbox (deploy/archil).
 */
import { serve } from "@hono/node-server";
import { GovernedModel } from "./governance.ts";
import { CogneeMemory, memoryConfig } from "./memory.ts";
import { loadSigner } from "./keys.ts";
import { CogneeNegotiationMemory } from "./recall.ts";
import { createVaultApp } from "./server.ts";
import { MandateStore, MarketStore } from "./store.ts";
import { RunStore } from "./world/runs.ts";
import { SeasonMemory } from "./world/season-memory.ts";
import { webSearchFrom } from "./web-search.ts";

const env = process.env;
const dataDir = env.VAULT_DATA_DIR ?? ".vault-data";
const port = Number(env.VAULT_PORT ?? 8788);
const deskToken = env.VAULT_DESK_TOKEN ?? "dev-desk-token";
const ownerToken = env.VAULT_OWNER_TOKEN ?? "dev-owner-token";
const runtime = env.ARCHIL_SANDBOX_ID ? "archil-sandbox" : "local";

if (runtime === "archil-sandbox" && (deskToken.startsWith("dev-") || ownerToken.startsWith("dev-"))) {
  console.error("Refusing to start in a sandbox with development tokens. Set VAULT_DESK_TOKEN and VAULT_OWNER_TOKEN.");
  process.exit(1);
}

const store = new MandateStore(dataDir);
const mandate = await store.load();
const market = new MarketStore(dataDir);
await market.load();
const signer = await loadSigner(dataDir);
const model = new GovernedModel(env);
const { config: memoryCfg, status: memory } = memoryConfig(env);
const cognee = memoryCfg ? new CogneeMemory(memoryCfg) : null;
const negotiationMemory = cognee ? new CogneeNegotiationMemory(cognee, mandate.seller_id) : null;
const seasonMemory = cognee ? new SeasonMemory(cognee) : null;

const app = createVaultApp(
  {
    deskToken,
    ownerToken,
    allowedOrigins: (env.VAULT_ALLOWED_ORIGINS ?? "http://localhost:5173").split(",").map((s) => s.trim()),
    runtime,
    sandboxId: env.ARCHIL_SANDBOX_ID ?? null,
    memory,
  },
  store,
  model,
  signer,
  { market, memory: negotiationMemory, seasonMemory, runs: new RunStore(dataDir), search: webSearchFrom(env) },
);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`nudge vault listening on :${info.port} (${runtime}); model route: ${model.route} (${model.model}); key ${signer.publicKeyHex.slice(0, 16)}…; memory: ${memory.enabled ? `cognee-cloud (${memory.host}, dataset ${negotiationMemory?.datasetName})` : `off (${memory.reason})`}`);
});

// Write queued memory facts before exiting.
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    void (negotiationMemory?.flush() ?? Promise.resolve()).finally(() => process.exit(0));
  });
}
