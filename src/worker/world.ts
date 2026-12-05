/**
 * The supply-chain simulation on Workers: the same routes as the Node vault (src/vault/world/routes.ts), with live runs
 * kept in KV instead of on disk. Mounted at /api/vault so the console treats this origin as its vault.
 *
 * Live runs stream for as long as the browser follows them (a Worker cannot keep working once the client is gone),
 * so on Workers "stop following" ends the run. Seeding memory likewise runs inside its request.
 */
import { Hono } from "hono";
import type { SeasonResult } from "../shared/world-api.ts";
import type { VaultInfo } from "../shared/vault-api.ts";
import { GovernedModel, type GovernanceEnv } from "../vault/governance.ts";
import { CogneeMemory, memoryConfig } from "../vault/memory.ts";
import { createWorldRoutes, type RunStorePort } from "../vault/world/routes.ts";
import { RUN_ID, summarize, type RunSummary } from "../vault/world/runs.ts";
import { SeasonMemory } from "../vault/world/season-memory.ts";
import { webSearchFrom } from "../vault/web-search.ts";

export interface WorldEnv extends GovernanceEnv {
  /** Owner token the console sends as x-vault-owner-token. */
  VAULT_OWNER_TOKEN?: string;
  COGNEE_URL?: string;
  COGNEE_TENANT_ID?: string;
  COGNEE_API_KEY?: string;
  /** You.com Search API key: real-world headlines for live agents and the analyst's web_search. */
  YOU_API_KEY?: string;
  WORLD?: KVNamespace;
}

const LIVE_KEY = "live";

export class KvRunStore implements RunStorePort {
  private readonly kv: KVNamespace;
  constructor(kv: KVNamespace) {
    this.kv = kv;
  }

  async save(r: SeasonResult): Promise<void> {
    if (!r.run) throw new Error("only live runs are stored");
    let meta: RunSummary = summarize(r);
    // KV metadata is capped at 1 KB.
    if (JSON.stringify(meta).length > 1000) meta = { ...meta, shocks: meta.shocks.slice(0, 2) };
    await this.kv.put(`run:${r.run.id}`, JSON.stringify(r), { metadata: meta });
  }
  async get(id: string): Promise<SeasonResult | null> {
    if (!RUN_ID.test(id)) return null;
    return this.kv.get<SeasonResult>(`run:${id}`, "json");
  }
  async list(): Promise<RunSummary[]> {
    const { keys } = await this.kv.list<RunSummary>({ prefix: "run:", limit: 100 });
    return keys
      .map((k) => k.metadata)
      .filter((m): m is RunSummary => !!m)
      .sort((a, b) => b.started_at.localeCompare(a.started_at));
  }
  async acquire(id: string): Promise<string | null> {
    const held = await this.kv.get(LIVE_KEY);
    if (held) return held;
    // A run that dies with its isolate releases the lock when the key expires.
    await this.kv.put(LIVE_KEY, id, { expirationTtl: 900 });
    return null;
  }
  async release(id: string): Promise<void> {
    if ((await this.kv.get(LIVE_KEY)) === id) await this.kv.delete(LIVE_KEY);
  }
  live(): Promise<string | null> {
    return this.kv.get(LIVE_KEY);
  }
}

function safeEqual(a: string | undefined, b: string) {
  if (!a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

interface Built {
  routes: Hono;
  model: GovernedModel;
  memory: ReturnType<typeof memoryConfig>["status"];
}
let built: Built | null = null;

/** Built once per isolate: the model governor and Cognee caches live as long as the isolate does. */
function build(env: WorldEnv): Built {
  if (built) return built;
  const model = new GovernedModel(env);
  const { config, status } = memoryConfig(env as Record<string, string | undefined>);
  const seasonMemory = config ? new SeasonMemory(new CogneeMemory(config)) : null;
  const runs = env.WORLD ? new KvRunStore(env.WORLD) : null;
  const routes = createWorldRoutes({ model, seasonMemory, runs, search: webSearchFrom(env), inlineSeed: true, memoryReason: status.enabled ? undefined : status.reason });
  built = { routes, model, memory: status };
  return built;
}

/** /api/vault/* : the simulation API behind the owner token. */
export function worldApp() {
  const app = new Hono<{ Bindings: WorldEnv }>();

  app.get("/info", (c) => {
    const b = build(c.env);
    const info: VaultInfo = {
      seller_id: "world",
      public_key: "",
      runtime: "cloudflare-workers",
      sandbox_id: null,
      model_route: b.model.route,
      model: b.model.model,
      mandate_version: 0,
      liquidity_mode: "CASH_RICH",
      memory: b.memory,
    };
    return c.json(info);
  });

  app.all("/owner/*", async (c) => {
    const token = c.env.VAULT_OWNER_TOKEN;
    if (!token) return c.json({ error: "VAULT_OWNER_TOKEN is not set on this Worker" }, 503);
    if (!safeEqual(c.req.header("x-vault-owner-token"), token)) return c.json({ error: "owner token required" }, 401);
    // The shared routes are written against the vault's paths (/owner/world/...): drop the mount prefix.
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(/^\/api\/vault/, "");
    return build(c.env).routes.fetch(new Request(url, c.req.raw), c.env, c.executionCtx);
  });

  return app;
}
