/**
 * Run the four PRD acceptance demos against a running desk + vault and print the
 * results in the terminal.
 *
 *   pnpm vault & pnpm dev          # in other terminals
 *   pnpm demo                      # all scenarios
 *   pnpm demo adversarial          # one scenario
 *   DESK_URL=https://nudge.example.workers.dev OWNER_KEY=... VAULT_URL=... VAULT_OWNER_TOKEN=... pnpm demo
 */
import type { DealDetail, DemoRun, DemoScenario } from "../src/shared/desk-api.ts";
import { DEMO_SCENARIOS } from "../src/shared/desk-api.ts";

const env = process.env;
const DESK = (env.DESK_URL ?? "http://localhost:5173").replace(/\/$/, "");
const VAULT = (env.VAULT_URL ?? "http://127.0.0.1:8788").replace(/\/$/, "");
const OWNER_KEY = env.OWNER_KEY ?? "dev-owner-key";
const VAULT_OWNER = env.VAULT_OWNER_TOKEN ?? "dev-owner-token";

const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  amber: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};
const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function call<T>(base: string, path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`${base}${path}`, { ...init, headers: { "content-type": "application/json", ...init.headers } });
  const body = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${res.status}: ${body.slice(0, 300)}`);
  return JSON.parse(body) as T;
}
const desk = <T>(path: string, method = "GET") => call<T>(DESK, `/api/owner${path}`, { method, headers: { "x-owner-key": OWNER_KEY } });
const vault = <T>(path: string, body: unknown) =>
  call<T>(VAULT, `/owner/mandate${path}`, { method: "POST", body: JSON.stringify(body), headers: { "x-vault-owner-token": VAULT_OWNER } });

async function printDeal(id: string) {
  const d = await desk<DealDetail>(`/deals/${id}`);
  console.log(`  ${c.bold(id)}  ${d.deal.listing_id} · buyer ${d.deal.buyer_id} · tier ${d.underwriting.tier} · ${d.deal.status}`);
  for (const r of d.rounds) {
    const show = (side: string, e: typeof r.inbound | null) => {
      if (!e) return;
      const t = e.terms;
      const terms = t
        ? `${t.quantity}× ${usd(t.unit_price)}${t.bundle_addon_items.length ? ` + ${t.bundle_addon_items.map((a) => `${a.listing_id.replace("lst_", "")} ${usd(a.unit_price)}`).join(", ")}` : ""} · Net-${t.net_days} · ${Math.round(t.upfront_pct * 100)}% upfront${t.commitment_months ? ` · ${t.commitment_months}mo` : ""} · ${t.settlement_rail}`
        : "—";
      const tag = side === "buyer" ? c.dim("buyer ") : c.cyan("seller");
      console.log(`    R${r.round_number} ${tag} ${e.action.padEnd(13)} ${terms}${e.rationale_code ? c.amber(`  [${e.rationale_code}]`) : ""}`);
    };
    show("buyer", r.inbound);
    show("seller", r.outbound);
  }
  if (d.agreement) console.log(`    ${c.green("✓ signed")} gross ${usd(d.agreement.agreement.gross)} · escrow ${d.agreement.agreement.escrow} · signature ${d.agreement_verified ? "verified" : c.red("INVALID")}`);
  if (d.escrow) console.log(`    escrow ${d.escrow.history.map((h) => h.to).join(" → ")}`);
  for (const v of d.violations) console.log(`    ${c.red("✗ " + v.code)} ${c.dim(v.detail ?? "")}`);
  console.log(`    audit chain ${d.audit_chain_valid ? c.green("intact") : c.red("BROKEN")} (${d.audit.length} records)`);
}

async function run(scenario: DemoScenario) {
  console.log(`\n${c.bold("━━ " + scenario + " " + "━".repeat(Math.max(0, 60 - scenario.length)))}`);
  if (scenario === "b2b-liquidity") {
    for (const mode of ["CASH_RICH", "RUNWAY"] as const) {
      await vault("/liquidity", { mode });
      console.log(c.dim(`  vault liquidity mode → ${mode}`));
      await runOnce(scenario);
    }
    await vault("/liquidity", { mode: "CASH_RICH" });
    return;
  }
  await runOnce(scenario);
}

async function runOnce(scenario: DemoScenario) {
  const started = performance.now();
  const r = await desk<DemoRun>(`/demo/${scenario}`, "POST");
  console.log(`  ${r.headline} ${c.dim(`(${Math.round(performance.now() - started)} ms)`)}`);
  for (const s of r.steps) console.log(`  ${s.ok ? c.green("✓") : c.red("✗")} ${s.label} ${c.dim(s.detail)}`);
  for (const id of r.deal_ids) await printDeal(id);
  if (!r.steps.every((s) => s.ok)) process.exitCode = 1;
}

const wanted = process.argv.slice(2);
const scenarios = (wanted.length ? wanted : [...DEMO_SCENARIOS]) as DemoScenario[];
for (const s of scenarios) if (!DEMO_SCENARIOS.includes(s)) throw new Error(`unknown scenario ${s}; one of ${DEMO_SCENARIOS.join(", ")}`);

try {
  await desk("/demo/reset", "POST");
  for (const s of scenarios) await run(s);
} catch (error) {
  console.error(c.red(error instanceof Error ? error.message : String(error)));
  console.error(c.dim(`desk ${DESK} · vault ${VAULT}. Is \`pnpm vault\` and \`pnpm dev\` running?`));
  process.exit(1);
}
