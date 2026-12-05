/**
 * The season analyst: a chat dock pinned to the bottom of every page. It sees the season the console is showing
 * (scenario + viewed month + the page you are on), reads negotiations and private briefs, and runs what-ifs that
 * you can apply to the console in one click.
 */
import { ArrowsClockwise, CaretDown, CaretUp, Check, ChatCircleDots, CircleNotch, MagnifyingGlass, PaperPlaneRight, Sparkle, Stop, TrashSimple, X } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { SeasonResult, SeasonScenario } from "@shared/world-api";
import { askAgent, errorMessage, type AgentEvent } from "@/lib/api";
import { useDetail } from "@/lib/detail";
import { useVaultUrl } from "@/lib/queries";
import { applyScenario, useSeason } from "@/lib/season";
import { cn } from "@/lib/utils";
import { Dashboard, extractDashboard } from "./dashboard";
import { RichText } from "./rich-text";

type Part = { kind: "text"; text: string } | { kind: "tool"; name: string; label: string; scenario?: SeasonScenario };
interface Msg {
  role: "user" | "assistant";
  parts: Part[];
  error?: string;
  month?: number;
  /** Scenario the question was asked under. */
  scenario?: SeasonScenario;
}

const KEY = "nudge.agent.v1";
const newSession = () => `s-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

function load(): { session: string; messages: Msg[]; open: boolean; hidden: boolean } {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { session: string; messages: Msg[]; open: boolean; hidden: boolean } | null;
    if (v?.session && Array.isArray(v.messages)) return v;
  } catch {
    /* ignore */
  }
  return { session: newSession(), messages: [], open: true, hidden: false };
}

/** What the model sees for an earlier turn: its text plus which tools it used / which scenario it was asked under. */
function wireContent(m: Msg, current: SeasonScenario): string {
  const text = textOf(m).trim();
  if (m.role === "user") return m.scenario && !sameScenario(m.scenario, current) ? `(asked under an earlier scenario, M${m.month ?? "?"})\n${text}` : text;
  const tools = m.parts.filter((p): p is Extract<Part, { kind: "tool" }> => p.kind === "tool").map((p) => p.label);
  return `${text || "(no reply)"}${tools.length ? `\n\n[tools used: ${tools.join("; ")}]` : ""}`;
}

const textOf = (m: Msg) =>
  m.parts
    .filter((p): p is Extract<Part, { kind: "text" }> => p.kind === "text")
    .map((p) => p.text)
    .join("");

interface Focus {
  page: string;
  party?: string;
  tender?: string;
  index?: string;
}

function useFocus(): Focus {
  const d = useDetail();
  return useMemo(() => {
    if (d?.kind === "tender") return { page: "tender", tender: d.id };
    if (d?.kind === "party") return { page: "party", party: d.id };
    if (d?.kind === "index") return { page: "markets", index: d.id };
    return { page: "simulation" };
  }, [d]);
}

function suggestions(focus: Focus, r: SeasonResult | null): string[] {
  const party = r?.parties.find((p) => p.id === focus.party)?.name;
  const tender = r?.tenders.find((t) => t.id === focus.tender)?.title;
  const escalated = r?.tenders.find((t) => r.decisions.some((d) => d.tender === t.id))?.title;
  if (focus.page === "tender" && tender)
    return [`Walk me through the ${tender} negotiations round by round`, `Why did the winner beat the other bidders on ${tender}?`, `What if this tender's input index jumps 30% next month?`];
  if (focus.page === "party" && party)
    return [`What is ${party}'s position and biggest risk this season?`, `What if ${party} switches to runway liquidity?`, `Build a dashboard of ${party}'s contracts and margins`];
  if (focus.page === "markets") return ["Which index moves hurt the chain the most?", "What if freight spikes 80% in M5?", "Which contracts are index-linked, and to what?"];
  return [
    escalated ? `Why is ${escalated} escalated, and should I approve it?` : "Summarize the season in 4 bullets",
    "What if DRAM jumps 40% in M2?",
    "Build a dashboard of every award vs the buyer's fair price",
    "Which supplier carries the most risk this season?",
  ];
}

const sameScenario = (a: SeasonScenario, b: SeasonScenario) => {
  const norm = (s: SeasonScenario) =>
    JSON.stringify({
      seed: s.seed,
      shocks: [...s.shocks].map((x) => `${x.index}|${x.month}|${x.pct.toFixed(4)}`).sort(),
      approvals: [...s.approvals].sort(),
      liquidity: Object.entries(s.liquidity).sort(),
    });
  return norm(a) === norm(b);
};

