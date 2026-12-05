/**
 * MongoDB access for the desk Worker.
 *
 * Workers cannot share sockets between requests, so each request opens one
 * small client (pool size 1) and closes it when the response is done.
 */
import type { Collection, Db } from "mongodb";
import { MongoClient } from "mongodb";
import type { BuyerStats, Listing, Tier, UnderwritingResult } from "../shared/catalog.ts";
import type { AuditRow, DealStatus, EscrowView, RoundRow, ViolationRow } from "../shared/desk-api.ts";
import type { Terms } from "../shared/envelope.ts";
import type { SeedBuyer } from "../shared/seed-data.ts";
import type { ModelCall, SignedAgreement } from "../shared/vault-api.ts";

export interface DeskEnv {
  MONGODB_URI: string;
  MONGODB_DB?: string;
  SELLER_ID?: string;
  VAULT_URL: string;
  VAULT_DESK_TOKEN: string;
  OWNER_KEY: string;
  ENVIRONMENT?: string;
  /** Optional Archil port token when the vault port is private (sent as X-Archil-Token). */
  ARCHIL_PORT_TOKEN?: string;
}

export interface BuyerDoc extends Omit<SeedBuyer, "api_key"> {
  api_key_sha256: string;
}

export interface DealDoc {
  _id: string;
  listing_id: string;
  listing_title: string;
  buyer_id: string;
  buyer_name: string;
  seller_id: string;
  mode: "D2C" | "B2B";
  status: DealStatus;
  tier: Tier;
  underwriting: UnderwritingResult;
  round: number;
  opening: Terms | null;
  latest: Terms | null;
  gross: number | null;
  agreement: SignedAgreement | null;
  agreement_verified: boolean;
  escrow_state: EscrowView["state"] | null;
  /** Latest seller quote's validity (B2B), and when the cron flagged it expired. */
  quote_valid_until?: string | null;
  quote_expired_at?: string | null;
  violation: string | null;
  scenario: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface RoundDoc extends RoundRow {
  deal_id: string;
}

export interface AuditDoc extends AuditRow {
  deal_id: string;
  payload: unknown;
}

export interface ViolationDoc extends ViolationRow {}

export interface EscrowDoc extends EscrowView {
  _id: string;
  net_days: number;
  version: number;
}

export interface SettingDoc {
  _id: string;
  value: string;
}

export interface Collections {
  db: Db;
  listings: Collection<Listing>;
  buyers: Collection<BuyerDoc>;
  deals: Collection<DealDoc>;
  rounds: Collection<RoundDoc>;
  audit: Collection<AuditDoc>;
  violations: Collection<ViolationDoc>;
  modelCalls: Collection<ModelCall>;
  escrows: Collection<EscrowDoc>;
  settings: Collection<SettingDoc>;
}

export function collections(db: Db): Collections {
  return {
    db,
    listings: db.collection<Listing>("listings"),
    buyers: db.collection<BuyerDoc>("buyers"),
    deals: db.collection<DealDoc>("deals"),
    rounds: db.collection<RoundDoc>("rounds"),
    audit: db.collection<AuditDoc>("audit_log"),
    violations: db.collection<ViolationDoc>("violations"),
    modelCalls: db.collection<ModelCall>("model_calls"),
    escrows: db.collection<EscrowDoc>("escrows"),
    settings: db.collection<SettingDoc>("settings"),
  };
}

export async function ensureIndexes(c: Collections) {
  await Promise.all([
    c.audit.createIndex({ deal_id: 1, seq: 1 }, { unique: true }),
    c.audit.createIndex({ at: -1, seq: -1 }),
    c.escrows.createIndex({ state: 1 }),
    c.rounds.createIndex({ deal_id: 1, round_number: 1 }),
    c.deals.createIndex({ updated_at: -1 }),
    c.deals.createIndex({ buyer_id: 1, status: 1 }),
    c.deals.createIndex({ status: 1, quote_valid_until: 1 }),
    c.deals.createIndex({ listing_id: 1, "agreement.agreement.decided_at": 1 }),
    c.buyers.createIndex({ group_id: 1 }),
    c.violations.createIndex({ at: -1 }),
    c.modelCalls.createIndex({ deal_id: 1, at: 1 }),
    c.buyers.createIndex({ api_key_sha256: 1 }, { unique: true }),
  ]);
}

export async function withDb<T>(env: DeskEnv, fn: (c: Collections) => Promise<T>, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<T> {
  const client = new MongoClient(env.MONGODB_URI, {
    maxPoolSize: 1,
    minPoolSize: 0,
    serverSelectionTimeoutMS: 6_000,
    connectTimeoutMS: 6_000,
  });
  await client.connect();
  try {
    return await fn(collections(client.db(env.MONGODB_DB ?? "nudge")));
  } finally {
    const closing = client.close().catch(() => undefined);
    if (ctx) ctx.waitUntil(closing);
    else await closing;
  }
}

export type { BuyerStats };
