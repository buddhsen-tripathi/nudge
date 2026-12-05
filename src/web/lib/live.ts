/**
 * A live season run in progress: every party's agent planning from its memory and negotiating round by round,
 * streamed from the vault. Module-level so it survives navigation; when the run ends the console switches to it.
 */
import { useSyncExternalStore } from "react";
import type { AgentPlan, Bid, BidRound, SeasonEvent, SeasonResult, SeasonScenario } from "@shared/world-api";
import { errorMessage, runLive } from "./api";

export interface LiveRound {
  tender: string;
  month: number;
  bidder: string;
  round: BidRound;
}

export interface LiveState {
  status: "idle" | "running" | "done" | "error";
  runId: string | null;
  model: string | null;
  memory: "cognee" | "none";
  month: number;
  plans: AgentPlan[];
  rounds: LiveRound[];
  bids: Array<{ tender: string; bid: Bid }>;
  events: SeasonEvent[];
  note: string | null;
  error: string | null;
  startedAt: number | null;
  result: SeasonResult | null;
}

const IDLE: LiveState = { status: "idle", runId: null, model: null, memory: "none", month: 0, plans: [], rounds: [], bids: [], events: [], note: null, error: null, startedAt: null, result: null };
let state: LiveState = IDLE;
let ctrl: AbortController | null = null;
const listeners = new Set<() => void>();
const set = (patch: Partial<LiveState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export const useLive = () => useSyncExternalStore(subscribe, () => state, () => IDLE);

export async function startLive(base: string, scenario: SeasonScenario, onDone: (r: SeasonResult) => void) {
  if (state.status === "running") return;
  ctrl = new AbortController();
  state = { ...IDLE, status: "running", startedAt: Date.now() };
  listeners.forEach((l) => l());
  try {
    await runLive(
      base,
      scenario,
      (e) => {
        switch (e.t) {
          case "start":
            return set({ runId: e.run_id, model: e.model, memory: e.memory });
          case "month":
            return set({ month: e.month });
          case "plan":
            return set({ plans: [...state.plans, e.plan] });
          case "round":
            return set({ rounds: [...state.rounds, { tender: e.tender, month: e.month, bidder: e.bidder, round: e.round }] });
          case "bid":
            return set({ bids: [...state.bids, { tender: e.tender, bid: e.bid }] });
          case "event":
            return set({ events: [...state.events, e.event] });
          case "memory":
            return set({ note: e.detail });
          case "error":
            return set({ status: "error", error: e.message });
          case "result":
            set({ status: "done", result: e.result, note: null });
            onDone(e.result);
        }
      },
      ctrl.signal,
    );
    if (state.status === "running") set({ status: "error", error: "the run ended without a result" });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") set({ status: "idle" });
    else set({ status: "error", error: errorMessage(e) });
  } finally {
    ctrl = null;
  }
}

/** Stop following the stream (the vault finishes the run and stores it). */
export function detachLive() {
  ctrl?.abort();
}

export const resetLive = () => set(IDLE);
