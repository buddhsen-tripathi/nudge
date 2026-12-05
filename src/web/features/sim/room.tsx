/**
 * The negotiation room: for each tender quoted in a month, what every party's agent planned when it opened (from its
 * own Cognee recall) and the round-by-round exchange between the buyer's agent and each supplier's agent, each move
 * with the private reasoning behind it. Envelopes between the agents carry prices and terms only; the notes are what
 * each agent told its own operator.
 */
import { Brain, CaretRight, Cpu, Handshake, Lightning, Sparkle, XCircle } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentPlan, AgentSource, Bid, BidRound, MoveAction, SeasonResult } from "@shared/world-api";
import { StatusPill } from "@/components/ui/status-pill";
import { RichText } from "@/features/agent/rich-text";
import { DetailLink } from "@/features/detail/link";
import { usd } from "@/lib/format";
import type { LiveState } from "@/lib/live";
import { monthLabel, partyNames, setMonth, termsShort } from "@/lib/season";
import { cn } from "@/lib/utils";
import { bidOutcome } from "@/features/season/bid-card";

interface Thread {
  bidder: string;
  rounds: BidRound[];
  bid: Bid | null;
}
interface TenderRoom {
  month: number;
  tender: string;
  plans: AgentPlan[];
  threads: Thread[];
}

/** Rooms for a finished season, one per tender quoted in each of `months`. */
function roomsFromResult(r: SeasonResult, months: number[]): TenderRoom[] {
  const out: TenderRoom[] = [];
  for (const m of months)
    for (const t of r.tenders) {
      const plans = t.plans.filter((p) => p.month === m);
      const bids = t.bids.filter((b) => b.month === m);
      if (!plans.length && !bids.length) continue;
      out.push({ month: m, tender: t.id, plans, threads: bids.map((b) => ({ bidder: b.bidder, rounds: b.rounds, bid: b })) });
    }
  return out;
}

/** Rooms as they stream in from a live run. */
function roomsFromLive(live: LiveState): TenderRoom[] {
  const map = new Map<string, TenderRoom>();
  const room = (month: number, tender: string) => {
    const k = `${month}:${tender}`;
    let x = map.get(k);
    if (!x) map.set(k, (x = { month, tender, plans: [], threads: [] }));
    return x;
  };
  for (const p of live.plans) room(p.month, p.tender).plans.push(p);
  for (const rd of live.rounds) {
    const x = room(rd.month, rd.tender);
    let th = x.threads.find((t) => t.bidder === rd.bidder);
    if (!th) x.threads.push((th = { bidder: rd.bidder, rounds: [], bid: null }));
    th.rounds.push(rd.round);
  }
  for (const { tender, bid } of live.bids) {
    const th = room(bid.month, tender).threads.find((t) => t.bidder === bid.bidder);
    if (th) th.bid = bid;
  }
  return [...map.values()].sort((a, b) => a.month - b.month);
}

export function SourceBadge({ source, className }: { source: AgentSource | undefined; className?: string }) {
  const llm = source === "llm";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded px-1 py-px text-[10px] font-medium uppercase tracking-wide",
        llm ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
        className,
      )}
      title={llm ? "Reasoned by the model from this party's memory" : "Deterministic rules"}
    >
      {llm ? <Sparkle weight="fill" className="size-2.5" /> : <Cpu className="size-2.5" />}
      {llm ? "model" : "rules"}
    </span>
  );
}

const PLAN_TONE: Record<string, string> = {
  firm: "text-sky-600 dark:text-sky-400",
  soft: "text-emerald-600 dark:text-emerald-400",
  hold: "text-amber-600 dark:text-amber-400",
  sharpen: "text-emerald-600 dark:text-emerald-400",
  eager: "text-emerald-600 dark:text-emerald-400",
  none: "text-amber-600 dark:text-amber-400",
  fast: "text-emerald-600 dark:text-emerald-400",
  slow: "text-sky-600 dark:text-sky-400",
};

