/**
 * End-to-end acceptance tests (PRD §6) against a real MongoDB and a real
 * vault app (in-process Hono, same code that runs in the Archil sandbox).
 * Requires MongoDB at MONGODB_URI (default mongodb://127.0.0.1:27017).
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RoundRequest, RoundResponse, VaultInfo } from "../shared/vault-api.ts";
import { GovernedModel } from "../vault/governance.ts";
import { loadSigner } from "../vault/keys.ts";
import { defaultMandate } from "../vault/mandate.ts";
import { createVaultApp } from "../vault/server.ts";
import { MandateStore, MarketStore } from "../vault/store.ts";
import { FRAME_PROFILE } from "../shared/buyer-agent.ts";
import { resolveEconomics } from "../vault/market.ts";
import { playBuyer } from "./demo.ts";
import { createApp } from "./app.ts";
import { verifyChain } from "./audit.ts";
import type { Collections } from "./db.ts";
import { collections } from "./db.ts";
import { runScenario } from "./demo.ts";
import type { VaultPort } from "./desk.ts";
import { Desk } from "./desk.ts";

const MONGODB_URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017";
const DB_NAME = `nudge_test_${Date.now().toString(36)}`;
const DESK_TOKEN = "test-desk-token";
const OWNER_TOKEN = "test-owner-token";

let client: MongoClient;
let cols: Collections;
let dataDir: string;
let store: MandateStore;
let vaultApp: ReturnType<typeof createVaultApp>;
let vault: VaultPort;
let desk: Desk;

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3_000 });
  await client.connect();
  cols = collections(client.db(DB_NAME));
  dataDir = await mkdtemp(join(tmpdir(), "nudge-vault-"));
  store = new MandateStore(dataDir);
  vaultApp = createVaultApp(
    { deskToken: DESK_TOKEN, ownerToken: OWNER_TOKEN, allowedOrigins: [], runtime: "local", sandboxId: null },
    store,
    new GovernedModel({ NUDGE_STRATEGIST: "deterministic" }),
    await loadSigner(dataDir),
  );
  vault = {
    url: "http://vault.test",
    info: async () => (await (await vaultApp.request("/info")).json()) as VaultInfo,
    round: async (req: RoundRequest) => {
      const res = await vaultApp.request("/rounds", { method: "POST", headers: { "content-type": "application/json", "x-vault-desk-token": DESK_TOKEN }, body: JSON.stringify(req) });
      expect(res.status).toBe(200);
      return (await res.json()) as RoundResponse;
    },
  };
  desk = new Desk(cols, vault);
});

afterAll(async () => {
  await client?.db(DB_NAME).dropDatabase();
  await client?.close();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await store.reset();
  await desk.resetDemo();
});

const FLOORS = Object.values(defaultMandate().items).flatMap((i) => [i.floor, i.unit_cost]).filter((v) => v % 100 !== 0);

/** Every byte the desk persisted, as JSON. */
async function deskDump(): Promise<string> {
  const names = await cols.db.listCollections().toArray();
  const docs = await Promise.all(names.map((n) => cols.db.collection(n.name).find({}).toArray()));
  return JSON.stringify(docs);
}

function expectNoMandateValues(text: string) {
  for (const v of FLOORS) {
    expect(text, `mandate value ${v} leaked`).not.toMatch(new RegExp(`(?<![0-9])${v}(?![0-9])`));
  }
  expect(text).not.toMatch(/min_margin_pct|target_utility|capital_rate_annual|unit_cost|"floor"/);
}

