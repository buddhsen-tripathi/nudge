/**
 * Starting catalog and buyer personas. All public to the seller's desk: this is what lives in its
 * MongoDB. Private economics for these listings live only in the vault (src/vault/mandate.ts).
 */
import type { BuyerAgentConfig } from "./buyer-agent.ts";
import type { BuyerStats, Listing } from "./catalog.ts";

const DAY = 86_400_000;

export function seedListings(now = new Date()): Listing[] {
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  return [
    {
      _id: "lst_edge_gateway_eg200",
      seller_id: "seller_northwind",
      title: "EG-200 Edge AI Gateway",
      sku: "NW-EG200",
      category: "Industrial IoT",
      currency: "USD",
      list_price: 1_200_00,
      rate_card: [
        { min_qty: 1, unit_price: 1_200_00 },
        { min_qty: 100, unit_price: 1_176_00 },
        { min_qty: 250, unit_price: 1_140_00 },
      ],
      inventory: 1_000,
      listed_at: ago(60),
      accepted_rails: ["INSTANT_BANK", "SCHEDULED_INVOICE"],
      offer_band: { min_pct: 0.5, max_pct: 1.5 },
      price_indices: [
        { id: "idx_dram_contract", name: "DRAM contract price, 8GB LPDDR5" },
        { id: "idx_semis_ppi", name: "Semiconductor & electronic components PPI" },
        { id: "idx_container_freight", name: "Asia–US West Coast container freight" },
      ],
    },
    {
      _id: "lst_sensor_hub_sh50",
      seller_id: "seller_northwind",
      title: "SH-50 Sensor Hub",
      sku: "NW-SH50",
      category: "Industrial IoT",
      currency: "USD",
      list_price: 240_00,
      rate_card: [
        { min_qty: 1, unit_price: 240_00 },
        { min_qty: 200, unit_price: 228_00 },
        { min_qty: 500, unit_price: 216_00 },
      ],
      inventory: 5_000,
      listed_at: ago(120),
      accepted_rails: ["INSTANT_BANK", "SCHEDULED_INVOICE"],
      offer_band: { min_pct: 0.5, max_pct: 1.5 },
      price_indices: [
        { id: "idx_container_freight", name: "Asia–US West Coast container freight" },
        { id: "idx_aluminium", name: "Aluminium cash price" },
      ],
    },
  ];
}

export interface HistoryEntry {
  outcome: "COMPLETED" | "LATE_INVOICE" | "RETURNED" | "DISPUTED" | "CHARGEBACK";
  days_ago: number;
  amount: number;
  /** Units in the order (relationship history). */
  units?: number;
  /** Set when the deal was with this desk's seller: it counts toward relationship tenure, not just reputation. */
  seller_id?: string;
}

export interface SeedBuyer {
  _id: string;
  name: string;
  api_key: string;
  /** Corporate group: members share relationship history and one credit limit with each seller. */
  group_id: string | null;
  group_name: string | null;
  /** Outcomes of past deals on the network (the reputation graph). */
  history: HistoryEntry[];
  agent: BuyerAgentConfig;
}

function outcomes(spec: Partial<Record<HistoryEntry["outcome"], number>>, amount: number) {
  const out: HistoryEntry[] = [];
  let day = 12;
  for (const [outcome, n] of Object.entries(spec)) {
    for (let i = 0; i < (n ?? 0); i++) {
      out.push({ outcome: outcome as HistoryEntry["outcome"], days_ago: day, amount });
      day += 17;
    }
  }
  return out;
}

/** Orders placed with the seller at a steady cadence, oldest first. */
function relationshipOrders(units: number[], o: { start_days_ago: number; every_days: number; unit_price: number; late_at?: number[] }): HistoryEntry[] {
  return units.map((u, i) => ({
    outcome: o.late_at?.includes(i) ? "LATE_INVOICE" : "COMPLETED",
    days_ago: o.start_days_ago - i * o.every_days,
    amount: u * o.unit_price,
    units: u,
    seller_id: "seller_northwind",
  }));
}

