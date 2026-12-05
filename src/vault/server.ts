/**
 * Seller vault HTTP service (runs inside the seller's Archil sandbox).
 *
 *   POST /rounds          desk → vault, one negotiation round    (x-vault-desk-token)
 *   GET  /info            public key, runtime, model route        (x-vault-desk-token or owner)
 *   GET  /owner/mandate   the private mandate, owner only          (x-vault-owner-token)
 *   PATCH /owner/mandate  edit approved knobs, owner only
 *   POST /owner/mandate/reset
 *   GET  /owner/market    partner + index feeds, resolved unit costs and floors
 *   POST /owner/market/observations   { feed_id, value, at? }  record a new price
 *   POST /owner/market/reset
 *   GET  /owner/memory    negotiation-memory status and recent activity
 *   POST /owner/memory/flush
 *   POST /owner/memory/recall  { buyer_id, group_id? }   what memory would brief the strategist
 *   POST /owner/simulate  what-if negotiation against the live mandate + market, nothing persisted
 *   GET  /owner/world     the preset supply-chain world (parties, policies, tenders) and its default scenario
 *   POST /owner/world/season  { scenario }   run every party's agent through the season, nothing persisted
 *   POST /owner/world/agent   { session, scenario, month, focus?, messages }   analyst agent, NDJSON stream
 *   POST /owner/world/runs    { scenario }   live season: every party's agent reasons with the model and its memory, NDJSON stream
 *   GET  /owner/world/runs    stored live runs;  GET /owner/world/runs/:id  one run
 *   GET  /owner/world/memory  per-party memory datasets and seeding state;  POST /owner/world/memory/seed
 *   GET  /owner/world/memory/graph/:party   a party's knowledge graph (Cognee)
 *
 * The desk token can only run rounds and read public info. Only the owner
 * token can read or change the mandate, and the owner talks to the vault
 * directly: mandates never transit the desk.
 */
import type { MemoryStatus } from "./memory.ts";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { RoundRequest } from "../shared/vault-api.ts";
import type { VaultInfo } from "../shared/vault-api.ts";
import { decideRound } from "./engine.ts";
import type { GovernedModel } from "./governance.ts";
import type { VaultSigner } from "./keys.ts";
import { MandatePatch } from "./mandate.ts";
import type { MarketView, MemoryView } from "../shared/owner-api.ts";
import { marketSummary, Observation, priceAt, resolveEconomics } from "./market.ts";
import type { CogneeNegotiationMemory } from "./recall.ts";
import { marketFact } from "./recall.ts";
import { simulate, SimulationRequest } from "./simulate.ts";
import { createWorldRoutes, type RunStorePort } from "./world/routes.ts";
import type { WebSearch } from "./web-search.ts";
import type { SeasonMemory } from "./world/season-memory.ts";
import type { MandateStore, MarketStore } from "./store.ts";

/** A recorded price that moves a feed at least this much (vs its previous point) becomes a memory fact. */
const MEMORABLE_MOVE = 0.03;

export interface VaultConfig {
  deskToken: string;
  ownerToken: string;
  allowedOrigins: string[];
  runtime: "archil-sandbox" | "local";
  sandboxId: string | null;
  memory?: MemoryStatus;
}

