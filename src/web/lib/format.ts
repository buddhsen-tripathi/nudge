const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdWhole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdCompact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });
const intFmt = new Intl.NumberFormat("en-US");
const compactFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** Money is integer cents everywhere in the protocol. */
export function usd(cents: number | null | undefined, opts: { compact?: boolean; whole?: boolean } = {}): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) return "—";
  const dollars = cents / 100;
  if (opts.compact && Math.abs(dollars) >= 10_000) return usdCompact.format(dollars);
  if (opts.whole) return usdWhole.format(dollars);
  return usdFmt.format(dollars);
}

export const int = (n: number | null | undefined) => (n === null || n === undefined ? "—" : intFmt.format(n));
export const compact = (n: number) => compactFmt.format(n);

/** Fraction → percent string. */
export function pct(x: number | null | undefined, digits = 0): string {
  if (x === null || x === undefined || Number.isNaN(x)) return "—";
  return `${(x * 100).toFixed(digits)}%`;
}

export function utility(x: number | null | undefined): string {
  if (x === null || x === undefined) return "—";
  return x.toFixed(3);
}

export function ms(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n < 1) return `${n.toFixed(2)}ms`;
  if (n < 10) return `${n.toFixed(1)}ms`;
  if (n < 10_000) return `${Math.round(n)}ms`;
  return `${(n / 1000).toFixed(1)}s`;
}

export function shortHash(h: string | null | undefined, head = 6, tail = 4): string {
  if (!h) return "—";
  if (h.length <= head + tail + 1) return h;
  return `${h.slice(0, head)}…${tail > 0 ? h.slice(-tail) : ""}`;
}

/** Colon-grouped fingerprint of a hex key, e.g. 3fa1:9c0e:… */
export function fingerprint(hex: string, groups = 6): string {
  return (hex.match(/.{1,4}/g) ?? []).slice(0, groups).join(":");
}

export function clock(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export const humanize = (s: string) => s.replaceAll("_", " ").toLowerCase();
export const titleCase = (s: string) => humanize(s).replace(/\b\w/g, (c) => c.toUpperCase());