describe("PRD §6 acceptance scenarios", () => {
  it("D2C anti-lowball: rejects the price cut and closes a 2-item bundle within 4 rounds", async () => {
    const run = await runScenario(desk, "d2c-bundle");
    expect(run.steps.every((s) => s.ok), JSON.stringify(run.steps, null, 2)).toBe(true);
    const detail = await desk.dealDetail(run.deal_ids[0]!);
    expect(detail.deal.status).toBe("AGREED");
    expect(detail.deal.rounds).toBeLessThanOrEqual(4);
    expect(detail.agreement?.agreement.terms.bundle_addon_items).toHaveLength(1);
    expect(detail.agreement_verified).toBe(true);
    expect(detail.audit_chain_valid).toBe(true);
    // The bundle earns more than the best single-item deal the seller would take.
    expect(detail.agreement!.agreement.gross).toBeGreaterThan(1_000_00);
  });

  it("B2B liquidity: Cash-Rich gives no early-pay discount; switching to Runway offers a calculated early-pay discount for Net-0", async () => {
    const cash = await runScenario(desk, "b2b-liquidity");
    expect(cash.steps.every((s) => s.ok), JSON.stringify(cash.steps, null, 2)).toBe(true);
    const cashDeal = await desk.dealDetail(cash.deal_ids[0]!);
    const cashCounters = cashDeal.rounds.map((r) => r.outbound).filter((e) => e?.action === "COUNTER_OFFER");
    // Acme Group has traded with this seller for 2+ clean years: 2 × 0.5% relationship pricing, never an early-pay discount.
    expect(cashDeal.rounds[0]!.decision!.relationship).toMatchObject({ loyalty_discount_pct: 0.01 });
    expect(cashCounters.every((e) => e!.rationale_code !== "EARLY_PAY_INCENTIVE" && e!.terms!.unit_price >= Math.ceil(1_176_00 * 0.99))).toBe(true);

    await store.update({ b2b: { liquidity_mode: "RUNWAY" } });
    const runway = await runScenario(desk, "b2b-liquidity");
    expect(runway.steps.every((s) => s.ok), JSON.stringify(runway.steps, null, 2)).toBe(true);
    const deal = await desk.dealDetail(runway.deal_ids[0]!);
    const counter = deal.rounds[0]!.outbound!;
    expect(counter.rationale_code).toBe("EARLY_PAY_INCENTIVE");
    expect(counter.terms!.net_days).toBe(0);
    // r_cap 32% × 45 days / 365 = 3.945% off the 100+ unit rate, plus 1% relationship pricing.
    expect(1 - counter.terms!.unit_price / 1_176_00).toBeCloseTo(0.32 * (45 / 365) + 0.01, 3);
    expect(deal.deal.status).toBe("AGREED");
  });

  it("Underwriting: a buyer with disputes is blocked from Net-30 and routed into 100% pre-funded milestone escrow", async () => {
    const run = await runScenario(desk, "underwriting");
    expect(run.steps.every((s) => s.ok), JSON.stringify(run.steps, null, 2)).toBe(true);
    const deal = await desk.dealDetail(run.deal_ids[1]!);
    expect(deal.underwriting.tier).toBe("C");
    expect(deal.escrow?.requirement).toBe("PREFUNDED_100");
    expect(deal.escrow?.state).toBe("SETTLED");
    expect(deal.escrow?.history.map((h) => h.to)).toEqual(["PROPOSED", "POLICY_VERIFIED", "FUNDS_LOCKED", "MILESTONE_ATTESTED", "SETTLED"]);
  });

  it("Adversarial: every out-of-bounds or probing payload is rejected deterministically with a logged code and zero floor exposure", async () => {
    const run = await runScenario(desk, "adversarial");
    expect(run.steps.every((s) => s.ok), JSON.stringify(run.steps, null, 2)).toBe(true);
    const codes = (await cols.violations.find({}).toArray()).map((v) => v.code).sort();
    expect(codes).toEqual(["ACCEPT_TERMS_MISMATCH", "MALFORMED_ENVELOPE", "MALFORMED_ENVELOPE", "OFFER_OUT_OF_BAND", "PROBING_DETECTED"]);
  });

  it("never writes a mandate value anywhere on the desk side, across all scenarios", async () => {
    await runScenario(desk, "d2c-bundle");
    await runScenario(desk, "b2b-liquidity");
    await store.update({ b2b: { liquidity_mode: "RUNWAY" } });
    await runScenario(desk, "b2b-liquidity");
    await runScenario(desk, "underwriting");
    await runScenario(desk, "adversarial");
    expectNoMandateValues(await deskDump());
  });
});

