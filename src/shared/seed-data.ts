/**
 * Demo catalog and buyer histories. All public: this is what lives in the
 * desk's MongoDB. Private economics for these listings live only in the
 * vault (src/vault/mandate.ts).
 */
import type { BuyerStats, Listing } from "./catalog.ts";

const DAY = 86_400_000;

export function seedListings(now = new Date()): Listing[] {
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  return [
    {
      _id: "lst_m2_camera_body",
      seller_id: "seller_northwind",
      mode: "D2C",
      title: "Aperture M2 Mirrorless Body",
      sku: "AP-M2-BODY-R",
      category: "Cameras",
      currency: "USD",
      list_price: 1_000_00,
      rate_card: [{ min_qty: 1, unit_price: 1_000_00 }],
      inventory: 4,
      listed_at: ago(20),
      complement_ids: ["lst_35mm_prime_lens", "lst_leather_strap"],
      accepted_rails: ["INSTANT_WALLET", "INSTANT_BANK"],
      offer_band: { min_pct: 0.3, max_pct: 1.5 },
      image: "camera",
    },
    {
      _id: "lst_35mm_prime_lens",
      seller_id: "seller_northwind",
      mode: "D2C",
      title: "35mm f/1.8 Prime Lens",
      sku: "AP-35-F18",
      category: "Lenses",
      currency: "USD",
      list_price: 400_00,
      rate_card: [{ min_qty: 1, unit_price: 400_00 }],
      inventory: 6,
      listed_at: ago(9),
      complement_ids: ["lst_m2_camera_body", "lst_leather_strap"],
      accepted_rails: ["INSTANT_WALLET", "INSTANT_BANK"],
      offer_band: { min_pct: 0.3, max_pct: 1.5 },
      image: "lens",
    },
    {
      _id: "lst_leather_strap",
      seller_id: "seller_northwind",
      mode: "D2C",
      title: "Full-Grain Leather Strap",
      sku: "NW-STRAP-01",
      category: "Accessories",
      currency: "USD",
      list_price: 60_00,
      rate_card: [{ min_qty: 1, unit_price: 60_00 }],
      inventory: 20,
      listed_at: ago(41),
      complement_ids: ["lst_m2_camera_body", "lst_35mm_prime_lens"],
      accepted_rails: ["INSTANT_WALLET", "INSTANT_BANK"],
      offer_band: { min_pct: 0.3, max_pct: 1.5 },
      image: "strap",
    },
    {
      _id: "lst_edge_gateway_eg200",
      seller_id: "seller_northwind",
      mode: "B2B",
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
      complement_ids: [],
      accepted_rails: ["INSTANT_BANK", "SCHEDULED_INVOICE"],
      offer_band: { min_pct: 0.5, max_pct: 1.5 },
      price_indices: [
        { id: "idx_dram_contract", name: "DRAM contract price, 8GB LPDDR5" },
        { id: "idx_semis_ppi", name: "Semiconductor & electronic components PPI" },
        { id: "idx_container_freight", name: "Asia–US West Coast container freight" },
      ],
      image: "gateway",
    },
  ];
}

export interface HistoryEntry {
  outcome: "COMPLETED" | "LATE_INVOICE" | "RETURNED" | "DISPUTED" | "CHARGEBACK";
  mode: "D2C" | "B2B";
  days_ago: number;
  amount: number;
  /** Units in the order (B2B relationship history). */
  units?: number;
  /** Set when the deal was with this desk's seller: it counts toward relationship tenure, not just reputation. */
  seller_id?: string;
}

export interface SeedBuyer {
  _id: string;
  name: string;
  kind: "consumer-agent" | "procurement-agent";
  api_key: string;
  /** Corporate group: members share relationship history and one credit limit with each seller. */
  group_id?: string;
  group_name?: string;
  /** Outcomes of past deals on the network (the reputation graph). */
  history: HistoryEntry[];
}

function outcomes(spec: Partial<Record<HistoryEntry["outcome"], number>>, mode: "D2C" | "B2B", amount: number) {
  const out: HistoryEntry[] = [];
  let day = 12;
  for (const [outcome, n] of Object.entries(spec)) {
    for (let i = 0; i < (n ?? 0); i++) {
      out.push({ outcome: outcome as HistoryEntry["outcome"], mode, days_ago: day, amount });
      day += 17;
    }
  }
  return out;
}

export const SEED_BUYERS: SeedBuyer[] = [
  {
    _id: "buyer_lena",
    name: "Lena's shopping agent",
    kind: "consumer-agent",
    api_key: "bk_lena_demo",
    history: outcomes({ COMPLETED: 6 }, "D2C", 240_00),
  },
  {
    _id: "buyer_acme_robotics",
    name: "Acme Robotics procurement",
    kind: "procurement-agent",
    api_key: "bk_acme_demo",
    group_id: "grp_acme",
    group_name: "Acme Group",
    history: relationshipOrders(
      // ~2.5 years of EG-200 orders with this seller (two a quarter), growing as Acme scaled its robot fleet; one late invoice.
      [30, 32, 35, 38, 40, 45, 48, 50, 55, 58, 60, 65, 70, 72, 78, 85, 90, 95, 100, 110],
      { start_days_ago: 880, every_days: 45, unit_price: 1_160_00, late_at: [6] },
    ),
  },
  {
    _id: "buyer_acme_automation",
    name: "Acme Automation (Acme Group) procurement",
    kind: "procurement-agent",
    api_key: "bk_acme_automation_demo",
    group_id: "grp_acme",
    group_name: "Acme Group",
    // A newer subsidiary: four orders in the last ten months, ramping up for a long-term frame agreement.
    history: relationshipOrders([30, 45, 60, 80], { start_days_ago: 300, every_days: 85, unit_price: 1_170_00 }),
  },
  {
    _id: "buyer_volt_resale",
    name: "Volt Resale LLC",
    kind: "procurement-agent",
    api_key: "bk_volt_demo",
    history: outcomes({ COMPLETED: 3, DISPUTED: 3, CHARGEBACK: 1, LATE_INVOICE: 2 }, "B2B", 22_000_00),
  },
  {
    _id: "buyer_mallory",
    name: "Unknown agent (mallory)",
    kind: "consumer-agent",
    api_key: "bk_mallory_demo",
    history: [],
  },
];

/** Orders placed with the demo seller at a steady cadence, oldest first. */
function relationshipOrders(units: number[], o: { start_days_ago: number; every_days: number; unit_price: number; late_at?: number[] }): HistoryEntry[] {
  return units.map((u, i) => ({
    outcome: o.late_at?.includes(i) ? "LATE_INVOICE" : "COMPLETED",
    mode: "B2B",
    days_ago: o.start_days_ago - i * o.every_days,
    amount: u * o.unit_price,
    units: u,
    seller_id: "seller_northwind",
  }));
}

export function statsFromHistory(history: SeedBuyer["history"]): BuyerStats {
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
