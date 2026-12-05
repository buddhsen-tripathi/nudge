/**
 * Versioned desk schema migrations. Each runs once per database and is recorded in `schema_migrations`.
 *
 *   pnpm db:migrate                          # against MONGODB_URI / MONGODB_DB (.dev.vars)
 *
 * MongoDB has no fixed schema, so "schema" here means: the collections exist with $jsonSchema validators
 * on the integrity-critical ones (deals, rounds, audit_log, violations, escrows), the indexes the desk
 * relies on (including the unique (deal_id, seq) that serializes audit-chain appends), and the seeded catalog.
 * Validators run with validationLevel "strict" / validationAction "error", so a buggy or hostile write
 * of a malformed audit record or escrow is refused by the database, not just by the Worker.
 */
import type { Db, Document } from "mongodb";
import { MongoClient } from "mongodb";
import { ESCROW_STATES } from "../src/shared/desk-api.ts";
import { collections, ensureIndexes } from "../src/worker/db.ts";
import type { VaultPort } from "../src/worker/desk.ts";
import { Desk } from "../src/worker/desk.ts";

const num = { bsonType: ["int", "long", "double", "decimal"] };
const nonNeg = { ...num, minimum: 0 };
const str = { bsonType: "string" };
const isoDate = { bsonType: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T" };
const sha256 = { bsonType: "string", pattern: "^[0-9a-f]{64}$" };

const VALIDATORS: Record<string, Document> = {
  deals: {
    bsonType: "object",
    required: ["_id", "listing_id", "buyer_id", "seller_id", "mode", "status", "tier", "round", "version", "created_at", "updated_at"],
    properties: {
      _id: { bsonType: "string", pattern: "^deal_[a-z0-9]{8,40}$" },
      listing_id: str,
      buyer_id: str,
      seller_id: str,
      mode: { enum: ["D2C", "B2B"] },
      status: { enum: ["NEGOTIATING", "AGREED", "CLOSED", "TERMINATED"] },
      tier: { enum: ["A", "B", "C"] },
      round: nonNeg,
      version: nonNeg,
      gross: { bsonType: ["int", "long", "double", "null"] },
      escrow_state: { enum: [...ESCROW_STATES, "CANCELLED", null] },
      created_at: isoDate,
      updated_at: isoDate,
    },
  },
  rounds: {
    bsonType: "object",
    required: ["deal_id", "round_number", "latency_ms", "at"],
    properties: {
      deal_id: str,
      round_number: { ...num, minimum: 1, maximum: 50 },
      latency_ms: nonNeg,
      rejected_payload_sha256: { bsonType: ["string", "null"], pattern: "^[0-9a-f]{64}$" },
      at: isoDate,
    },
  },
  audit_log: {
    bsonType: "object",
    required: ["deal_id", "seq", "type", "summary", "hash", "prev_hash", "at"],
    properties: {
      deal_id: str,
      seq: { ...num, minimum: 1 },
      type: str,
      summary: str,
      hash: sha256,
      prev_hash: sha256,
      at: isoDate,
    },
  },
  violations: {
    bsonType: "object",
    required: ["buyer_id", "code", "stage", "detail", "at"],
    properties: {
      deal_id: { bsonType: ["string", "null"] },
      buyer_id: str,
      code: str,
      stage: { enum: ["ENVELOPE_FIREWALL", "POLICY_GATE"] },
      detail: str,
      at: isoDate,
    },
  },
  escrows: {
    bsonType: "object",
    required: ["_id", "state", "requirement", "mode", "gross", "required_lock", "locked", "balance_due", "released", "version"],
    properties: {
      _id: str,
      state: { enum: [...ESCROW_STATES, "CANCELLED"] },
      requirement: { enum: ["STANDARD", "SPLIT_MILESTONE", "PREFUNDED_100"] },
      mode: { enum: ["D2C", "B2B"] },
      gross: nonNeg,
      required_lock: nonNeg,
      locked: nonNeg,
      balance_due: nonNeg,
      released: nonNeg,
      version: nonNeg,
    },
  },
};

const ALL_COLLECTIONS = ["listings", "buyers", "deals", "rounds", "audit_log", "violations", "model_calls", "escrows", "settings"];

interface Migration {
  id: string;
  run(db: Db): Promise<string>;
}

const MIGRATIONS: Migration[] = [
  {
    id: "001_collections",
    async run(db) {
      const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
      const created = [];
      for (const name of ALL_COLLECTIONS) {
        if (existing.has(name)) continue;
        await db.createCollection(name);
        created.push(name);
      }
      return created.length ? `created ${created.join(", ")}` : "collections already exist";
    },
  },
  {
    id: "002_validators",
    async run(db) {
      for (const [name, schema] of Object.entries(VALIDATORS)) {
        await db.command({ collMod: name, validator: { $jsonSchema: schema }, validationLevel: "strict", validationAction: "error" });
      }
      return `$jsonSchema validators on ${Object.keys(VALIDATORS).join(", ")}`;
    },
  },
  {
    id: "003_indexes",
    async run(db) {
      await ensureIndexes(collections(db));
      return "indexes (unique audit_log deal_id+seq, unique buyers api_key_sha256, deal/round/violation lookups)";
    },
  },
  {
    id: "004_seed_catalog",
    async run(db) {
      // Seeding needs no vault; the port is never called.
      const noVault = { url: "", info: () => Promise.reject(new Error("unused")), round: () => Promise.reject(new Error("unused")) } as VaultPort;
      await new Desk(collections(db), noVault).seed();
      return `seeded ${await db.collection("listings").countDocuments()} listings, ${await db.collection("buyers").countDocuments()} buyers`;
    },
  },
  {
    id: "005_activity_indexes",
    async run(db) {
      await db.collection("audit_log").createIndex({ at: -1, seq: -1 });
      await db.collection("escrows").createIndex({ state: 1 });
      return "indexes for the cross-deal activity feed and open escrows";
    },
  },
  {
    id: "006_b2b_network",
    async run(db) {
      // Refresh the registry (upserts only, no deals touched): corporate groups, relationship history
      // with units, the Acme Automation subsidiary, and the gateway's published contract price indices.
      const noVault = { url: "", info: () => Promise.reject(new Error("unused")), round: () => Promise.reject(new Error("unused")) } as VaultPort;
      await new Desk(collections(db), noVault).seed();
      const groups = await db.collection("buyers").distinct("group_id");
      return `registry refreshed (${await db.collection("buyers").countDocuments()} buyers, groups: ${groups.filter(Boolean).join(", ")}); indexes for quote expiry, quarterly capacity and groups`;
    },
  },
];

/** Applies pending migrations in order; returns one line per migration. */
export async function migrate(db: Db): Promise<string[]> {
  const log = db.collection<{ _id: string; applied_at: string }>("schema_migrations");
  const applied = new Set((await log.find({}).toArray()).map((m) => m._id));
  const out: string[] = [];
  for (const m of MIGRATIONS) {
    if (applied.has(m.id)) {
      out.push(`${m.id}: already applied`);
      continue;
    }
    const detail = await m.run(db);
    await log.insertOne({ _id: m.id, applied_at: new Date().toISOString() });
    out.push(`${m.id}: ${detail}`);
  }
  return out;
}

if (import.meta.main) {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is not set");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  try {
    for (const line of await migrate(client.db(process.env.MONGODB_DB ?? "nudge"))) console.log(`✓ ${line}`);
  } finally {
    await client.close();
  }
}
