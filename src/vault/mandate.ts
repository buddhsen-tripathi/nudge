/**
 * Seller Mandate: the private rules a seller's agent negotiates inside.
 *
 * PRIVATE. This module is only imported by vault code, which runs in the
 * seller's Archil sandbox. The desk Worker never imports it (enforced by
 * src/worker/isolation.test.ts), and no value from it is ever written into an
 * envelope, the desk's database or a model prompt.
 */
import { z } from "zod";

const Pct = z.number().min(0).max(1);

export const CostComponent = z.object({
  /** Market or partner feed that prices this input (src/vault/market.ts). */
  feed_id: z.string(),
  /** Input units per finished unit (e.g. 2 memory modules, 1.4 kg of aluminium). */
  qty: z.number().positive(),
});
export type CostComponent = z.infer<typeof CostComponent>;

export const CostModel = z.object({
  /** Cost that does not move with any feed (assembly, test, overhead), minor units. */
  fixed: z.number().int().min(0),
  components: z.array(CostComponent).min(1),
});
export type CostModel = z.infer<typeof CostModel>;

export const ItemEconomics = z.object({
  /** Hard floor on net unit payout (after rail fees and cost of capital), minor units, at the planning cost. */
  floor: z.number().int().min(1),
  /** Planning (landed) unit cost, minor units. */
  unit_cost: z.number().int().min(0),
  /**
   * Optional bill of materials priced by partner and market feeds. When present, the unit cost is
   * recomputed every round from the latest prices and the floor moves with it (same cushion).
   */
  cost_model: CostModel.optional(),
});
export type ItemEconomics = z.infer<typeof ItemEconomics>;

export const DecayRule = z.object({
  after_days: z.number().int().min(1),
  /** Margin points released once the listing is this old (e.g. 0.03 = 3 points). */
  margin_relax: Pct,
  /** Utility points released once the listing is this old. */
  utility_relax: Pct,
});
export type DecayRule = z.infer<typeof DecayRule>;

export const LiquidityMode = z.enum(["CASH_RICH", "RUNWAY"]);
export type LiquidityMode = z.infer<typeof LiquidityMode>;

export const SellerMandate = z.object({
  seller_id: z.string(),
  version: z.number().int().min(1),
  updated_at: z.string(),
  /** Seller utility a deal must reach to be accepted, U in [0,1]. */
  target_utility: Pct,
  /** Minimum contribution margin on the whole basket. */
  min_margin_pct: Pct,
  /** Per-listing private economics. A listing without an entry cannot be sold or bundled. */
  items: z.record(z.string(), ItemEconomics),
  /** Rail fees the seller pays (share of gross). */
  rail_fee_pct: z.object({ INSTANT_WALLET: Pct, INSTANT_BANK: Pct, SCHEDULED_INVOICE: Pct }),
  d2c: z.object({
    decay: z.array(DecayRule),
    /** Deepest combined discount the agent may offer on a bundle. */
    bundle_max_discount_pct: Pct,
    /** Deepest discount the agent may offer on a single item. */
    single_max_discount_pct: Pct,
    /** Buyers above this prior dispute/return rate must pre-fund escrow (escalates to tier C). */
    reputation_cutoff: Pct,
  }),
  b2b: z.object({
    liquidity_mode: LiquidityMode,
    /** Annualized cost of capital applied in Runway mode (r_cap). */
    capital_rate_annual: Pct,
    /** Opportunity cost of capital applied in Cash-Rich mode. */
    baseline_capital_rate: Pct,
    /** Cap on early-pay discount (D_max). */
    max_early_pay_discount_pct: Pct,
    /** Standard terms the seller grants verified buyers. */
    standard_net_days: z.number().int().min(0).max(90),
    /** Approved nudge levers. */
    upfront_levels: z.array(Pct).min(1),
    commitment_levels: z.array(z.number().int().min(0).max(36)).min(1),
    /** Units per order that count as a full-volume deal. */
    volume_target: z.number().int().min(1),

    // ---- Contract tenure: fixed prices over months carry input-cost risk. ----
    /** Confidence multiplier on input volatility when pricing a fixed-price term (1.65 ≈ 95% one-sided). */
    tenure_risk_z: z.number().min(0).max(4),
    /** Pass-through shares the agent may offer in an index-linked price adjustment clause. */
    index_pass_through_levels: z.array(Pct),
    /** Dead band of an index clause: index moves inside it are absorbed by the seller. */
    index_band_pct: Pct,

    // ---- Relationship tenure ----
    /** Extra price flexibility per year of clean relationship (relationship pricing). */
    loyalty_discount_per_year: Pct,
    loyalty_discount_max: Pct,
    /** Late-payment rate above which no loyalty flexibility is granted. */
    loyalty_max_late_rate: Pct,

    // ---- Dependent network ----
    /** Open credit (invoiced, unpaid) the seller will carry for one corporate group, minor units. */
    group_credit_limit: z.number().int().min(0),
    /** Production capacity per quarter, by listing. Deals in the same quarter share it. */
    capacity_per_quarter: z.record(z.string(), z.number().int().min(1)),
    /** Utilization above which a scarcity premium applies to capacity. */
    scarcity_threshold: Pct,
    /** Premium on cost at 100% utilization (quadratic ramp from the threshold). */
    scarcity_premium_max: Pct,

    // ---- Multi-month negotiation ----
    /** How long a seller counter stays binding. Accepting after that re-prices at today's market. */
    quote_validity_days: z.number().int().min(1).max(90),
  }),
});
export type SellerMandate = z.infer<typeof SellerMandate>;

