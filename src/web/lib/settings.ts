/**
 * Browser-held credentials and endpoints for the owner console. Kept in localStorage and exposed as a tiny
 * external store so every hook re-renders (and every query key changes) when one is edited.
 */
import { useSyncExternalStore } from "react";

export const SETTING_DEFAULTS = {
  ownerKey: "dev-owner-key",
  vaultToken: "dev-owner-token",
  /** Empty = use the vault URL the desk reports in /api/owner/overview. */
  vaultUrl: "",
} as const;

export type SettingKey = keyof typeof SETTING_DEFAULTS;

const STORAGE_PREFIX = "nudge.";
const listeners = new Set<() => void>();

export function getSetting(key: SettingKey): string {
  try {
    const v = localStorage.getItem(STORAGE_PREFIX + key);
    return v ?? SETTING_DEFAULTS[key];
  } catch {
    return SETTING_DEFAULTS[key];
  }
}

export function setSetting(key: SettingKey, value: string) {
  try {
    if (value === SETTING_DEFAULTS[key]) localStorage.removeItem(STORAGE_PREFIX + key);
    else localStorage.setItem(STORAGE_PREFIX + key, value);
  } catch {
    /* storage unavailable: keep defaults */
  }
  for (const l of listeners) l();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => e.key?.startsWith(STORAGE_PREFIX) && cb();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSetting(key: SettingKey): string {
  return useSyncExternalStore(
    subscribe,
    () => getSetting(key),
    () => SETTING_DEFAULTS[key],
  );
}

/** Local fallback when the desk is down and no override is set. Matches .dev.vars.example. */
export const LOCAL_VAULT_URL = "http://127.0.0.1:8788";

/** Deployed on Workers, the simulation runs in the same Worker under /api/vault. */
export const HOSTED_VAULT_URL = typeof window !== "undefined" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname) ? `${window.location.origin}/api/vault` : null;
