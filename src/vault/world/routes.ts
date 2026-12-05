/**
 * The supply-chain simulation API (`/owner/world/*`), shared by the Node vault and the Cloudflare Worker. Callers mount
 * it behind their own owner authentication.
 *
 *   GET  /owner/world                         preset world + default scenario
 *   POST /owner/world/season   { scenario }   deterministic replay (rules only)
 *   GET  /owner/world/runs                    stored live runs + the one in progress
 *   GET  /owner/world/runs/:id                one stored live run
 *   POST /owner/world/runs     { scenario }   live run: every party's agent plans and negotiates with the model and its
 *                                              own Cognee memory; NDJSON stream of LiveEvents
 *   GET  /owner/world/memory                  per-party Cognee datasets + seeding state
 *   GET  /owner/world/headlines               recent real-world news per input index (You.com)
 *   POST /owner/world/memory/seed             reset every party's memory and write two prior seasons
 *   GET  /owner/world/memory/graph/:party     a party's knowledge graph
 *   POST /owner/world/agent                   the operator's analyst agent, NDJSON stream
 */
import { Hono } from "hono";
import { stream } from "hono/streaming";
import type { LiveEvent, SeasonResult } from "../../shared/world-api.ts";
import type { GovernedModel } from "../governance.ts";
import { AgentRequest, runAgent } from "./agent.ts";
import { LiveBrain } from "./brains.ts";
import { DEFAULT_SCENARIO, IPAD_HOLIDAY } from "./presets.ts";
import type { RunSummary } from "./runs.ts";
import { datasetFor, seasonFacts, type SeasonMemory } from "./season-memory.ts";
import { runSeason, SeasonRequest } from "./season.ts";
import type { WebSearch } from "../web-search.ts";
import { marketHeadlines } from "./headlines.ts";

/** Where live runs are kept, and the single-run lock (one live run at a time per deployment). */
export interface RunStorePort {
  save(r: SeasonResult): Promise<void>;
  get(id: string): Promise<SeasonResult | null>;
  list(): Promise<RunSummary[]>;
  /** Take the live-run lock; returns the id already holding it, or null when acquired. */
  acquire(id: string): Promise<string | null>;
  release(id: string): Promise<void>;
  live(): Promise<string | null>;
}

export interface WorldDeps {
  model: GovernedModel;
  seasonMemory: SeasonMemory | null;
  /** Why memory is off, when it is. */
  memoryReason?: string;
  runs: RunStorePort | null;
  /** Workers cannot keep working after the response: seed inside the request and answer when it is done. */
  inlineSeed?: boolean;
  /** Real-world web search (You.com); null when YOU_API_KEY is not set. */
  search?: WebSearch | null;
}

const known = new Set(IPAD_HOLIDAY.indices.map((i) => i.id));

async function scenarioFrom(req: Request) {
  const raw = (await req.json().catch(() => null)) as { scenario?: unknown } | null;
  const body = SeasonRequest.safeParse(raw?.scenario ?? DEFAULT_SCENARIO);
  if (!body.success) return { error: { error: "invalid scenario", issues: body.error.issues.slice(0, 5) } } as const;
  if (body.data.shocks.some((s) => !known.has(s.index))) return { error: { error: "shock references an unknown index" } } as const;
  return { scenario: body.data } as const;
}

