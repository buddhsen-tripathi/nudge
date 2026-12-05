import {
  ArrowClockwise,
  CheckCircle,
  ChartLineUp,
  Factory,
  Flask,
  Handshake,
  Lightning,
  Lock,
  Megaphone,
  Package,
  Prohibit,
  Seal,
  UserCheck,
  Warning,
  XCircle,
  type Icon,
} from "@phosphor-icons/react";
import type { EventKind, SeasonEvent, SeasonResult } from "@shared/world-api";
import { TONE_CLASS, type Tone } from "@/components/charts";
import { monthLabel } from "@/lib/season";
import { cn } from "@/lib/utils";
import { DetailLink } from "@/features/detail/link";

export const EVENT_META: Record<EventKind, { icon: Icon; tone: Tone; label: string }> = {
  SHOCK: { icon: Lightning, tone: "bad", label: "Market shock" },
  SPILLOVER: { icon: Lightning, tone: "warn", label: "Spillover" },
  EXCLUDED: { icon: Prohibit, tone: "bad", label: "Left out" },
  ISSUED: { icon: Megaphone, tone: "info", label: "Tender issued" },
  QUOTED: { icon: Handshake, tone: "primary", label: "Quote agreed" },
  NO_DEAL: { icon: Prohibit, tone: "muted", label: "No deal" },
  RETENDER: { icon: ArrowClockwise, tone: "muted", label: "Re-tender" },
  ESCALATED: { icon: Warning, tone: "warn", label: "Needs decision" },
  APPROVED: { icon: UserCheck, tone: "warn", label: "Operator approved" },
  PILOT_BOOKED: { icon: Flask, tone: "info", label: "Pilot booked" },
  PILOT_PASSED: { icon: CheckCircle, tone: "good", label: "Pilot passed" },
  PILOT_FAILED: { icon: XCircle, tone: "bad", label: "Pilot failed" },
  AWARDED: { icon: Seal, tone: "good", label: "Awarded" },
  CAPACITY_RESERVED: { icon: Factory, tone: "muted", label: "Capacity reserved" },
  BLOCKED: { icon: Lock, tone: "bad", label: "Blocked" },
  REPRICED: { icon: ChartLineUp, tone: "warn", label: "Re-priced" },
  DELIVERED: { icon: Package, tone: "good", label: "Delivered" },
};

/** Events the operator should notice in a month strip (everything else is detail). */
export const KEY_EVENTS: ReadonlySet<EventKind> = new Set(["SHOCK", "AWARDED", "PILOT_FAILED", "ESCALATED", "DELIVERED", "PILOT_BOOKED", "REPRICED", "BLOCKED"]);

export function EventRow({ e, current }: { e: SeasonEvent; current?: boolean }) {
  const meta = EVENT_META[e.kind];
  const I = meta.icon;
  return (
    <li className={cn("flex gap-2.5 py-1.5 text-[13px] leading-snug", !current && "opacity-60")}>
      <I className={cn("mt-0.5 size-4 shrink-0", TONE_CLASS[meta.tone])} weight={e.kind === "SHOCK" || e.kind === "ESCALATED" ? "fill" : "regular"} />
      <div className="min-w-0">
        <p className="text-foreground">{e.summary}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {meta.label}
          {e.tender && (
            <>
              {" · "}
              <DetailLink to={{ kind: "tender", id: e.tender }} className="hover:text-foreground">
                {e.tender.replace(/^t_/, "").replaceAll("_", " ")}
              </DetailLink>
            </>
          )}
        </p>
      </div>
    </li>
  );
}

/** Events up to the viewed month, newest month first; the viewed month is emphasised. */
export function EventFeed({ result, month, filter, className, hideMinor }: { result: SeasonResult; month: number; filter?: (e: SeasonEvent) => boolean; className?: string; hideMinor?: boolean }) {
  const months: Array<{ m: number; events: SeasonEvent[] }> = [];
  for (let m = month; m >= 0; m--) {
    const events = result.events.filter((e) => e.month === m && (!filter || filter(e)) && (!hideMinor || e.kind !== "CAPACITY_RESERVED"));
    if (events.length) months.push({ m, events });
  }
  if (!months.length) return <p className={cn("text-sm text-muted-foreground", className)}>Nothing has happened yet.</p>;
  return (
    <div className={cn("space-y-3", className)}>
      {months.map(({ m, events }) => (
        <div key={m}>
          <p className={cn("mb-0.5 font-mono text-[11px] tracking-wider uppercase", m === month ? "text-primary" : "text-muted-foreground")}>
            M{m} · {monthLabel(result, m, "long")}
          </p>
          <ul className="divide-y divide-border/60">
            {events.map((e, i) => (
              <EventRow key={i} e={e} current={m === month} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
