import { describe, expect, it } from "vitest";
import { deterministicModel, NOW } from "./test-harness.ts";
import { defaultMandate } from "./mandate.ts";
import { defaultMarket } from "./market.ts";
import { simulate, SimulationRequest } from "./simulate.ts";

const base = () => ({ mandate: defaultMandate(), market: defaultMarket(NOW), model: deterministicModel() });

describe("what-if simulator", () => {
  it("plays a frame agreement against the live mandate and market", async () => {
    const r = await simulate(base(), SimulationRequest.parse({ persona: "frame_12m" }), NOW);
    expect(r.outcome).toBe("AGREED");
    expect(r.relationship?.group_id).toBe("grp_acme");
    expect(r.final_terms?.commitment_months).toBe(12);
    expect(r.rounds.length).toBeGreaterThan(1);
    expect(r.model_calls).toBe(0);
  });

  it("applies the scenario to this run only", async () => {
    const b = base();
    const shocked = await simulate(b, SimulationRequest.parse({ persona: "acme_spot", scenario: { input_shock_pct: 0.3 } }), NOW);
    expect(shocked.economics!.unit_cost).toBeGreaterThan(shocked.economics!.baseline_unit_cost);
    expect(b.mandate.version).toBe(defaultMandate().version);
  });

  it("refuses credit when the group is at its limit", async () => {
    const m = defaultMandate();
    const r = await simulate(base(), SimulationRequest.parse({ persona: "acme_spot", scenario: { group_open_credit: m.b2b.group_credit_limit } }), NOW);
    const codes = r.rounds.map((x) => x.seller?.rationale_code);
    expect(codes).toContain("CREDIT_LIMIT");
  });

  it("answers what-ifs: the spot buyer walks in Cash-Rich but closes in Runway", async () => {
    const cashRich = await simulate(base(), SimulationRequest.parse({ persona: "acme_spot" }), NOW);
    expect(cashRich.outcome).toBe("CLOSED");
    const runway = await simulate(base(), SimulationRequest.parse({ persona: "acme_spot", scenario: { mandate: { b2b: { liquidity_mode: "RUNWAY" } } } }), NOW);
    expect(runway.outcome).toBe("AGREED");
    expect(runway.final_terms?.net_days).toBe(0);
  });
});