export function createWorldRoutes(deps: WorldDeps) {
  const { model, seasonMemory, runs } = deps;
  const search = deps.search ?? null;
  const app = new Hono();

  app.get("/owner/world", (c) => c.json({ world: IPAD_HOLIDAY, scenario: DEFAULT_SCENARIO }));

  app.post("/owner/world/season", async (c) => {
    const p = await scenarioFrom(c.req.raw);
    if ("error" in p) return c.json(p.error, 400);
    try {
      return c.json(await runSeason(IPAD_HOLIDAY, p.scenario));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "season failed" }, 500);
    }
  });

  app.get("/owner/world/memory", async (c) => {
    if (!seasonMemory) return c.json({ enabled: false, reason: deps.memoryReason ?? "Cognee not configured", parties: [], seed: null, log: [] });
    let existing: string[] = [];
    let error: string | null = null;
    try {
      existing = (await seasonMemory.datasets()).map((d) => d.name);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    return c.json({
      enabled: true,
      error,
      parties: IPAD_HOLIDAY.parties.map((p) => ({ party: p.id, dataset: datasetFor(p.id), exists: existing.includes(datasetFor(p.id)) })),
      seed: seasonMemory.seed,
      log: seasonMemory.log.slice(-20),
    });
  });

  app.post("/owner/world/memory/seed", async (c) => {
    if (!seasonMemory) return c.json({ error: "Cognee not configured" }, 400);
    const state = seasonMemory.startSeed(IPAD_HOLIDAY, (w, s) => runSeason(w, s));
    if (deps.inlineSeed && seasonMemory.seeding) await seasonMemory.seeding;
    return c.json(deps.inlineSeed ? seasonMemory.seed : state);
  });

  app.get("/owner/world/memory/graph/:party", async (c) => {
    if (!seasonMemory) return c.json({ error: "Cognee not configured" }, 400);
    const party = c.req.param("party");
    if (!IPAD_HOLIDAY.parties.some((p) => p.id === party)) return c.json({ error: "unknown party" }, 404);
    try {
      return c.json(await seasonMemory.graph(party));
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "graph failed" }, 502);
    }
  });

  app.get("/owner/world/headlines", async (c) => {
    if (!search) return c.json({ enabled: false, reason: "set YOU_API_KEY to read real-world headlines" });
    return c.json({ enabled: true, ...(await marketHeadlines(search, IPAD_HOLIDAY)) });
  });

  app.get("/owner/world/runs", async (c) => c.json({ runs: runs ? await runs.list() : [], live: runs ? await runs.live() : null }));

  app.get("/owner/world/runs/:id", async (c) => {
    const r = runs ? await runs.get(c.req.param("id")) : null;
    return r ? c.json(r) : c.json({ error: "no such run" }, 404);
  });

  app.post("/owner/world/runs", async (c) => {
    const p = await scenarioFrom(c.req.raw);
    if ("error" in p) return c.json(p.error, 400);
    if (!model.enabled) return c.json({ error: "live agents need a model route (set OPENROUTER_API_KEY or the Coder gateway)" }, 400);
    const id = `run-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "").toLowerCase()}-${Math.random().toString(36).slice(2, 6)}`;
    const holder = runs ? await runs.acquire(id) : null;
    if (holder) return c.json({ error: `a live run is already in progress (${holder})` }, 409);
    c.header("content-type", "application/x-ndjson; charset=utf-8");
    c.header("cache-control", "no-store");
    return stream(c, async (s) => {
      let open = true;
      s.onAbort(() => {
        open = false;
      });
      const send = (e: LiveEvent) => {
        if (open) void s.write(JSON.stringify(e) + "\n").catch(() => (open = false));
      };
      try {
        send({ t: "start", run_id: id, mode: "live", model: model.model, memory: seasonMemory ? "cognee" : "none" });
        const brain = new LiveBrain(model, seasonMemory);
        let headlines = null;
        if (search) {
          send({ t: "memory", detail: "reading real-world news on each input" });
          headlines = await marketHeadlines(search, IPAD_HOLIDAY).catch(() => null);
        }
        const result = await runSeason(IPAD_HOLIDAY, p.scenario, { brain, runId: id, onEvent: send, headlines });
        if (seasonMemory && result.run) {
          send({ t: "memory", detail: "writing this run to every party's memory" });
          const tagged = { ...result, world: { ...result.world, name: `${IPAD_HOLIDAY.name} (simulation ${id})` } };
          result.run.facts_written = await seasonMemory.write(new Map(IPAD_HOLIDAY.parties.map((x) => [x.id, seasonFacts(tagged, x.id)])));
        }
        if (runs) await runs.save(result);
        send({ t: "result", result });
      } catch (err) {
        send({ t: "error", message: err instanceof Error ? err.message : "run failed" });
      } finally {
        await runs?.release(id);
      }
    });
  });

  app.post("/owner/world/agent", async (c) => {
    const body = AgentRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid agent request", issues: body.error.issues.slice(0, 5) }, 400);
    if (body.data.scenario.shocks.some((s) => !known.has(s.index))) return c.json({ error: "shock references an unknown index" }, 400);
    if (model.route === "disabled") return c.json({ error: "no model route configured" }, 400);
    c.header("content-type", "application/x-ndjson; charset=utf-8");
    c.header("cache-control", "no-store");
    return stream(c, async (s) => {
      const ac = new AbortController();
      s.onAbort(() => ac.abort());
      try {
        for await (const ev of runAgent(model, IPAD_HOLIDAY, body.data, runs ? (id) => runs.get(id) : undefined, search)) {
          if (ac.signal.aborted) break;
          await s.write(JSON.stringify(ev) + "\n");
        }
      } catch (err) {
        await s.write(JSON.stringify({ t: "error", v: err instanceof Error ? err.message : "agent failed" }) + "\n");
      }
      await s.write(JSON.stringify({ t: "done" }) + "\n");
    });
  });

  return app;
}