export const SEED_BUYERS: SeedBuyer[] = [
  {
    _id: "buyer_acme_robotics",
    name: "Acme Robotics",
    api_key: "bk_acme_demo",
    group_id: "grp_acme",
    group_name: "Acme Group",
    // ~2.5 years of EG-200 orders, growing with Acme's robot fleet; one late invoice.
    history: relationshipOrders([30, 32, 35, 38, 40, 45, 48, 50, 55, 58, 60, 65, 70, 72, 78, 85, 90, 95, 100, 110], {
      start_days_ago: 880,
      every_days: 45,
      unit_price: 1_160_00,
      late_at: [6],
    }),
    agent: {
      listing_id: "lst_edge_gateway_eg200",
      quantity: 120,
      unit_price: 1_058_40,
      net_days: 45,
      upfront_pct: 0,
      commitment_months: 0,
      max_effective_unit: 1_135_00,
      money_rate: 0.1,
      max_commitment_months: 12,
      max_upfront_pct: 1,
      accepts_index_clause: false,
      concession: [0, 0.55, 0.85, 1],
      max_rounds: 5,
    },
  },
  {
    _id: "buyer_acme_automation",
    name: "Acme Automation",
    api_key: "bk_acme_automation_demo",
    group_id: "grp_acme",
    group_name: "Acme Group",
    // A newer subsidiary ramping up for a long-term frame agreement.
    history: relationshipOrders([30, 45, 60, 80], { start_days_ago: 300, every_days: 85, unit_price: 1_170_00 }),
    agent: {
      listing_id: "lst_edge_gateway_eg200",
      quantity: 250,
      unit_price: 1_083_00,
      net_days: 30,
      upfront_pct: 0,
      commitment_months: 12,
      max_effective_unit: 1_140_00,
      money_rate: 0.09,
      max_commitment_months: 12,
      max_upfront_pct: 0.5,
      accepts_index_clause: true,
      concession: [0, 0.5, 0.8, 1],
      max_rounds: 6,
    },
  },
  {
    _id: "buyer_volt_resale",
    name: "Volt Resale",
    api_key: "bk_volt_demo",
    group_id: null,
    group_name: null,
    history: outcomes({ COMPLETED: 3, DISPUTED: 3, CHARGEBACK: 1, LATE_INVOICE: 2 }, 22_000_00),
    agent: {
      listing_id: "lst_edge_gateway_eg200",
      quantity: 60,
      unit_price: 1_140_00,
      net_days: 30,
      upfront_pct: 0,
      commitment_months: 0,
      max_effective_unit: 1_210_00,
      money_rate: 0.12,
      max_commitment_months: 6,
      max_upfront_pct: 1,
      accepts_index_clause: false,
      concession: [0, 0.6, 0.9, 1],
      max_rounds: 5,
    },
  },
  {
    _id: "buyer_helix_logistics",
    name: "Helix Logistics",
    api_key: "bk_helix_demo",
    group_id: null,
    group_name: null,
    // New to the network: a 6-month sensor rollout.
    history: [],
    agent: {
      listing_id: "lst_sensor_hub_sh50",
      quantity: 400,
      unit_price: 205_00,
      net_days: 30,
      upfront_pct: 0.5,
      commitment_months: 6,
      max_effective_unit: 229_00,
      money_rate: 0.1,
      max_commitment_months: 12,
      max_upfront_pct: 0.5,
      accepts_index_clause: true,
      concession: [0, 0.5, 0.8, 1],
      max_rounds: 6,
    },
  },
];

export function statsFromHistory(history: HistoryEntry[]): BuyerStats {
  const count = (o: string) => history.filter((h) => h.outcome === o).length;
  return {
    completed_deals: count("COMPLETED") + count("LATE_INVOICE"),
    late_invoices: count("LATE_INVOICE"),
    returns: count("RETURNED"),
    disputes: count("DISPUTED"),
    chargebacks: count("CHARGEBACK"),
    total_deals: history.length,
  };
}
