/**
 * Season state for the console: the scenario being run (persisted), the month the operator is looking at,
 * and helpers that read a season result "as of" that month.
 */
import { useMemo, useSyncExternalStore } from "react";
import type { Award, Liquidity, SeasonEvent, SeasonResult, SeasonScenario, ShockEvent, TenderRange, TenderRun, TenderStatus } from "@shared/world-api";
import type { Bucket } from "@/components/ui/status-pill";
import { useRunResult, useSeasonRun, useWorld } from "./queries";

// ---------------------------------------------------------------------------
// Shock catalog (what-if events the operator can switch on)
// ---------------------------------------------------------------------------

export interface ShockOption extends ShockEvent {
  id: string;
  short: string;
}

export const SHOCKS: ShockOption[] = [
  { id: "dram", short: "DRAM +22%", month: 4, index: "idx_dram_8gb", pct: 0.22, label: "DRAM contract prices jump 22%" },
  { id: "red_sea", short: "Freight +45%", month: 7, index: "idx_container_freight", pct: 0.45, label: "Red Sea diversions: trans-Pacific freight +45%" },
  { id: "oled_glut", short: "OLED −12%", month: 2, index: "idx_oled_panel_11", pct: -0.12, label: "OLED panel glut: tablet panel prices fall 12%" },
  { id: "lithium", short: "Lithium +35%", month: 3, index: "idx_lithium_carbonate", pct: 0.35, label: "Lithium carbonate spikes 35%" },
  { id: "n3_hike", short: "N3 wafers +12%", month: 1, index: "idx_wafer_n3", pct: 0.12, label: "Foundry raises N3 wafer prices 12%" },
];

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface ScenarioState {
  seed: number;
  /** Catalog shocks switched on. */
  shocks: string[];
  /** Shocks outside the catalog (e.g. applied from an agent what-if). */
  custom: ShockEvent[];
  approvals: string[];
  liquidity: Record<string, Liquidity>;
}

const DEFAULT_STATE: ScenarioState = { seed: 7, shocks: ["dram", "red_sea"], custom: [], approvals: [], liquidity: {} };
const KEY = "nudge.scenario.v1";

function load(): ScenarioState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_STATE;
    const v = JSON.parse(raw) as Partial<ScenarioState>;
    return { ...DEFAULT_STATE, ...v };
  } catch {
    return DEFAULT_STATE;
  }
}

let scenarioState: ScenarioState = typeof window === "undefined" ? DEFAULT_STATE : load();
/** Nothing stored: open on the whole season (clamped to the horizon once it is known). */
const END = 99;
function loadMonth(): number {
  try {
    const v = sessionStorage.getItem("nudge.month");
    return v === null ? END : Number(v) || 0;
  } catch {
    return END;
  }
}

function loadView(): string {
  try {
    return sessionStorage.getItem("nudge.view") ?? "replay";
  } catch {
    return "replay";
  }
}

let cursor = { month: typeof window === "undefined" ? 0 : loadMonth(), playing: false, view: typeof window === "undefined" ? "replay" : loadView() };
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function updateScenario(fn: (s: ScenarioState) => ScenarioState, keepView = false) {
  scenarioState = fn(scenarioState);
  // A changed scenario is a new season: show its replay, not a stored run of another scenario.
  if (!keepView) setViewRaw("replay");
  try {
    localStorage.setItem(KEY, JSON.stringify(scenarioState));
  } catch {
    /* ignore */
  }
  notify();
}

export const resetScenario = () => updateScenario(() => DEFAULT_STATE);
export const toggleShock = (id: string) => updateScenario((s) => ({ ...s, shocks: s.shocks.includes(id) ? s.shocks.filter((x) => x !== id) : [...s.shocks, id] }));
export const approve = (tender: string) => updateScenario((s) => ({ ...s, approvals: [...new Set([...s.approvals, tender])] }));
export const unapprove = (tender: string) => updateScenario((s) => ({ ...s, approvals: s.approvals.filter((x) => x !== tender) }));
export const removeCustomShock = (i: number) => updateScenario((s) => ({ ...s, custom: s.custom.filter((_, k) => k !== i) }));

/** Adopt a full scenario (e.g. an agent's what-if): catalog shocks by id, the rest as custom shocks. */
export function applyScenario(sc: SeasonScenario, keepView = false) {
  const ids: string[] = [];
  const custom: ShockEvent[] = [];
  for (const x of sc.shocks) {
    const hit = SHOCKS.find((o) => o.index === x.index && o.month === x.month && Math.abs(o.pct - x.pct) < 1e-6);
    if (hit) ids.push(hit.id);
    else custom.push(x);
  }
  updateScenario(() => ({ seed: sc.seed, shocks: ids, custom, approvals: [...sc.approvals], liquidity: { ...sc.liquidity } }), keepView);
}
export const setSeed = (seed: number) => updateScenario((s) => ({ ...s, seed }));
export const setLiquidity = (party: string, mode: Liquidity | null) =>
  updateScenario((s) => {
    const liquidity = { ...s.liquidity };
    if (mode) liquidity[party] = mode;
    else delete liquidity[party];
    return { ...s, liquidity };
  });

export function setMonth(month: number) {
  cursor = { ...cursor, month };
  try {
    sessionStorage.setItem("nudge.month", String(month));
  } catch {
    /* ignore */
  }
  notify();
}
function setViewRaw(view: string) {
  if (cursor.view === view) return;
  cursor = { ...cursor, view };
  try {
    sessionStorage.setItem("nudge.view", view);
  } catch {
    /* ignore */
  }
}

