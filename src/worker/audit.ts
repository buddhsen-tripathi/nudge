/**
 * Hash-chained audit log, one chain per deal. Each record commits to the
 * previous record's hash, so editing or deleting any past entry breaks every
 * hash after it. A unique (deal_id, seq) index makes concurrent appends fail
 * loudly instead of forking the chain.
 */
import { canonicalJson, sha256Hex } from "../shared/signing.ts";
import type { AuditDoc, Collections } from "./db.ts";

export const GENESIS = "0".repeat(64);

export async function hashRecord(prevHash: string, r: { deal_id: string; seq: number; type: string; summary: string; payload: unknown; at: string }) {
  return sha256Hex(prevHash + canonicalJson({ deal_id: r.deal_id, seq: r.seq, type: r.type, summary: r.summary, payload: r.payload, at: r.at }));
}

export async function appendAudit(c: Collections, dealId: string, type: string, summary: string, payload: unknown): Promise<AuditDoc> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await c.audit.find({ deal_id: dealId }).sort({ seq: -1 }).limit(1).next();
    const seq = (last?.seq ?? 0) + 1;
    const prev_hash = last?.hash ?? GENESIS;
    const at = new Date().toISOString();
    // Round-trip through JSON so the stored payload hashes the same way when read back.
    const clean = JSON.parse(JSON.stringify(payload ?? null)) as unknown;
    const hash = await hashRecord(prev_hash, { deal_id: dealId, seq, type, summary, payload: clean, at });
    const doc: AuditDoc = { deal_id: dealId, seq, type, summary, payload: clean, prev_hash, hash, at };
    try {
      await c.audit.insertOne({ ...doc });
      return doc;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) continue; // someone appended first: retry on the new head
      throw error;
    }
  }
  throw new Error(`audit chain contention on ${dealId}`);
}

export async function verifyChain(records: AuditDoc[]): Promise<boolean> {
  let prev = GENESIS;
  for (const [i, r] of records.entries()) {
    if (r.seq !== i + 1 || r.prev_hash !== prev) return false;
    if ((await hashRecord(prev, r)) !== r.hash) return false;
    prev = r.hash;
  }
  return true;
}
