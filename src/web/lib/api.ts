/**
 * Typed client for the desk (same-origin Worker) and the seller vault (a different origin, called directly from
 * the browser so the private mandate never transits the desk).
 */
import type { AuditView, BuyerPersona, DealDetail, DealSummary, DeskStatus, NetworkView, PersonaCreated, PersonaInput, PersonaPatch } from "@shared/desk-api";
import type { Listing } from "@shared/catalog";
import type { VaultInfo } from "@shared/vault-api";
import type { MandatePatch, SellerMandate } from "../../vault/mandate.ts";
import type { FeedSummary, MarketView, MemoryView, SimulationInput, SimulationResult } from "@shared/owner-api";
import type { IndexHeadlines, LiveEvent, SeasonResult, SeasonScenario, WorldDef } from "@shared/world-api";

export type HeadlinesView = ({ enabled: true } & IndexHeadlines) | { enabled: false; reason: string };
import { getSetting } from "./settings";

export type { BuyerPersona, FeedSummary, Listing, MandatePatch, MarketView, MemoryView, SellerMandate, SimulationInput, SimulationResult };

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
    const msg = typeof obj?.message === "string" ? obj.message : (code ?? (typeof body === "string" && body.length < 200 ? body : res.statusText || `HTTP ${res.status}`));
    throw new ApiError(service, res.status, msg, body, code);
  }
  return body as T;
}

function deskInit(method = "GET", json?: unknown): RequestInit {
  const headers: Record<string, string> = { "x-owner-key": getSetting("ownerKey") };
  if (json !== undefined) headers["content-type"] = "application/json";
  return { method, headers, body: json === undefined ? undefined : JSON.stringify(json) };
}

const enc = encodeURIComponent;

export const desk = {
  status: () => request<DeskStatus>("desk", "/api/owner/status", deskInit()),
  listings: () => request<Listing[]>("desk", "/api/owner/listings", deskInit()),
  buyers: () => request<BuyerPersona[]>("desk", "/api/owner/buyers", deskInit()),
  createBuyer: (input: PersonaInput) => request<PersonaCreated>("desk", "/api/owner/buyers", deskInit("POST", input)),
  updateBuyer: (id: string, patch: PersonaPatch) => request<BuyerPersona>("desk", `/api/owner/buyers/${enc(id)}`, deskInit("PATCH", patch)),
  deleteBuyer: (id: string) => request<{ ok: true }>("desk", `/api/owner/buyers/${enc(id)}`, deskInit("DELETE")),
  network: () => request<NetworkView>("desk", "/api/owner/network", deskInit()),
  deals: () => request<DealSummary[]>("desk", "/api/owner/deals", deskInit()),
  deal: (id: string) => request<DealDetail>("desk", `/api/owner/deals/${enc(id)}`, deskInit()),
  audit: () => request<AuditView>("desk", "/api/owner/audit", deskInit()),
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
  patch: (base: string, patch: MandatePatch) => request<SellerMandate>("vault", join(base, "/owner/mandate"), vaultInit("PATCH", patch)),
  reset: (base: string) => request<SellerMandate>("vault", join(base, "/owner/mandate/reset"), vaultInit("POST")),
  market: (base: string) => request<MarketView>("vault", join(base, "/owner/market"), vaultInit()),
  observe: (base: string, obs: { feed_id: string; value: number; at?: string }) => request<MarketView>("vault", join(base, "/owner/market/observations"), vaultInit("POST", obs)),
  resetMarket: (base: string) => request<MarketView>("vault", join(base, "/owner/market/reset"), vaultInit("POST")),
  memory: (base: string) => request<MemoryView>("vault", join(base, "/owner/memory"), vaultInit()),
  flushMemory: (base: string) => request<{ ok: true }>("vault", join(base, "/owner/memory/flush"), vaultInit("POST")),
  recall: (base: string, q: { buyer_id: string; group_id?: string | null; listing_title?: string }) =>
    request<{ brief: string | null; elapsed_ms: number }>("vault", join(base, "/owner/memory/recall"), vaultInit("POST", q)),
  simulate: (base: string, input: SimulationInput) => request<SimulationResult>("vault", join(base, "/owner/simulate"), vaultInit("POST", input)),
  world: (base: string) => request<{ world: WorldDef; scenario: SeasonScenario }>("vault", join(base, "/owner/world"), vaultInit()),
  season: (base: string, scenario: SeasonScenario) => request<SeasonResult>("vault", join(base, "/owner/world/season"), vaultInit("POST", { scenario })),
  runs: (base: string) => request<{ runs: RunSummary[]; live: string | null }>("vault", join(base, "/owner/world/runs"), vaultInit()),
  run: (base: string, id: string) => request<SeasonResult>("vault", join(base, `/owner/world/runs/${encodeURIComponent(id)}`), vaultInit()),
  worldMemory: (base: string) => request<MemoryStatusView>("vault", join(base, "/owner/world/memory"), vaultInit()),
  seedMemory: (base: string) => request<SeedState>("vault", join(base, "/owner/world/memory/seed"), vaultInit("POST", {})),
  headlines: (base: string) => request<HeadlinesView>("vault", join(base, "/owner/world/headlines"), vaultInit()),
  memoryGraph: (base: string, party: string) => request<MemoryGraph>("vault", join(base, `/owner/world/memory/graph/${encodeURIComponent(party)}`), vaultInit()),
};