function safeEqual(a: string | undefined, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface VaultServices {
  /** Partner and market price feeds. Absent: costs are the mandate's static numbers. */
  market?: MarketStore | null;
  /** Negotiation memory (Cognee Cloud). */
  memory?: CogneeNegotiationMemory | null;
  /** Per-party season memory (Cognee) for the supply-chain world. */
  seasonMemory?: SeasonMemory | null;
  /** Stored live season runs. */
  runs?: RunStorePort | null;
  /** Real-world web search (You.com) for the analyst and live agents. */
  search?: WebSearch | null;
}

export function createVaultApp(cfg: VaultConfig, store: MandateStore, model: GovernedModel, signer: VaultSigner, services: VaultServices = {}) {
  const marketStore = services.market ?? null;
  const memory = services.memory ?? null;
  const seasonMemory = services.seasonMemory ?? null;
  const runs = services.runs ?? null;
  const app = new Hono();
  // Rounds are processed one at a time per deal so the history the desk sent is the history we decide on.
  const dealLocks = new Map<string, Promise<unknown>>();

  app.use(
    "/owner/*",
    cors({
      origin: (origin) => (cfg.allowedOrigins.includes(origin) || cfg.allowedOrigins.includes("*") ? origin : null),
      allowHeaders: ["content-type", "x-vault-owner-token"],
      allowMethods: ["GET", "PATCH", "POST", "OPTIONS"],
    }),
  );
  app.use("/info", cors({ origin: (o) => (cfg.allowedOrigins.includes(o) || cfg.allowedOrigins.includes("*") ? o : null) }));

  const isDesk = (h: string | undefined) => safeEqual(h, cfg.deskToken);
  const isOwner = (h: string | undefined) => safeEqual(h, cfg.ownerToken);

  app.get("/health", (c) => c.json({ ok: true }));

  app.get("/info", async (c) => {
    const m = await store.load();
    const info: VaultInfo = {
      seller_id: m.seller_id,
      public_key: signer.publicKeyHex,
      runtime: cfg.runtime,
      sandbox_id: cfg.sandboxId,
      model_route: model.route,
      model: model.model,
      mandate_version: m.version,
      liquidity_mode: m.liquidity_mode,
      ...(cfg.memory ? { memory: cfg.memory } : {}),
      ...(marketStore
        ? await marketStore.load().then((b) => ({ market: { version: b.version, feeds: Object.keys(b.feeds).length, updated_at: b.updated_at } }))
        : {}),
    };
    return c.json(info);
  });

  app.post("/rounds", async (c) => {
    if (!isDesk(c.req.header("x-vault-desk-token"))) return c.json({ error: "unauthorized" }, 401);
    const body = RoundRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid round request", issues: body.error.issues.slice(0, 5) }, 400);
    const dealId = body.data.deal_id;
    const previous = dealLocks.get(dealId) ?? Promise.resolve();
    const run = previous.then(async () =>
      decideRound({ mandate: await store.load(), model, signer, market: marketStore ? await marketStore.load() : null, memory }, body.data),
    );
    dealLocks.set(dealId, run.catch(() => undefined));
    try {
      return c.json(await run);
    } finally {
      if (dealLocks.get(dealId) === run) dealLocks.delete(dealId);
    }
  });

  app.use("/owner/*", async (c, next) => {
    if (c.req.method === "OPTIONS") return next();
    if (!isOwner(c.req.header("x-vault-owner-token"))) return c.json({ error: "owner token required" }, 401);
    return next();
  });

  app.get("/owner/mandate", async (c) => c.json(await store.load()));

  app.patch("/owner/mandate", async (c) => {
    const patch = MandatePatch.safeParse(await c.req.json().catch(() => null));
    if (!patch.success) return c.json({ error: "invalid mandate patch", issues: patch.error.issues.slice(0, 5) }, 400);
    return c.json(await store.update(patch.data));
  });

  app.post("/owner/mandate/reset", async (c) => c.json(await store.reset()));

  const marketView = async (): Promise<MarketView> => {
    const book = await marketStore!.load();
    const now = new Date();
    const mandate = await store.load();
    const economics = Object.entries(resolveEconomics(mandate, book, now)).map(([listing_id, e]) => ({
      listing_id,
      unit_cost: e.unit_cost,
      floor: e.floor,
      planning_unit_cost: e.base_unit_cost,
      cost_drift: e.cost_drift,
      cost_vol: e.cost_vol,
      cost_trend: e.cost_trend,
      components: e.components,
    }));
    return { version: book.version, updated_at: book.updated_at, feeds: marketSummary(book, now), economics };
  };

  app.get("/owner/market", async (c) => (marketStore ? c.json(await marketView()) : c.json({ error: "market feeds not configured" }, 404)));

  app.post("/owner/market/observations", async (c) => {
    if (!marketStore) return c.json({ error: "market feeds not configured" }, 404);
    const body = (await c.req.json().catch(() => null)) as { feed_id?: unknown; value?: unknown; at?: unknown } | null;
    const obs = Observation.safeParse({ value: body?.value, at: typeof body?.at === "string" ? body.at : new Date().toISOString() });
    const book = await marketStore.load();
    const feed = typeof body?.feed_id === "string" ? book.feeds[body.feed_id] : undefined;
    if (!feed || !obs.success) return c.json({ error: "body must be { feed_id: <known feed>, value: number > 0, at?: ISO date }" }, 400);
    const at = new Date(obs.data.at);
    const previous = priceAt(feed, at);
    await marketStore.observe(feed.id, obs.data);
    const move = obs.data.value / previous.value - 1;
    if (memory && Math.abs(move) >= MEMORABLE_MOVE) {
      // Percent move only, and suppliers stay anonymous: partner prices and identities are private cost data.
      const days = Math.max(1, Math.round((at.getTime() - new Date(previous.at).getTime()) / 86_400_000));
      memory.record([marketFact(obs.data.at.slice(0, 10), feed.kind === "PARTNER" ? `${feed.unit} input` : feed.name, feed.kind, move, days)]);
      memory.invalidate();
    }
    return c.json(await marketView());
  });

  app.post("/owner/market/reset", async (c) => {
    if (!marketStore) return c.json({ error: "market feeds not configured" }, 404);
    await marketStore.reset();
    return c.json(await marketView());
  });

  app.get("/owner/memory", (c) => {
    const view: MemoryView = memory
      ? { enabled: true, dataset: memory.datasetName, ...memory.counts, recent: memory.log.slice(-30).reverse() }
      : { enabled: false, reason: cfg.memory && !cfg.memory.enabled ? cfg.memory.reason : "not configured" };
    return c.json(view);
  });

  app.post("/owner/memory/flush", async (c) => {
    if (!memory) return c.json({ error: "memory disabled" }, 404);
    await memory.flush();
    return c.json({ ok: true });
  });

  /** What the strategist would be told about a buyer right now (the brief stays with the owner). */
  app.post("/owner/memory/recall", async (c) => {
    if (!memory) return c.json({ error: "memory disabled" }, 404);
    const body = (await c.req.json().catch(() => null)) as { buyer_id?: unknown; group_id?: unknown; listing_title?: unknown } | null;
    if (typeof body?.buyer_id !== "string") return c.json({ error: "body must be { buyer_id, group_id?, listing_title? }" }, 400);
    const started = Date.now();
    const brief = await memory.recall({
      deal_id: `owner_${Date.now().toString(36)}`,
      buyer_id: body.buyer_id,
      group_id: typeof body.group_id === "string" ? body.group_id : null,
      listing_title: typeof body.listing_title === "string" ? body.listing_title : "any product",
    });
    return c.json({ brief, elapsed_ms: Date.now() - started });
  });

  app.post("/owner/simulate", async (c) => {
    const body = SimulationRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid simulation", issues: body.error.issues.slice(0, 5) }, 400);
    if (body.data.strategist === "llm" && model.route === "disabled") return c.json({ error: "no model route configured for the LLM strategist" }, 400);
    try {
      const result = await simulate({ mandate: await store.load(), market: marketStore ? await marketStore.load() : null, model }, body.data);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "simulation failed" }, 400);
    }
  });

  app.route(
    "/",
    createWorldRoutes({ model, seasonMemory, runs, search: services.search ?? null, memoryReason: cfg.memory && !cfg.memory.enabled ? cfg.memory.reason : undefined }),
  );

  return app;
}