function PlanCard({ plan, names }: { plan: AgentPlan; names: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const entries = Object.entries(plan.plan).filter(([, v]) => (Array.isArray(v) ? v.length > 0 : true));
  return (
    <div className={cn("min-w-0 rounded-md border bg-card/60 p-2.5", plan.role === "buyer" ? "border-sky-500/30" : "border-border")}>
      <div className="flex items-center gap-1.5">
        <DetailLink to={{ kind: "party", id: plan.party }} className="truncate text-xs font-semibold text-foreground">
          {names.get(plan.party) ?? plan.party}
        </DetailLink>
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{plan.role}</span>
        <SourceBadge source={plan.source} className="ml-auto" />
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {entries.map(([k, v]) => (
          <span key={k} className="rounded border border-border bg-background px-1.5 py-px font-mono text-[10px] text-muted-foreground">
            {k}{" "}
            <span className={cn("font-semibold", typeof v === "string" ? PLAN_TONE[v] : "text-red-600 dark:text-red-400")}>
              {Array.isArray(v) ? v.map((x) => names.get(x) ?? x).join(", ") : v}
            </span>
          </span>
        ))}
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-foreground/90">{plan.note}</p>
      {plan.recall && (
        <div className="mt-1.5 rounded border border-violet-500/20 bg-violet-500/5 px-1.5 py-1 text-[11px]">
          <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-1 text-left font-medium text-violet-600 hover:underline dark:text-violet-400">
            <Brain className="size-3 shrink-0" /> Recalled from its Cognee memory
            <CaretRight className={cn("ml-auto size-3 transition-transform", open && "rotate-90")} />
          </button>
          {open ? (
            <div className="mt-1 text-[11px] leading-snug text-foreground/90 [&_li]:my-0 [&_p]:my-0">
              <RichText text={plan.recall} />
            </div>
          ) : (
            <p className="mt-0.5 line-clamp-2 text-muted-foreground">{plan.recall.replace(/\*\*|^[-*]\s+/gm, "").replace(/\n+/g, " · ")}</p>
          )}
        </div>
      )}
    </div>
  );
}

const BUYER_VERB: Partial<Record<MoveAction, string>> = { OFFER: "Offers", COUNTER_OFFER: "Counters", ACCEPT: "Accepts", WALK_AWAY: "Walks away", REJECT: "Rejects" };
const SELLER_VERB: Partial<Record<MoveAction, string>> = { COUNTER_OFFER: "Counters", OFFER: "Quotes", ACCEPT: "Accepts", CONFIRM: "Confirms", WALK_AWAY: "Walks away", REJECT: "Rejects" };

function Bubble({ side, who, verb, price, detail, note, source, tone, animate }: { side: "l" | "r"; who: string; verb: string; price: number | null; detail?: string | null; note?: string; source?: AgentSource; tone: "buyer" | "seller" | "good" | "bad"; animate: boolean }) {
  return (
    <motion.div
      initial={animate ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className={cn("flex", side === "r" && "justify-end")}
    >
      <div
        className={cn(
          "max-w-[88%] rounded-lg border px-2.5 py-1.5",
          side === "l" ? "rounded-tl-sm" : "rounded-tr-sm",
          tone === "buyer" && "border-sky-500/30 bg-sky-500/5",
          tone === "seller" && "border-border bg-muted/50",
          tone === "good" && "border-emerald-500/40 bg-emerald-500/5",
          tone === "bad" && "border-red-500/30 bg-red-500/5",
        )}
      >
        <div className="flex items-center gap-1.5 text-[11px]">
          <span className="font-medium text-foreground">{who}</span>
          <span className="text-muted-foreground">{verb}</span>
          {price !== null && <span className="font-mono font-semibold text-foreground">{usd(price)}</span>}
          <SourceBadge source={source} className="ml-1" />
        </div>
        {detail && <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{detail}</p>}
        {note && <p className="mt-0.5 text-[11px] italic leading-snug text-muted-foreground">“{note}”</p>}
      </div>
    </motion.div>
  );
}

function ThreadView({ th, buyer, names, result, tenderId, animate }: { th: Thread; buyer: string; names: Map<string, string>; result: SeasonResult | null; tenderId: string; animate: boolean }) {
  const seller = names.get(th.bidder) ?? th.bidder;
  const b = names.get(buyer) ?? buyer;
  const short = (s: string) => s.split(" ")[0]!;
  const t = result?.tenders.find((x) => x.id === tenderId);
  const outcome = th.bid && t && result ? bidOutcome(result, t, th.bid, result.world.horizon_months) : null;
  const done = th.bid !== null;
  return (
    <div className="min-w-0 rounded-md border border-border">
      <div className="flex items-center gap-2 border-b border-border px-2.5 py-1.5 text-xs">
        <Handshake className="size-3.5 text-muted-foreground" />
        <span className="truncate">
          <span className="text-sky-600 dark:text-sky-400">{short(b)}</span> ↔{" "}
          <DetailLink to={{ kind: "party", id: th.bidder }} className="font-medium text-foreground">
            {seller}
          </DetailLink>
        </span>
        <span className="ml-auto shrink-0">
          {!done ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-primary">
              <span className="size-1.5 animate-pulse rounded-full bg-primary" /> negotiating
            </span>
          ) : outcome ? (
            <StatusPill status={outcome} bucket={outcome === "won" ? "positive" : outcome === "piloting" ? "progress" : outcome === "pilot failed" ? "error" : "neutral"} />
          ) : (
            <StatusPill status={th.bid!.outcome === "AGREED" ? "agreed" : "no deal"} bucket={th.bid!.outcome === "AGREED" ? "positive" : "neutral"} />
          )}
        </span>
      </div>
      <div className="space-y-1.5 p-2">
        {th.rounds.map((r) => (
          <div key={r.round} className="space-y-1.5">
            <div className="text-center font-mono text-[9px] uppercase tracking-widest text-muted-foreground/70">round {r.round}</div>
            <Bubble
              side="l"
              who={short(b)}
              verb={BUYER_VERB[r.buyer_action ?? "OFFER"] ?? "Offers"}
              price={r.buyer_action === "WALK_AWAY" ? null : r.buyer}
              note={r.buyer_note}
              source={r.buyer_source}
              tone={r.buyer_action === "ACCEPT" ? "good" : r.buyer_action === "WALK_AWAY" ? "bad" : "buyer"}
              animate={animate}
            />
            {(r.seller_action || r.seller_note) && (
              <Bubble
                side="r"
                who={short(seller)}
                verb={r.seller_action ? (SELLER_VERB[r.seller_action] ?? r.seller_action.toLowerCase()) : "Agrees"}
                price={r.seller}
                detail={r.seller_terms}
                note={r.seller_note}
                source={r.seller_source}
                tone={r.seller_action === "ACCEPT" || r.seller_action === "CONFIRM" || (!r.seller_action && th.bid?.outcome === "AGREED") ? "good" : r.seller_action === "WALK_AWAY" || r.seller_action === "REJECT" ? "bad" : "seller"}
                animate={animate}
              />
            )}
          </div>
        ))}
        {th.bid && (
          <div className={cn("mt-1 flex items-center gap-1.5 rounded px-2 py-1 text-[11px]", th.bid.terms ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>
            {th.bid.terms ? <Handshake className="size-3.5" /> : <XCircle className="size-3.5" />}
            {th.bid.terms ? (
              <span>
                Signed at <span className="font-mono font-semibold">{usd(th.bid.terms.unit_price)}</span> {termsShort({ terms: th.bid.terms })} · seller cost P50 {usd(th.bid.seller_cost.p50)}
              </span>
            ) : (
              <span>No deal after {th.bid.rounds.length} rounds</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** For a recurring buy (quarterly memory, monthly freight): this tranche's price against the previous one. */
function TrancheDelta({ result, t }: { result: SeasonResult; t: SeasonResult["tenders"][number] }) {
  if (!t.series || t.issued_month === null) return null;
  const prev = result.tenders
    .filter((x) => x.series === t.series && x.id !== t.id && x.award && x.issued_month !== null && x.issued_month < t.issued_month!)
    .sort((a, b) => b.issued_month! - a.issued_month!)[0];
  if (!prev?.award) return <span className="rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">first {t.series} tranche</span>;
  const label = prev.title.split("·")[1]?.trim() ?? prev.title;
  const now = t.award?.terms.unit_price ?? null;
  const d = now !== null ? now / prev.award.terms.unit_price - 1 : null;
  return (
    <span className="rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground" title="Change against the previous tranche of the same input">
      prev {label} {usd(prev.award.terms.unit_price)}
      {d !== null && (
        <span className={cn("ml-1 font-semibold", d > 0 ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400")}>
          {d >= 0 ? "+" : ""}
          {(d * 100).toFixed(1)}% {t.series === "freight" ? "MoM" : "QoQ"}
        </span>
      )}
    </span>
  );
}

function RoomCard({ room, result, names, animate }: { room: TenderRoom; result: SeasonResult | null; names: Map<string, string>; animate: boolean }) {
  const t = result?.tenders.find((x) => x.id === room.tender);
  const buyerPlan = room.plans.find((p) => p.role === "buyer");
  const buyer = buyerPlan?.party ?? t?.buyer ?? "";
  const sellers = room.plans.filter((p) => p.role === "seller");
  return (
    <section className="rounded-lg border border-border bg-card">
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-border px-3 py-2">
        <span className="font-mono text-[11px] text-muted-foreground">M{room.month}</span>
        <DetailLink to={{ kind: "tender", id: room.tender }} className="text-sm font-semibold text-foreground">
          {t?.title ?? room.tender}
        </DetailLink>
        <span className="text-xs text-muted-foreground">
          buyer {names.get(buyer) ?? buyer} · {room.threads.length || sellers.length} supplier{(room.threads.length || sellers.length) === 1 ? "" : "s"}
        </span>
        {t && <TrancheDelta result={result!} t={t} />}
        {t?.range_history.find((r) => r.month === room.month) && (
          <span className="ml-auto font-mono text-[11px] text-muted-foreground">
            {(() => {
              const r = t.range_history.find((x) => x.month === room.month)!;
              return `range ${usd(r.low)}–${usd(r.high)} · limit ${usd(r.ceiling)}`;
            })()}
          </span>
        )}
      </header>
      <div className="space-y-3 p-3">
        {room.plans.length > 0 && (
          <div>
            <p className="mb-1.5 flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              <Lightning className="size-3" /> Plans when the tender opened
            </p>
            <div className="grid gap-2 md:grid-cols-2 2xl:grid-cols-3">
              {buyerPlan && <PlanCard plan={buyerPlan} names={names} />}
              {sellers.map((p) => (
                <PlanCard key={p.party} plan={p} names={names} />
              ))}
            </div>
          </div>
        )}
        {room.threads.length > 0 && (
          <div className={cn("grid gap-2", room.threads.length > 1 && "lg:grid-cols-2")}>
            {room.threads.map((th) => (
              <ThreadView key={th.bidder} th={th} buyer={buyer} names={names} result={result} tenderId={room.tender} animate={animate} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function NegotiationRoom({ result, month, live }: { result: SeasonResult; month: number; live: LiveState }) {
  const [scope, setScope] = useState<"month" | "season">("month");
  const names = partyNames(result);
  const streaming = live.status === "running";
  const rooms = useMemo(() => {
    if (streaming) return roomsFromLive(live);
    const months = scope === "month" ? [month] : Array.from({ length: month + 1 }, (_, k) => k);
    return roomsFromResult(result, months);
  }, [streaming, live, scope, month, result]);
  const scroller = useRef<HTMLDivElement>(null);
  const count = streaming ? live.rounds.length + live.plans.length : 0;
  useEffect(() => {
    if (streaming && scroller.current) scroller.current.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [count, streaming]);

  const active = [...new Set(result.tenders.flatMap((t) => [...t.plans.map((p) => p.month), ...t.bids.map((b) => b.month)]))].sort((a, b) => a - b);
  const next = active.find((m) => m > month);
  const prev = [...active].reverse().find((m) => m < month);
  const llm = result.mode === "live";

  return (
    <div className="flex min-h-0 flex-col">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        {streaming ? (
          <span className="inline-flex items-center gap-1.5 text-primary">
            <span className="size-2 animate-pulse rounded-full bg-primary" />
            Live · M{live.month} {monthLabel(result, live.month, "long")} · {live.plans.length} plans, {live.rounds.length} rounds so far
          </span>
        ) : (
          <>
            <div className="inline-flex rounded-md border border-border p-0.5">
              {(["month", "season"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setScope(s)}
                  className={cn("rounded px-2 py-0.5", scope === s ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  {s === "month" ? `M${month} only` : `M0–M${month}`}
                </button>
              ))}
            </div>
            <span className="text-muted-foreground">
              {llm ? "Agents reasoned with the model from their own Cognee memory" : "Replay: standard plans and autopilot moves (no model, no memory)"}
            </span>
          </>
        )}
      </div>
      <div ref={scroller} className="max-h-[820px] min-h-[320px] space-y-3 overflow-y-auto pr-1">
        {rooms.length === 0 ? (
          <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
            {streaming ? (
              <p>{live.note ?? "Agents are recalling their memory and planning…"}</p>
            ) : (
              <>
                <p>No tender was quoted in M{month}.</p>
                <div className="flex gap-2">
                  {prev !== undefined && (
                    <button type="button" onClick={() => setMonth(prev)} className="rounded border border-border px-2 py-1 text-xs hover:bg-muted">
                      ← M{prev}
                    </button>
                  )}
                  {next !== undefined && (
                    <button type="button" onClick={() => setMonth(next)} className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted">
                      Next negotiation M{next} <CaretRight className="size-3" />
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        ) : (
          rooms.map((r) => <RoomCard key={`${r.month}:${r.tender}`} room={r} result={result} names={names} animate={streaming} />)
        )}
      </div>
    </div>
  );
}

/** Every negotiation on one tender up to a month (newest first), as agent plans and chat threads. */
export function TenderNegotiations({ result, tender, month }: { result: SeasonResult; tender: string; month: number }) {
  const names = partyNames(result);
  const rooms = roomsFromResult(result, Array.from({ length: month + 1 }, (_, k) => month - k)).filter((r) => r.tender === tender);
  if (!rooms.length) return <p className="text-sm text-muted-foreground">No quotes yet.</p>;
  return (
    <div className="space-y-3">
      {rooms.map((r) => (
        <RoomCard key={r.month} room={r} result={result} names={names} animate={false} />
      ))}
    </div>
  );
}