export interface RunSummary {
  id: string;
  started_at: string;
  model: string | null;
  memory: "cognee" | "none";
  shocks: string[];
  approvals: string[];
  awarded: number;
  escalated: number;
  model_calls: number;
}
export interface SeedState {
  status: "idle" | "running" | "done" | "error";
  started_at: string | null;
  finished_at: string | null;
  detail: string;
  facts: number;
}
export interface MemoryStatusView {
  enabled: boolean;
  reason?: string;
  error?: string | null;
  parties: Array<{ party: string; dataset: string; exists: boolean }>;
  seed: SeedState | null;
  log: Array<{ at: string; event: string; detail: string }>;
}
export interface MemoryGraph {
  dataset: string;
  nodes: Array<{ id: string; label: string; type: string; description: string | null }>;
  edges: Array<{ source: string; target: string; label: string }>;
}

/** POST and read an NDJSON stream, one event per line. */
async function ndjson<E>(url: string, body: unknown, onEvent: (e: E) => void, signal?: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { ...vaultInit("POST", body), signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError("vault", 0, e instanceof Error ? e.message : "network error");
  }
  if (!res.ok || !res.body) {
    const b = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError("vault", res.status, b?.error ?? `HTTP ${res.status}`, b);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onEvent(JSON.parse(line) as E);
    }
  }
}

/** Start a live season run: every party's agent reasons with the model and its memory; events stream back. */
export const runLive = (base: string, scenario: SeasonScenario, onEvent: (e: LiveEvent) => void, signal?: AbortSignal) => ndjson<LiveEvent>(join(base, "/owner/world/runs"), { scenario }, onEvent, signal);

export type AgentEvent =
  | { t: "text"; v: string }
  | { t: "tool"; name: string; label: string; scenario?: SeasonScenario }
  | { t: "error"; v: string }
  | { t: "done" };

export interface AgentAsk {
  session: string;
  scenario: SeasonScenario;
  /** A stored live run being viewed (the analyst reads that run instead of the replay). */
  run_id?: string;
  month: number;
  focus?: { page: string; party?: string; tender?: string; index?: string };
  messages: Array<{ role: "user" | "assistant"; content: string }>;
}

/** Ask the season analyst; events stream back as NDJSON. */
export const askAgent = (base: string, ask: AgentAsk, onEvent: (e: AgentEvent) => void, signal?: AbortSignal) => ndjson<AgentEvent>(join(base, "/owner/world/agent"), ask, onEvent, signal);

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.isNetwork) return `${e.service === "vault" ? "Vault" : "Desk"} unreachable`;
    if (e.isAuth) return e.service === "vault" ? "Vault owner token rejected" : "Owner key rejected";
    if (e.code === "VAULT_UNAVAILABLE") return "Seller vault unavailable";
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