/** Show the deterministic replay ("replay") or a stored live run (its id, with its scenario adopted). */
export function setView(view: string, scenario?: SeasonScenario) {
  if (scenario) applyScenario(scenario, true);
  setViewRaw(view);
  notify();
}

export function setPlaying(playing: boolean) {
  cursor = { ...cursor, playing };
  notify();
}

export const useScenarioState = () => useSyncExternalStore(subscribe, () => scenarioState, () => DEFAULT_STATE);
export const useCursor = () => useSyncExternalStore(subscribe, () => cursor, () => cursor);

function toScenario(s: ScenarioState): SeasonScenario {
  return {
    seed: s.seed,
    shocks: [...SHOCKS.filter((x) => s.shocks.includes(x.id)).map(({ month, index, pct, label }) => ({ month, index, pct, label })), ...s.custom],
    approvals: [...s.approvals].sort(),
    liquidity: s.liquidity,
  };
}

/** The world, the season for the current scenario, and the month being viewed. */
export function useSeason() {
  const state = useScenarioState();
  const scenario = useMemo(() => toScenario(state), [state]);
  const world = useWorld();
  const replay = useSeasonRun(scenario);
  const { month, playing, view } = useCursor();
  const stored = useRunResult(view === "replay" ? null : view);
  const run = view === "replay" ? replay : stored;
  const result = run.data ?? null;
  const m = result ? Math.min(month, result.world.horizon_months) : month;
  return { state, scenario, world: world.data?.world ?? null, result, month: m, playing, run, view, worldQuery: world };
}

// ---------------------------------------------------------------------------
// Reading a season as of a month
// ---------------------------------------------------------------------------

export const LIVE: ReadonlySet<TenderStatus> = new Set(["AWARDED", "DELIVERING", "DELIVERED"]);

export function statusAt(t: TenderRun, m: number): TenderStatus {
  return t.status_by_month[Math.max(0, Math.min(m, t.status_by_month.length - 1))] ?? t.status;
}

export const STATUS_BUCKET: Record<TenderStatus, Bucket> = {
  PLANNED: "neutral",
  BLOCKED: "error",
  OPEN: "progress",
  ESCALATED: "caution",
  PILOT: "progress",
  AWARDED: "positive",
  DELIVERING: "positive",
  DELIVERED: "positive",
  FAILED: "error",
};

export const STATUS_LABEL: Record<TenderStatus, string> = {
  PLANNED: "planned",
  BLOCKED: "blocked",
  OPEN: "quoting",
  ESCALATED: "needs decision",
  PILOT: "pilot",
  AWARDED: "awarded",
  DELIVERING: "delivering",
  DELIVERED: "delivered",
  FAILED: "failed",
};

/** The buyer's latest projected range at or before month m. */
export function rangeAt(t: TenderRun, m: number): TenderRange | null {
  const r = t.range_history.filter((x) => x.month <= m).at(-1);
  return r ?? null;
}

export interface Holder {
  party: string;
  stage: "pilot" | "award";
  price: number;
  month: number;
}

/** Who holds the tender at month m (pilot or award), and who has been ruled out by then. */
export function holderAt(r: SeasonResult, tender: string, m: number): { holder: Holder | null; excluded: string[] } {
  let holder: Holder | null = null;
  const excluded: string[] = [];
  for (const e of r.events) {
    if (e.month > m) break;
    if (e.tender !== tender) continue;
    if (e.kind === "PILOT_BOOKED" && e.counterparty) holder = { party: e.counterparty, stage: "pilot", price: e.price ?? 0, month: e.month };
    else if (e.kind === "AWARDED" && e.counterparty) holder = { party: e.counterparty, stage: "award", price: e.price ?? 0, month: e.month };
    else if (e.kind === "PILOT_FAILED") {
      excluded.push(e.party);
      if (holder?.party === e.party) holder = null;
    }
  }
  return { holder, excluded };
}

export function awardAt(t: TenderRun, m: number): Award | null {
  return t.award && t.award.month <= m && LIVE.has(statusAt(t, m)) ? t.award : null;
}

export const eventsUpTo = (r: SeasonResult, m: number) => r.events.filter((e) => e.month <= m);

export function partyNames(r: SeasonResult | null): Map<string, string> {
  return new Map((r?.parties ?? []).map((p) => [p.id, p.name]));
}

export function monthLabel(r: SeasonResult | null, m: number, style: "short" | "long" = "short"): string {
  const iso = r?.months[m];
  if (!iso) return `M${m}`;
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", { month: "short", year: style === "long" ? "numeric" : "2-digit", timeZone: "UTC" });
}

/** Contracted spend / revenue live by month m (index-adjusted settlement once delivered). */
export function committedAt(r: SeasonResult, party: string, m: number) {
  let spend = 0;
  let revenue = 0;
  for (const t of r.tenders) {
    const a = awardAt(t, m);
    if (!a) continue;
    const gross = statusAt(t, m) === "DELIVERED" && t.settlement ? t.settlement.gross : a.terms.unit_price * (t.quantity ?? 0);
    if (t.buyer === party) spend += gross;
    if (a.bidder === party) revenue += gross;
  }
  return { spend, revenue };
}

export const involves = (e: SeasonEvent, party: string) => e.party === party || e.counterparty === party;

export function termsShort(a: { terms: Award["terms"] }): string {
  const t = a.terms;
  const pay = t.net_days === 0 ? "prepaid" : `Net-${t.net_days}${t.upfront_pct > 0 ? ` · ${Math.round(t.upfront_pct * 100)}% up` : ""}`;
  const idx = t.price_adjustment ? ` · ${Math.round(t.price_adjustment.pass_through_pct * 100)}% index-linked` : "";
  return `${pay}${idx}`;
}
