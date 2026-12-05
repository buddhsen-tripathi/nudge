/** The detail side panel (tender, party or index) opened from anywhere on the simulation screen. */
import { useSyncExternalStore } from "react";

export type Detail = { kind: "tender" | "party" | "index"; id: string } | null;

let detail: Detail = null;
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function openDetail(d: Detail) {
  detail = d;
  listeners.forEach((l) => l());
}
export const closeDetail = () => openDetail(null);
export const useDetail = () => useSyncExternalStore(subscribe, () => detail, () => null);