function ToolChip({ part, current }: { part: Extract<Part, { kind: "tool" }>; current: SeasonScenario }) {
  const what = part.name === "what_if";
  const applied = part.scenario ? sameScenario(part.scenario, current) : false;
  return (
    <div className={cn("my-1.5 flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs", what ? "border-primary/30 bg-primary/5" : "border-border bg-background/50")}>
      {what ? <ArrowsClockwise className="size-3.5 shrink-0 text-primary" /> : <MagnifyingGlass className="size-3.5 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1 text-muted-foreground">{part.label}</span>
      {part.scenario &&
        (applied ? (
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
            <Check className="size-3.5" /> showing in console
          </span>
        ) : (
          <button type="button" onClick={() => applyScenario(part.scenario!)} className="rounded-full bg-primary px-2.5 py-0.5 font-medium text-primary-foreground hover:bg-primary/90">
            Apply to console
          </button>
        ))}
    </div>
  );
}

function Bubble({ msg, busy, current }: { msg: Msg; busy: boolean; current: SeasonScenario }) {
  if (msg.role === "user")
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-lg bg-primary px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap text-primary-foreground">{textOf(msg)}</div>
      </div>
    );
  // Group consecutive text parts so a dashboard block split across tool calls still parses.
  const groups: Part[] = [];
  for (const p of msg.parts) {
    const last = groups.at(-1);
    if (p.kind === "text" && last?.kind === "text") groups[groups.length - 1] = { kind: "text", text: last.text + p.text };
    else groups.push(p);
  }
  const empty = !groups.some((p) => (p.kind === "text" ? p.text.trim() : true));
  const hasSpec = groups.some((p) => p.kind === "text" && p.text.includes("```dashboard"));
  return (
    <div className="flex justify-start">
      <div className={cn("rounded-lg bg-muted px-3.5 py-2 text-sm leading-relaxed text-foreground/90", hasSpec ? "w-full" : "max-w-[92%]")}>
        {groups.map((p, i) => {
          if (p.kind === "tool") return <ToolChip key={i} part={p} current={current} />;
          const { text, spec, building } = extractDashboard(p.text.replace(/\n*\[tools used:[^\]]*\]\s*$/i, ""));
          return (
            <div key={i}>
              {text.trim() && <RichText text={text.trim()} />}
              {building && !busy && <p className="mt-1 text-xs text-muted-foreground">The dashboard was cut off. Ask for fewer widgets.</p>}
              {building && busy && (
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CircleNotch className="size-3.5 animate-spin" /> Building dashboard…
                </p>
              )}
              {spec && <Dashboard spec={spec} />}
            </div>
          );
        })}
        {empty && busy && <CircleNotch className="size-4 animate-spin text-muted-foreground" />}
        {msg.error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{msg.error}</p>}
      </div>
    </div>
  );
}

