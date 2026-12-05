/**
 * Typed client for the desk (same-origin Worker) and the seller vault (a different origin, called directly from
 * the browser so the private mandate never transits the desk).
 */
import type { DealDetail, EscrowView, Overview } from "@shared/desk-api";
import type { VaultInfo } from "@shared/vault-api";
import type { LiquidityMode, MandatePatch, SellerMandate } from "../../vault/mandate.ts";
import type { FeedSummary, MarketView, MemoryView, SimPersona, SimulationResult } from "@shared/owner-api";
import { getSetting } from "./settings";

export type { FeedSummary, LiquidityMode, MandatePatch, MarketView, MemoryView, SellerMandate, SimPersona, SimulationResult };

/** POST /owner/simulate body (mirrors SimulationRequest in src/vault/simulate.ts; the vault validates it). */
export interface SimulationInput {
  persona: SimPersona;
  history?: "verified" | "none";
  buyer?: { quantity?: number; commitment_months?: number; accepts_index_clause?: boolean; max_effective_unit?: number };
  scenario?: { mandate?: MandatePatch; input_shock_pct?: number; capacity_used_pct?: number; group_open_credit?: number };
  strategist?: "deterministic" | "llm";
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  /** Which service failed: the desk Worker or the seller vault. */
  readonly service: "desk" | "vault";
  /** Machine code from `{ error: CODE, message }` bodies, e.g. VAULT_UNAVAILABLE. */
  readonly code: string | null;

  constructor(service: "desk" | "vault", status: number, message: string, body?: unknown, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.service = service;
    this.status = status;
    this.body = body;
    this.code = code;
  }

  get isNetwork() {
    return this.status === 0;
  }
  get isAuth() {
    return this.status === 401 || this.status === 403;
  }
}

async function request<T>(service: "desk" | "vault", url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new ApiError(service, 0, e instanceof Error ? e.message : "network error");
  }
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!res.ok) {
    const obj = body && typeof body === "object" ? (body as { error?: unknown; message?: unknown }) : null;
    const code = typeof obj?.error === "string" ? obj.error : null;
    const msg =
      typeof obj?.message === "string"
        ? obj.message
        : code ?? (typeof body === "string" && body.length < 200 ? body : res.statusText || `HTTP ${res.status}`);
    throw new ApiError(service, res.status, msg, body, code);
  }
  return body as T;
}

function deskInit(method = "GET", json?: unknown): RequestInit {
  const headers: Record<string, string> = { "x-owner-key": getSetting("ownerKey") };
  if (json !== undefined) headers["content-type"] = "application/json";
  return { method, headers, body: json === undefined ? undefined : JSON.stringify(json) };
}

export const desk = {
  overview: () => request<Overview>("desk", "/api/owner/overview", deskInit()),
  deal: (id: string) => request<DealDetail>("desk", `/api/owner/deals/${encodeURIComponent(id)}`, deskInit()),
  advanceEscrow: (id: string) =>
    request<EscrowView>("desk", `/api/owner/deals/${encodeURIComponent(id)}/escrow/advance`, deskInit("POST")),
};

function vaultInit(method = "GET", json?: unknown): RequestInit {
  const headers: Record<string, string> = { "x-vault-owner-token": getSetting("vaultToken") };
  if (json !== undefined) headers["content-type"] = "application/json";
  return { method, headers, body: json === undefined ? undefined : JSON.stringify(json), mode: "cors" };
}

const join = (base: string, path: string) => `${base.replace(/\/+$/, "")}${path}`;

export const vault = {
  info: (base: string) => request<VaultInfo>("vault", join(base, "/info"), { mode: "cors" }),
  mandate: (base: string) => request<SellerMandate>("vault", join(base, "/owner/mandate"), vaultInit()),
  patch: (base: string, patch: MandatePatch) =>
    request<SellerMandate>("vault", join(base, "/owner/mandate"), vaultInit("PATCH", patch)),
  setLiquidity: (base: string, mode: LiquidityMode) =>
    request<SellerMandate>("vault", join(base, "/owner/mandate/liquidity"), vaultInit("POST", { mode })),
  reset: (base: string) => request<SellerMandate>("vault", join(base, "/owner/mandate/reset"), vaultInit("POST")),
  market: (base: string) => request<MarketView>("vault", join(base, "/owner/market"), vaultInit()),
  observe: (base: string, obs: { feed_id: string; value: number; at?: string }) =>
    request<MarketView>("vault", join(base, "/owner/market/observations"), vaultInit("POST", obs)),
  resetMarket: (base: string) => request<MarketView>("vault", join(base, "/owner/market/reset"), vaultInit("POST")),
  memory: (base: string) => request<MemoryView>("vault", join(base, "/owner/memory"), vaultInit()),
  simulate: (base: string, input: SimulationInput) => request<SimulationResult>("vault", join(base, "/owner/simulate"), vaultInit("POST", input)),
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.isNetwork) return `${e.service === "vault" ? "Vault" : "Desk"} unreachable`;
    if (e.isAuth) return e.service === "vault" ? "Vault owner token rejected" : "Owner key rejected";
    if (e.code === "VAULT_UNAVAILABLE") return "Seller vault unavailable — start it with `pnpm vault`";
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
