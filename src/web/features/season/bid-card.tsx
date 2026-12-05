/** How a supplier's bid on a tender ended as of a month. */
import type { Bid, SeasonResult, TenderRun } from "@shared/world-api";
import { holderAt } from "@/lib/season";

export type BidOutcome = "won" | "piloting" | "agreed" | "pilot failed" | "no deal";

/** How a bid ended as of month m: the bid that holds the tender, a ruled-out pilot, a standby quote, or no deal. */
export function bidOutcome(r: SeasonResult, t: TenderRun, b: Bid, m: number): BidOutcome {
  if (b.outcome !== "AGREED") return "no deal";
  const { holder, excluded } = holderAt(r, t.id, m);
  if (excluded.includes(b.bidder) && t.pilot) {
    const failedAt = r.events.find((e) => e.kind === "PILOT_FAILED" && e.tender === t.id && e.party === b.bidder)?.month ?? Infinity;
    if (b.month <= failedAt) return "pilot failed";
  }
  if (holder && holder.party === b.bidder) {
    const winning = t.bids.filter((x) => x.bidder === b.bidder && x.outcome === "AGREED" && x.month <= holder.month).at(-1);
    if (winning === b) return holder.stage === "award" ? "won" : "piloting";
  }
  return "agreed";
}