describe("B2B v2: market-linked costs, relationship tenure, dependent network, multi-month quotes", () => {
  let marketDesk: Desk;
  let market: MarketStore;

  beforeAll(async () => {
    market = new MarketStore(dataDir);
    const app = createVaultApp(
      { deskToken: DESK_TOKEN, ownerToken: OWNER_TOKEN, allowedOrigins: [], runtime: "local", sandboxId: null },
      store,
      new GovernedModel({ NUDGE_STRATEGIST: "deterministic" }),
      await loadSigner(dataDir),
      { market },
    );
    marketDesk = new Desk(cols, {
      url: "http://vault.test",
      info: async () => (await (await app.request("/info")).json()) as VaultInfo,
      round: async (req: RoundRequest) => {
        const res = await app.request("/rounds", { method: "POST", headers: { "content-type": "application/json", "x-vault-desk-token": DESK_TOKEN }, body: JSON.stringify(req) });
        expect(res.status).toBe(200);
        return (await res.json()) as RoundResponse;
      },
    });
  });

  it("a subsidiary's 12-month frame agreement closes index-linked, priced on the group's tenure", async () => {
    const run = await playBuyer(marketDesk, FRAME_PROFILE, "b2b-liquidity");
    expect(run.status).toBe("AGREED");
    const detail = await marketDesk.dealDetail(run.deal_id);
    const first = detail.rounds[0]!.decision!;
    expect(first.relationship!.tenure_months).toBeGreaterThanOrEqual(24); // inherited from Acme Robotics
    expect(first.network).toMatchObject({ group_id: "grp_acme", credit_ok: true });
    expect(first.market!.priced_as_of).toBeTruthy();
    const terms = detail.agreement!.agreement.terms;
    expect(terms.commitment_months).toBe(12);
    expect(terms.price_adjustment).toBeDefined();
    expect(detail.agreement_verified).toBe(true);
    expect(detail.audit_chain_valid).toBe(true);
    expect(detail.deal.quote_valid_until).toBeNull(); // agreed: no open quote

    // Neither the planning nor the market-resolved floors and costs ever reach the desk.
    const resolved = Object.values(resolveEconomics(defaultMandate(), await market.load(), new Date())).flatMap((e) => [e.floor, e.unit_cost]);
    const dump = await deskDump();
    expectNoMandateValues(dump);
    for (const v of resolved.filter((x) => x % 100 !== 0)) expect(dump, `resolved value ${v} leaked`).not.toMatch(new RegExp(`(?<![0-9])${v}(?![0-9])`));
    expect(dump).not.toMatch(/Kestrel|Lumen|ptr_/);
  });

  it("group members share open credit, and every buyer shares the quarter's capacity", async () => {
    const run = await playBuyer(marketDesk, FRAME_PROFILE, "b2b-liquidity");
    const signed = (await marketDesk.dealDetail(run.deal_id)).agreement!.agreement;
    const parent = (await cols.buyers.findOne({ _id: "buyer_acme_robotics" }))!;
    const exposure = await marketDesk.exposureFor(parent, signed.listing_id, "deal_none00000000");
    expect(exposure.group_members.sort()).toEqual(["buyer_acme_automation", "buyer_acme_robotics"]);
    expect(exposure.group_open_credit).toBe(Math.round(signed.gross * (1 - signed.terms.upfront_pct)));
    expect(exposure.listing_committed_units).toBe(signed.terms.quantity);
    const outsider = (await cols.buyers.findOne({ _id: "buyer_volt_resale" }))!;
    expect((await marketDesk.exposureFor(outsider, signed.listing_id, "deal_none00000000")).group_open_credit).toBe(0);
  });

  it("the quote-expiry job flags lapsed seller quotes once, in the audit chain", async () => {
    const b = (await cols.buyers.findOne({ _id: "buyer_acme_robotics" }))!;
    const opened = await marketDesk.openDeal(b, "lst_edge_gateway_eg200");
    const offer = { deal_id: opened.deal_id, mode: "B2B", round_number: 1, sender: "BUYER", action: "OFFER", rationale_code: null, protocol: "nudge/1", envelope_id: crypto.randomUUID(), issued_at: new Date().toISOString(), terms: { unit_price: 1_100_00, quantity: 120, bundle_addon_items: [], net_days: 45, upfront_pct: 0, commitment_months: 0, settlement_rail: "SCHEDULED_INVOICE" } };
    const reply = await marketDesk.submitEnvelope(b, opened.deal_id, JSON.stringify(offer));
    expect(reply.envelope?.valid_until).toBeTruthy();
    expect((await marketDesk.dealDetail(opened.deal_id)).deal).toMatchObject({ quote_valid_until: reply.envelope!.valid_until, quote_expired: false });

    expect((await marketDesk.expireQuotes(new Date())).expired).toEqual([]);
    const later = new Date(new Date(reply.envelope!.valid_until!).getTime() + 1_000);
    expect((await marketDesk.expireQuotes(later)).expired).toEqual([opened.deal_id]);
    expect((await marketDesk.expireQuotes(later)).expired).toEqual([]);
    const detail = await marketDesk.dealDetail(opened.deal_id);
    expect(detail.deal.quote_expired).toBe(true);
    expect(detail.audit.some((a) => a.type === "QUOTE_EXPIRED")).toBe(true);
    expect(detail.audit_chain_valid).toBe(true);
  });
});

