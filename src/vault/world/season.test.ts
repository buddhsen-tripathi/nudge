import { beforeAll, describe, expect, it } from "vitest";
import type { SeasonResult } from "../../shared/world-api.ts";
import { DEFAULT_SCENARIO, IPAD_HOLIDAY } from "./presets.ts";
import { estimate, projectCost, projectFeed } from "./projection.ts";
import { runSeason } from "./season.ts";

const tender = (r: SeasonResult, id: string) => r.tenders.find((t) => t.id === id)!;
const events = (r: SeasonResult, kind: string, tenderId?: string) => r.events.filter((e) => e.kind === kind && (!tenderId || e.tender === tenderId));

describe("projection", () => {
  // Two correlated series and a third that follows the first a month later.
  const book = (() => {
    let a = 100_00;
    let b = 50_00;
    let c = 20_00;
    let prevA = 0;
    const r = (k: number) => Math.sin(k * 12.9898) * 43758.5453 - Math.floor(Math.sin(k * 12.9898) * 43758.5453) - 0.5;
    const obs: Record<string, Array<{ at: string; value: number }>> = { a: [], b: [], c: [] };
    for (let k = 0; k <= 36; k++) {
      const at = new Date(Date.UTC(2024, k, 1)).toISOString();
      const ra = 0.08 * r(k);
      a *= Math.exp(ra);
      b *= Math.exp(0.8 * ra + 0.02 * r(k + 100));
      c *= Math.exp(0.9 * prevA + 0.01 * r(k + 200));
      prevA = ra;
      obs.a!.push({ at, value: a });
      obs.b!.push({ at, value: b });
      obs.c!.push({ at, value: c });
    }
    const feeds = Object.fromEntries(Object.entries(obs).map(([id, observations]) => [id, { id, kind: "INDEX" as const, name: id, unit: "u", observations }]));
    return { version: 1, updated_at: obs.a!.at(-1)!.at, feeds };
  })();
  const at = new Date(Date.UTC(2027, 0, 1));
  const est = estimate(book, at);

  it("estimates correlation and lead–lag from history", () => {
    expect(est.corr("a", "b")).toBeGreaterThan(0.9);
    expect(Math.abs(est.corr("a", "c"))).toBeLessThan(0.5);
    expect(est.leads.get("c")?.some((l) => l.lead === "a" && l.beta > 0.5)).toBe(true);
  });

  it("widens with horizon; prices a leader's last move into its follower", () => {
    const near = projectFeed(est, "a", 1);
    const far = projectFeed(est, "a", 9);
    expect(far.p90 / far.p10).toBeGreaterThan(near.p90 / near.p10);
    expect(projectFeed(est, "a", 0).p50).toBeCloseTo(est.spot.get("a")!, 6);
    const c = projectFeed(est, "c", 1);
    expect(Math.sign(c.catchup)).toBe(Math.sign(est.last.get("a")!));
  });

  it("gives a cost on uncorrelated inputs a narrower band than on correlated ones", () => {
    const corr = projectCost(est, 0, [{ feed: "a", qty: 1 }, { feed: "b", qty: 2 }], 6);
    const mixed = projectCost(est, 0, [{ feed: "a", qty: 1 }, { feed: "c", qty: 5 }], 6);
    const width = (x: { p10: number; p50: number; p90: number }) => (x.p90 - x.p10) / x.p50;
    expect(width(corr)).toBeGreaterThan(width(mixed));
  });
});