/** Owner-editable subset (the control plane exposes only these knobs). */
export const MandatePatch = z
  .object({
    target_utility: Pct,
    min_margin_pct: Pct,
    d2c: SellerMandate.shape.d2c.partial(),
    b2b: SellerMandate.shape.b2b.partial(),
    items: z.record(z.string(), ItemEconomics),
  })
  .partial()
  .strict();
export type MandatePatch = z.infer<typeof MandatePatch>;

export function applyPatch(m: SellerMandate, patch: MandatePatch): SellerMandate {
  return SellerMandate.parse({
    ...m,
    ...("target_utility" in patch ? { target_utility: patch.target_utility } : {}),
    ...("min_margin_pct" in patch ? { min_margin_pct: patch.min_margin_pct } : {}),
    d2c: { ...m.d2c, ...patch.d2c },
    b2b: { ...m.b2b, ...patch.b2b },
    items: { ...m.items, ...patch.items },
    version: m.version + 1,
    updated_at: new Date().toISOString(),
  });
}

/** The demo seller's starting mandate (written to the vault disk on first boot). */
export function defaultMandate(sellerId = "seller_northwind"): SellerMandate {
  return {
    seller_id: sellerId,
    version: 1,
    updated_at: new Date().toISOString(),
    target_utility: 0.78,
    min_margin_pct: 0.18,
    items: {
      // D2C: refurbished mirrorless body + complementary lens + strap.
      // Floors use odd cents on purpose: tests grep every desk-side byte for them.
      lst_m2_camera_body: { floor: 756_85, unit_cost: 550_00 },
      lst_35mm_prime_lens: { floor: 305_65, unit_cost: 150_00 },
      lst_leather_strap: { floor: 44_21, unit_cost: 27_00 },
      // B2B: edge AI gateway. Its cost is a bill of materials priced by two partners and four
      // market indices (see market.ts); the floor and planning cost were set at last quarter's prices.
      lst_edge_gateway_eg200: {
        floor: 1_010_17,
        unit_cost: 760_00,
        cost_model: {
          fixed: 240_00,
          components: [
            { feed_id: "ptr_kestrel_som", qty: 1 },
            { feed_id: "ptr_lumen_pcb", qty: 1 },
            { feed_id: "idx_dram_contract", qty: 2 },
            { feed_id: "idx_container_freight", qty: 1 },
            { feed_id: "idx_aluminium", qty: 1.4 },
          ],
        },
      },
    },
    rail_fee_pct: { INSTANT_WALLET: 0.01, INSTANT_BANK: 0.003, SCHEDULED_INVOICE: 0 },
    d2c: {
      decay: [
        { after_days: 14, margin_relax: 0.02, utility_relax: 0.02 },
        { after_days: 30, margin_relax: 0.04, utility_relax: 0.04 },
      ],
      bundle_max_discount_pct: 0.15,
      single_max_discount_pct: 0.1,
      reputation_cutoff: 0.12,
    },
    b2b: {
      liquidity_mode: "CASH_RICH",
      capital_rate_annual: 0.32,
      baseline_capital_rate: 0.06,
      max_early_pay_discount_pct: 0.06,
      standard_net_days: 45,
      upfront_levels: [0, 0.25, 0.5, 1],
      commitment_levels: [0, 6, 12],
      volume_target: 100,
      tenure_risk_z: 1.65,
      index_pass_through_levels: [0.5, 1],
      index_band_pct: 0.02,
      loyalty_discount_per_year: 0.005,
      loyalty_discount_max: 0.02,
      loyalty_max_late_rate: 0.1,
      group_credit_limit: 400_000_00,
      capacity_per_quarter: { lst_edge_gateway_eg200: 1_500 },
      scarcity_threshold: 0.75,
      scarcity_premium_max: 0.08,
      quote_validity_days: 10,
    },
  };
}