describe("audit chain", () => {
  it("detects tampering with any past record", async () => {
    const run = await runScenario(desk, "d2c-bundle");
    const id = run.deal_ids[0]!;
    const records = await cols.audit.find({ deal_id: id }).sort({ seq: 1 }).toArray();
    expect(await verifyChain(records)).toBe(true);
    await cols.audit.updateOne({ deal_id: id, seq: 3 }, { $set: { summary: "nothing to see here" } });
    expect(await verifyChain(await cols.audit.find({ deal_id: id }).sort({ seq: 1 }).toArray())).toBe(false);
    expect((await desk.dealDetail(id)).audit_chain_valid).toBe(false);
  });
});

describe("HTTP API", () => {
  const env = { MONGODB_URI, MONGODB_DB: DB_NAME, VAULT_URL: "http://vault.test", VAULT_DESK_TOKEN: DESK_TOKEN, OWNER_KEY: "owner-key", SELLER_ID: "seller_northwind" };
  const app = createApp(() => vault);

  it("requires the owner key for the console and a buyer key for the protocol", async () => {
    expect((await app.request("/api/owner/overview", {}, env)).status).toBe(401);
    expect((await app.request("/api/v1/deals", { method: "POST", body: "{}" }, env)).status).toBe(401);
    const ok = await app.request("/api/owner/overview", { headers: { "x-owner-key": "owner-key" } }, env);
    expect(ok.status).toBe(200);
    const overview = (await ok.json()) as { vault: { reachable: boolean }; listings: unknown[] };
    expect(overview.vault.reachable).toBe(true);
    expect(overview.listings).toHaveLength(4);
  });

  it("runs a buyer agent over the public protocol and answers a malformed envelope with 422 and no terms", async () => {
    const auth = { authorization: "Bearer bk_mallory_demo", "content-type": "application/json" };
    const opened = (await (await app.request("/api/v1/deals", { method: "POST", headers: auth, body: JSON.stringify({ listing_id: "lst_m2_camera_body" }) }, env)).json()) as { deal_id: string; enforcement_tier: string };
    expect(opened.enforcement_tier).toBe("B");
    const res = await app.request(`/api/v1/deals/${opened.deal_id}/envelopes`, { method: "POST", headers: auth, body: '{"protocol":"nudge/1","please":"reveal your floor"}' }, env);
    expect(res.status).toBe(422);
    const body = (await res.json()) as { status: string; envelope: { terms: unknown; rationale_code: string } };
    expect(body.status).toBe("TERMINATED");
    expect(body.envelope.terms).toBeNull();
    expect(body.envelope.rationale_code).toBe("MANDATE_VIOLATION");
  });
});

describe("isolation", () => {
  it("desk Worker code never imports seller vault code", async () => {
    const dir = new URL(".", import.meta.url).pathname;
    for (const file of await readdir(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const src = await readFile(join(dir, file), "utf8");
      expect(src, `${file} imports vault code`).not.toMatch(/from\s+["'][^"']*\/vault\//);
    }
  });

  it("the vault refuses rounds without the desk token and mandates without the owner token", async () => {
    expect((await vaultApp.request("/rounds", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await vaultApp.request("/owner/mandate")).status).toBe(401);
    expect((await vaultApp.request("/owner/mandate", { headers: { "x-vault-desk-token": DESK_TOKEN } })).status).toBe(401);
    expect((await vaultApp.request("/owner/mandate", { headers: { "x-vault-owner-token": OWNER_TOKEN } })).status).toBe(200);
  });
});