export function AgentDock() {
  const initial = useMemo(load, []);
  const [session, setSession] = useState(initial.session);
  const [messages, setMessages] = useState<Msg[]>(initial.messages);
  const [open, setOpen] = useState(initial.open);
  const [hidden, setHidden] = useState(initial.hidden);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const base = useVaultUrl();
  const { scenario, month, result, view } = useSeason();
  const focus = useFocus();

  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ session, messages, open, hidden }));
    } catch {
      /* ignore */
    }
  }, [session, messages, open, hidden]);

  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
  }, [input]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, open]);

  const patchLast = (fn: (m: Msg) => Msg) =>
    setMessages((prev) => {
      const copy = [...prev];
      copy[copy.length - 1] = fn(copy[copy.length - 1]!);
      return copy;
    });

  const send = async (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    setOpen(true);
    setHidden(false);
    const m = result ? Math.min(month, result.world.horizon_months) : month;
    const history: Msg[] = [...messages, { role: "user", parts: [{ kind: "text", text }], month: m, scenario }];
    setMessages([...history, { role: "assistant", parts: [] }]);
    setInput("");
    setBusy(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const onEvent = (e: AgentEvent) => {
      if (e.t === "text") {
        patchLast((msg) => {
          const parts = [...msg.parts];
          const last = parts.at(-1);
          if (last?.kind === "text") parts[parts.length - 1] = { kind: "text", text: last.text + e.v };
          else parts.push({ kind: "text", text: e.v });
          return { ...msg, parts };
        });
      } else if (e.t === "tool") patchLast((msg) => ({ ...msg, parts: [...msg.parts, { kind: "tool", name: e.name, label: e.label, scenario: e.scenario }] }));
      else if (e.t === "error") patchLast((msg) => ({ ...msg, error: e.v }));
    };
    try {
      await askAgent(
        base,
        {
          session,
          scenario,
          month: m,
          focus,
          run_id: view === "replay" ? undefined : view,
          messages: history.slice(-20).map((x) => ({ role: x.role, content: wireContent(x, scenario) })),
        },
        onEvent,
        ctrl.signal,
      );
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) patchLast((msg) => ({ ...msg, error: `Couldn't reach the analyst: ${errorMessage(e)}` }));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const stop = () => abortRef.current?.abort();
  const clear = () => {
    abortRef.current?.abort();
    setMessages([]);
    setSession(newSession());
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send(input);
    }
  };

  if (hidden)
    return (
      <div className="pointer-events-none sticky bottom-4 z-40 flex justify-end px-4">
        <button
          type="button"
          onClick={() => setHidden(false)}
          className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-border bg-card px-3.5 py-2 text-sm text-foreground shadow-lg hover:bg-accent"
        >
          <ChatCircleDots weight="fill" className="size-4 text-primary" /> Ask the analyst
          {busy && <CircleNotch className="size-3.5 animate-spin text-muted-foreground" />}
        </button>
      </div>
    );

  const hasMsgs = messages.length > 0;
  return (
    <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: "easeOut" }} className="pointer-events-none sticky bottom-0 z-40 flex justify-center px-4 pt-2 pb-4">
      <div className="pointer-events-auto relative w-full max-w-3xl rounded-2xl border border-border bg-card/95 shadow-xl ring-1 ring-black/[0.02] backdrop-blur supports-[backdrop-filter]:bg-card/85">
        <div className="pointer-events-none absolute -top-px left-1/2 h-px w-40 -translate-x-1/2 bg-gradient-to-r from-transparent via-primary/40 to-transparent" aria-hidden />

        <div className="flex items-center justify-between px-4 pt-2">
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Sparkle className="size-3.5" weight="fill" /> Season analyst
            <span className="font-normal opacity-70">· viewing M{result ? Math.min(month, result.world.horizon_months) : month}</span>
          </span>
          <div className="flex items-center gap-1">
            {hasMsgs && (
              <button type="button" onClick={clear} title="New conversation" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
                <TrashSimple className="size-3.5" />
              </button>
            )}
            {hasMsgs && (
              <button type="button" onClick={() => setOpen(!open)} title={open ? "Collapse" : "Show conversation"} className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
                {open ? <CaretDown className="size-3.5" /> : <CaretUp className="size-3.5" />}
              </button>
            )}
            <button type="button" onClick={() => setHidden(true)} title="Hide" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
              <X className="size-3.5" />
            </button>
          </div>
        </div>

        {hasMsgs && open && (
          <div ref={scrollRef} className="max-h-[48vh] space-y-3 overflow-y-auto border-b border-border px-4 pt-2 pb-4">
            {messages.map((m, i) => (
              <Bubble key={i} msg={m} busy={busy && i === messages.length - 1} current={scenario} />
            ))}
          </div>
        )}

        {!hasMsgs && (
          <div className="flex flex-wrap gap-2 px-3 pt-2">
            {suggestions(focus, result).map((s) => (
              <button key={s} type="button" onClick={() => void send(s)} className="rounded-full border border-border bg-muted/40 px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
                {s}
              </button>
            ))}
          </div>
        )}

        <div className="p-3">
          <div className="flex items-end gap-2">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Sparkle className="size-4" weight="fill" />
            </div>
            <textarea
              ref={taRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              placeholder="Ask about a tender, a party, a negotiation, or a what-if…"
              className="max-h-40 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            {busy ? (
              <button type="button" onClick={stop} title="Stop" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground hover:bg-accent">
                <Stop className="size-4" weight="fill" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void send(input)}
                disabled={!input.trim()}
                title="Send"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-all hover:bg-primary/90 active:scale-95 disabled:pointer-events-none disabled:opacity-40"
              >
                <PaperPlaneRight className="size-4" weight="fill" />
              </button>
            )}
          </div>
          <p className="mt-1.5 pl-10 text-[11px] text-muted-foreground/70">Grounded on the season you're viewing · what-ifs re-run every agent · Enter to send, Shift+Enter for a new line</p>
        </div>
      </div>
    </motion.div>
  );
}
