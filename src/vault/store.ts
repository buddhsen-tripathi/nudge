/**
 * Mandate storage on the vault's private disk. In production this directory
 * is the Archil sandbox's persistent root filesystem, which only this
 * sandbox mounts; nothing on the desk side can read it.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MandatePatch, SellerMandate } from "./mandate.ts";
import { applyPatch, defaultMandate, SellerMandate as MandateSchema } from "./mandate.ts";
import type { MarketBook as MarketBookType, Observation } from "./market.ts";
import { addObservation, defaultMarket, MarketBook } from "./market.ts";

export class MandateStore {
  private current: SellerMandate | null = null;
  private readonly path: string;
  private readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.path = join(dataDir, "mandate.json");
  }

  async load(): Promise<SellerMandate> {
    if (this.current) return this.current;
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as Partial<SellerMandate> & { b2b?: object };
      const fresh = defaultMandate(raw.seller_id);
      // Legacy (pre-flattening) mandates restart from defaults; otherwise new knobs get their default.
      this.current = MandateSchema.parse(raw.b2b ? fresh : { ...fresh, ...raw, items: { ...fresh.items, ...raw.items } });
    } catch {
      this.current = defaultMandate();
      await this.persist(this.current);
    }
    return this.current;
  }

  async update(patch: MandatePatch): Promise<SellerMandate> {
    const next = applyPatch(await this.load(), patch);
    await this.persist(next);
    this.current = next;
    return next;
  }

  async reset(): Promise<SellerMandate> {
    const fresh = defaultMandate((await this.load()).seller_id);
    await this.persist(fresh);
    this.current = fresh;
    return fresh;
  }

  private async persist(m: SellerMandate) {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, JSON.stringify(m, null, 2), { mode: 0o600 });
    await rename(tmp, this.path);
  }
}

/** Partner and market price feeds, on the same private disk as the mandate. */
export class MarketStore {
  private current: MarketBookType | null = null;
  private readonly path: string;
  private readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.path = join(dataDir, "market.json");
  }

  async load(): Promise<MarketBookType> {
    if (this.current) return this.current;
    try {
      this.current = MarketBook.parse(JSON.parse(await readFile(this.path, "utf8")));
    } catch {
      this.current = defaultMarket();
      await this.persist(this.current);
    }
    return this.current;
  }

  async observe(feedId: string, obs: Observation): Promise<MarketBookType> {
    const next = addObservation(await this.load(), feedId, obs);
    await this.persist(next);
    this.current = next;
    return next;
  }

  async reset(): Promise<MarketBookType> {
    const fresh = defaultMarket();
    await this.persist(fresh);
    this.current = fresh;
    return fresh;
  }

  private async persist(b: MarketBookType) {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, JSON.stringify(b), { mode: 0o600 });
    await rename(tmp, this.path);
  }
}
