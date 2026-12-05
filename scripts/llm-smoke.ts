/**
 * Live check of the LLM strategist: runs B2B negotiations in-process (no database, no desk)
 * with the real model route from .dev.vars and prints each round plus the governed model calls.
 *
 *   pnpm llm:smoke
 */
import { ACME_PROFILE, VOLT_PROFILE } from "../src/shared/buyer-agent.ts";
import { GovernedModel } from "../src/vault/governance.ts";
import { defaultMandate } from "../src/vault/mandate.ts";
import { negotiate, transcript } from "../src/vault/test-harness.ts";

const model = new GovernedModel(process.env);
console.log(`route ${model.route} · model ${model.model}\n`);
if (model.route === "disabled") {
  console.error("No LLM route: set OPENROUTER_API_KEY (or CODER_AI_GATEWAY_URL + CODER_SESSION_TOKEN) in .dev.vars");
  process.exit(1);
}

for (const [label, profile, mode] of [
  ["Acme · Runway", ACME_PROFILE, "RUNWAY"],
  ["Volt · tier C", VOLT_PROFILE, "CASH_RICH"],
] as const) {
  const mandate = defaultMandate();
  mandate.b2b.liquidity_mode = mode;
  const r = await negotiate(profile, mandate, { model: new GovernedModel(process.env), dealId: `deal_smoke${Date.now().toString(36)}` });
  console.log(`━━ ${label} → ${r.last.status}`);
  for (const line of transcript(r.history)) console.log("  " + line);
  for (const res of r.responses) {
    for (const c of res.model_calls) {
      console.log(`  · R${c.round_number} ${c.route} ${c.model} ${c.outcome}${c.detail ? ` (${c.detail})` : ""} ${c.latency_ms}ms in=${c.input_tokens} out=${c.output_tokens} → ${res.decision?.strategist?.source ?? "-"}: ${res.decision?.strategist?.summary ?? ""}`);
    }
  }
  console.log();
}
