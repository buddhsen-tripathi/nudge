/**
 * Relationship tenure and quarter-over-quarter history, computed by the desk from verified order
 * outcomes (seeded history with this seller plus agreements signed on the desk). Pure: the same
 * orders and clock always give the same profile.
 */
import type { QuarterStat, Relationship } from "./vault-api.ts";

const DAY = 86_400_000;

export interface OrderRecord {
  at: Date;
  units: number;
  gross: number;
  late: boolean;
  disputed: boolean;
}

export function quarterOf(d: Date): string {
  return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
}

export function quarterStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1));
}

function previousQuarter(d: Date): Date {
  const s = quarterStart(d);
  return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() - 3, 1));
}

export function buildRelationship(
  orders: OrderRecord[],
  now: Date,
  group: { group_id: string | null; group_name: string | null } = { group_id: null, group_name: null },
  maxQuarters = 8,
): Relationship {
  const past = orders.filter((o) => o.at.getTime() <= now.getTime()).sort((a, b) => a.at.getTime() - b.at.getTime());
  const first = past[0]?.at ?? null;

  // Last `maxQuarters` quarters (current included), oldest first, starting no earlier than the first order.
  const starts: Date[] = [];
  for (let q = quarterStart(now); starts.length < maxQuarters; q = previousQuarter(q)) {
    if (first && q.getTime() < quarterStart(first).getTime()) break;
    if (!first) break;
    starts.unshift(q);
  }
  const quarters: QuarterStat[] = starts.map((s) => {
    const label = quarterOf(s);
    const inQ = past.filter((o) => quarterOf(o.at) === label);
    return {
      quarter: label,
      orders: inQ.length,
      units: inQ.reduce((n, o) => n + o.units, 0),
      gross: inQ.reduce((n, o) => n + o.gross, 0),
      late: inQ.filter((o) => o.late).length,
      disputes: inQ.filter((o) => o.disputed).length,
    };
  });

  // QoQ compares the last two complete quarters (the current one is still running).
  const complete = quarters.filter((q) => q.quarter !== quarterOf(now));
  const [prev, last] = complete.slice(-2);
  const qoq = prev && last && prev.units > 0 ? last.units / prev.units - 1 : null;

  return {
    group_id: group.group_id,
    group_name: group.group_name,
    first_order_at: first?.toISOString() ?? null,
    tenure_months: first ? Math.max(0, (now.getTime() - first.getTime()) / (30.44 * DAY)) : 0,
    quarters,
    qoq_units_change: qoq === null ? null : Math.round(qoq * 10_000) / 10_000,
    late_rate: past.length ? past.filter((o) => o.late).length / past.length : 0,
    lifetime_gross: past.reduce((n, o) => n + o.gross, 0),
  };
}

/** Orders from seeded network history that were placed with `sellerId`. */
export function ordersFromHistory(
  history: Array<{ outcome: string; days_ago: number; amount: number; units?: number; seller_id?: string }>,
  sellerId: string,
  now: Date,
): OrderRecord[] {
  return history
    .filter((h) => h.seller_id === sellerId)
    .map((h) => ({
      at: new Date(now.getTime() - h.days_ago * DAY),
      units: h.units ?? 0,
      gross: h.amount,
      late: h.outcome === "LATE_INVOICE",
      disputed: h.outcome === "DISPUTED" || h.outcome === "CHARGEBACK",
    }));
}