describe("season", () => {
  let base: SeasonResult;
  let approved: SeasonResult;
  beforeAll(async () => {
    base = await runSeason(IPAD_HOLIDAY, DEFAULT_SCENARIO);
    approved = await runSeason(IPAD_HOLIDAY, { ...DEFAULT_SCENARIO, approvals: ["t_soc"] });
  });

  it("is deterministic for a world and scenario", async () => {
    const again = await runSeason(IPAD_HOLIDAY, DEFAULT_SCENARIO);
    expect(again.events).toEqual(base.events);
    expect(again.tenders.map((t) => t.award?.terms.unit_price ?? null)).toEqual(base.tenders.map((t) => t.award?.terms.unit_price ?? null));
  });

  it("awards the retail order on autopilot inside the buyer's projected range", () => {
    const t = tender(base, "t_costco_ipad");
    expect(t.award?.bidder).toBe("apple");
    expect(t.award?.by).toBe("autopilot");
    expect(t.award!.effective).toBeLessThanOrEqual(t.range!.high * 1.005);
    expect(t.status).toBe("DELIVERED");
  });

  it("sizes dependent tenders from the award they follow", () => {
    const costco = tender(base, "t_costco_ipad").quantity!;
    expect(tender(base, "t_display").quantity).toBe(Math.round(costco * 1.03));
    expect(tender(base, "t_soc").quantity).toBe(Math.round(costco * 1.02));
    expect(tender(base, "t_display").issued_month).toBeGreaterThanOrEqual(tender(base, "t_costco_ipad").award!.month);
  });

  it("books a pilot, rules out a supplier that fails it and falls back to the runner-up", () => {
    const t = tender(base, "t_display");
    expect(events(base, "PILOT_FAILED", "t_display").map((e) => e.party)).toEqual(["lg_display"]);
    expect(t.excluded).toContain("lg_display");
    expect(t.award?.bidder).toBe("samsung_display");
    expect(t.award?.pilot?.passed).toBe(true);
    const failed = events(base, "PILOT_FAILED", "t_display")[0]!.month;
    expect(events(base, "AWARDED", "t_display")[0]!.month).toBeGreaterThan(failed);
  });

  it("escalates a single-source quote above the range and blocks what depends on it", () => {
    expect(tender(base, "t_soc").status).toBe("ESCALATED");
    expect(base.decisions.map((d) => d.tender)).toEqual(["t_soc"]);
    // Either a quote above the range (inside budget) or no quote inside budget at all: both need the operator.
    const d = base.decisions[0]!;
    if (d.quote !== null) {
      expect(d.quote).toBeGreaterThan(d.range!.high);
      expect(d.quote).toBeLessThanOrEqual(d.range!.budget);
    } else expect(d.reason).toMatch(/budget/);
    expect(tender(base, "t_assembly").status).toBe("BLOCKED");
    // Freight is booked month by month against the retail order, not the blocked assembly.
    expect(tender(base, "t_freight_sep").status).toBe("DELIVERED");
  });

  it("buys each input on its own cycle, so every month until the season closes has a negotiation", () => {
    const H = IPAD_HOLIDAY.horizon_months;
    const months = new Set(base.tenders.flatMap((t) => t.bids.map((b) => b.month)));
    for (let m = 0; m < H; m++) expect(months.has(m), `M${m}`).toBe(true);
    const q3 = tender(base, "t_memory_q3");
    const q4 = tender(base, "t_memory_q4");
    expect(q3.series).toBe("memory");
    expect(q4.issued_month!).toBeGreaterThan(q3.issued_month!);
    // Each tranche is projected for its own delivery window: the later quarter is further out and wider.
    const width = (t: typeof q3) => (t.range!.high - t.range!.low) / t.range!.fair;
    expect(width(q4)).toBeGreaterThan(width(q3));
  });

  it("links volatile inputs to their index and re-prices them on a shock", () => {
    // DRAM jumps in M4: the Q3 contract prices it in at signing, the Q4 contract settles above its signed price.
    const q3 = tender(base, "t_memory_q3");
    const q4 = tender(base, "t_memory_q4");
    expect(q4.award?.terms.price_adjustment?.index_id).toBe("idx_dram_8gb");
    expect(q4.award!.terms.unit_price).toBeGreaterThan(q3.award!.terms.unit_price);
    expect(q4.settlement!.index_adjustment_pct).toBeGreaterThan(0);
  });

  it("runs the whole chain to delivery once the operator approves the escalation", () => {
    expect(tender(approved, "t_soc").award?.by).toBe("operator");
    expect(approved.decisions).toEqual([]);
    for (const t of approved.tenders) expect(t.status, t.id).toBe("DELIVERED");
    const assembly = tender(approved, "t_assembly");
    expect(assembly.issued_month).toBeGreaterThanOrEqual(tender(approved, "t_soc").award!.month);
    expect(assembly.issued_month).toBeGreaterThanOrEqual(tender(approved, "t_display").award!.month);
    const freight = tender(approved, "t_freight_sep");
    expect(freight.award?.terms.price_adjustment?.index_id).toBe("idx_container_freight");
    expect(freight.settlement!.index_adjustment_pct).not.toBe(0);
  });

  it("projects each seller's margin and settles every delivered contract", () => {
    const apple = approved.outlooks.find((o) => o.party === "apple")!;
    const ipad = apple.selling[0]!;
    expect(ipad.price).toBe(tender(approved, "t_costco_ipad").award!.terms.unit_price);
    expect(ipad.realized_margin).not.toBeNull();
    expect(ipad.cost).toHaveLength(IPAD_HOLIDAY.horizon_months + 1);
    for (const b of ipad.cost) expect(b.p10).toBeLessThanOrEqual(b.p90);
    const sold = approved.tenders.filter((t) => t.award?.bidder === "apple").reduce((s, t) => s + t.settlement!.gross, 0);
    expect(apple.committed_revenue).toBe(sold);
  });

  it("competing suppliers concede round by round; a single source holds at list", () => {
    const display = tender(base, "t_display").bids.filter((b) => b.month === tender(base, "t_display").issued_month);
    for (const b of display) {
      const asks = b.rounds.map((r) => r.seller).filter((x): x is number => x !== null);
      expect(b.rounds.length, b.bidder).toBeGreaterThan(2);
      expect(asks.at(-1)!, b.bidder).toBeLessThan(asks[0]!);
    }
    for (const b of tender(base, "t_soc").bids) {
      const asks = b.rounds.map((r) => r.seller).filter((x): x is number => x !== null);
      expect(new Set(asks).size).toBe(1);
    }
  });

  it("records each tender's status per month and every seller's forward cost fan", () => {
    for (const t of base.tenders) expect(t.status_by_month).toHaveLength(IPAD_HOLIDAY.horizon_months + 1);
    expect(tender(base, "t_display").status_by_month.slice(0, 2)).toEqual(["PLANNED", "PILOT"]);
    const ipad = base.outlooks.find((o) => o.party === "apple")!.selling[0]!;
    expect(ipad.forward).toHaveLength(IPAD_HOLIDAY.horizon_months + 1);
    expect(ipad.forward[3]![0]!.month).toBe(3);
    expect(ipad.forward[3]!.at(-1)!.month).toBe(IPAD_HOLIDAY.horizon_months);
    const far = ipad.forward[0]!.at(-1)!;
    const near = ipad.forward[0]![1]!;
    expect(far.p90 - far.p10).toBeGreaterThan(near.p90 - near.p10);
  });

  it("without shocks, nothing re-prices on a shock", async () => {
    const calm = await runSeason(IPAD_HOLIDAY, { ...DEFAULT_SCENARIO, shocks: [] });
    expect(events(calm, "SHOCK")).toEqual([]);
    expect(events(calm, "REPRICED")).toEqual([]);
  });
});
