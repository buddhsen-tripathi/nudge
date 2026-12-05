/** Live season runs, kept on the vault's disk so the console can replay them after a reload. */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SeasonResult } from "../../shared/world-api.ts";
import type { RunStorePort } from "./routes.ts";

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

export function summarize(r: SeasonResult): RunSummary {
  return {
    id: r.run!.id,
    started_at: r.run!.started_at,
    model: r.run!.model,
    memory: r.run!.memory,
    shocks: r.scenario.shocks.map((s) => s.label),
    approvals: r.scenario.approvals,
    awarded: r.tenders.filter((t) => t.award).length,
    escalated: r.decisions.length,
    model_calls: r.run!.model_calls,
  };
}

export const RUN_ID = /^run-[a-z0-9-]{4,40}$/;

/** Runs on the vault's disk; the live-run lock lives in the process. */
export class RunStore implements RunStorePort {
  private readonly dir: string;
  private cache = new Map<string, SeasonResult>();
  private holder: string | null = null;

  async acquire(id: string): Promise<string | null> {
    if (this.holder) return this.holder;
    this.holder = id;
    return null;
  }
  async release(id: string): Promise<void> {
    if (this.holder === id) this.holder = null;
  }
  async live(): Promise<string | null> {
    return this.holder;
  }

  constructor(dataDir: string) {
    this.dir = join(dataDir, "season-runs");
  }

  async save(r: SeasonResult): Promise<void> {
    if (!r.run) throw new Error("only live runs are stored");
    this.cache.set(r.run.id, r);
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, `${r.run.id}.json`), JSON.stringify(r));
  }

  async get(id: string): Promise<SeasonResult | null> {
    if (!RUN_ID.test(id)) return null;
    const hit = this.cache.get(id);
    if (hit) return hit;
    try {
      const r = JSON.parse(await readFile(join(this.dir, `${id}.json`), "utf8")) as SeasonResult;
      this.cache.set(id, r);
      return r;
    } catch {
      return null;
    }
  }

  async list(): Promise<RunSummary[]> {
    let files: string[] = [];
    try {
      files = (await readdir(this.dir)).filter((f) => f.endsWith(".json"));
    } catch {
      return [];
    }
    const out: RunSummary[] = [];
    for (const f of files) {
      const r = await this.get(f.replace(/\.json$/, ""));
      if (!r?.run) continue;
      out.push(summarize(r));
    }
    return out.sort((a, b) => b.started_at.localeCompare(a.started_at));
  }
}
