import { describe, expect, it } from "vitest";
import { buildRelationship, ordersFromHistory } from "../shared/relationship.ts";
import { seedListings, SEED_BUYERS, statsFromHistory } from "../shared/seed-data.ts";
import { underwrite } from "../shared/underwriting.ts";
import { defaultMandate } from "./mandate.ts";
import { defaultMarket } from "./market.ts";
import type { SimulationInput } from "./simulate.ts";
import { simulate, SimulationRequest } from "./simulate.ts";
import { deterministicModel, NOW } from "./test-harness.ts";

const base = () => ({ mandate: defaultMandate(), market: defaultMarket(NOW), model: deterministicModel() });

/** What the console composes from the desk's persona and listing records. */
function request(buyerId: string, extra: Partial<SimulationInput> = {}) {
  const b = SEED_BUYERS.find((x) => x._id === buyerId)!;
  const members = b.group_id ? SEED_BUYERS.filter((x) => x.group_id === b.group_id) : [b];
  const uw = underwrite(statsFromHistory(b.history));
  return SimulationRequest.parse({
    buyer: { buyer_id: b._id, config: b.agent },
    listing: seedListings(NOW).find((l) => l._id === b.agent.listing_id)!,
    underwriting: { tier: uw.tier, stats: uw.stats },
    relationship: buildRelationship(
      members.flatMap((x) => ordersFromHistory(x.history, "seller_northwind", NOW)),
      NOW,
      { group_id: b.group_id, group_name: b.group_name },
    ),
    group_members: members.map((x) => x._id),
    ...extra,
  });
}

describe("what-if simulator", () => {
  it("plays a frame agreement against the live mandate and market", async () => {
    const r = await simulate(base(), request("buyer_acme_automation"), NOW);
    expect(r.outcome).toBe("AGREED");
    expect(r.relationship?.group_id).toBe("grp_acme");
    expect(r.final_terms?.commitment_months).toBe(12);
    expect(r.rounds.length).toBeGreaterThan(1);
    expect(r.model_calls).toBe(0);
  });

  it("applies the scenario to this run only", async () => {
    const b = base();
    const shocked = await simulate(b, request("buyer_acme_robotics", { scenario: { input_shock_pct: 0.3 } }), NOW);
    expect(shocked.economics!.unit_cost).toBeGreaterThan(shocked.economics!.baseline_unit_cost);
    expect(b.mandate.version).toBe(defaultMandate().version);
  });

  it("refuses credit when the group is at its limit", async () => {
    const m = defaultMandate();
    const r = await simulate(base(), request("buyer_acme_robotics", { scenario: { group_open_credit: m.group_credit_limit } }), NOW);
    expect(r.rounds.map((x) => x.seller?.rationale_code)).toContain("CREDIT_LIMIT");
  });

  it("answers what-ifs: the spot buyer walks in Cash-Rich but closes in Runway", async () => {
    const cashRich = await simulate(base(), request("buyer_acme_robotics"), NOW);
    expect(cashRich.outcome).toBe("CLOSED");
    const runway = await simulate(base(), request("buyer_acme_robotics", { scenario: { mandate: { liquidity_mode: "RUNWAY" } } }), NOW);
    expect(runway.outcome).toBe("AGREED");
    expect(runway.final_terms?.net_days).toBe(0);
  });

  it("runs an edited persona brief, e.g. a buyer with a higher budget", async () => {
    const b = SEED_BUYERS.find((x) => x._id === "buyer_acme_robotics")!;
    const r = await simulate(base(), request(b._id, { buyer: { buyer_id: b._id, config: { ...b.agent, max_effective_unit: 1_200_00 } } }), NOW);
    expect(r.outcome).toBe("AGREED");
  });
});
