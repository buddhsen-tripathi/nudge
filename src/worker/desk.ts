/**
 * The deal desk: the public side of Nudge.
 *
 * Holds only public and transactional data: catalog, buyer personas and the reputation graph,
 * negotiation transcripts, signed agreements, the audit chain. It never sees a mandate: every decision
 * comes back from the seller's vault as an envelope plus an owner-audit summary.
 */
import type { Listing } from "../shared/catalog.ts";
import { TIER_REQUIREMENTS } from "../shared/catalog.ts";
import type {
  AuditRow,
  AuditView,
  BuyerDealView,
  BuyerPersona,
  DealDetail,
  DealOpened,
  DealSummary,
  DeskStatus,
  EnvelopeReply,
  NetworkView,
  PersonaCreated,
  PersonaInput,
  PersonaPatch,
  RoundRow,
  ViolationRow,
} from "../shared/desk-api.ts";
import type { Envelope } from "../shared/envelope.ts";
import { Envelope as EnvelopeSchema, grossCents, makeEnvelope } from "../shared/envelope.ts";
import { buildRelationship, ordersFromHistory, quarterOf, quarterStart } from "../shared/relationship.ts";
import { seedListings, SEED_BUYERS, statsFromHistory } from "../shared/seed-data.ts";
import { sha256Hex, toHex, verifyEd25519 } from "../shared/signing.ts";
import { underwrite } from "../shared/underwriting.ts";
import type { Exposure, Relationship, RoundRequest, RoundResponse, SignedAgreement, VaultInfo } from "../shared/vault-api.ts";
import { appendAudit, verifyChain } from "./audit.ts";
import type { BuyerDoc, Collections, DealDoc } from "./db.ts";
import { ensureIndexes } from "./db.ts";

export interface VaultPort {
  url: string;
  info(): Promise<VaultInfo>;
  round(req: RoundRequest): Promise<RoundResponse>;
}

export class DeskError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Upper bound on an inbound envelope. Real envelopes are well under 2 KB. */
export const MAX_ENVELOPE_BYTES = 8_192;

const DAY = 86_400_000;
const fmt = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function describeTerms(e: Envelope | null): string {
  if (!e) return "—";
  const t = e.terms;
  if (!t) return `${e.action}${e.rationale_code ? ` (${e.rationale_code})` : ""}`;
  return `${e.action} ${fmt(t.unit_price)}×${t.quantity}, Net-${t.net_days}, ${Math.round(t.upfront_pct * 100)}% upfront${t.commitment_months ? `, ${t.commitment_months}mo` : ""}${e.rationale_code ? ` [${e.rationale_code}]` : ""}`;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "x";

/** Invoiced balance still inside its payment terms: what the buyer owes and hasn't paid yet. */
function openCredit(a: SignedAgreement["agreement"], now: Date): number {
  const due = new Date(a.decided_at).getTime() + a.terms.net_days * DAY;
  return due > now.getTime() ? Math.round(a.gross * (1 - a.terms.upfront_pct)) : 0;
}

export class Desk {
  readonly c: Collections;
  readonly vault: VaultPort;
  readonly sellerId: string;

  constructor(c: Collections, vault: VaultPort, sellerId = "seller_northwind") {
    this.c = c;
    this.vault = vault;
    this.sellerId = sellerId;
  }

  // -------------------------------------------------------------------------
  // Seed
  // -------------------------------------------------------------------------

  async ensureSeeded(): Promise<void> {
    if (await this.c.settings.findOne({ _id: "seeded" })) return;
    await this.seed();
  }

  /** First run only: the starting catalog and personas. Never overwrites edits. */
  async seed(): Promise<void> {
    await ensureIndexes(this.c);
    const now = new Date().toISOString();
    for (const listing of seedListings()) await this.c.listings.updateOne({ _id: listing._id }, { $setOnInsert: listing }, { upsert: true });
    for (const b of SEED_BUYERS) {
      const { api_key, ...rest } = b;
      const doc: BuyerDoc = { ...rest, api_key_sha256: await sha256Hex(api_key), created_at: now, updated_at: now };
      await this.c.buyers.updateOne({ _id: b._id }, { $setOnInsert: doc }, { upsert: true });
    }
    await this.c.settings.updateOne({ _id: "seeded" }, { $set: { value: now } }, { upsert: true });
  }

  // -------------------------------------------------------------------------
  // Buyer protocol
  // -------------------------------------------------------------------------

  async authenticateBuyer(apiKey: string | undefined | null): Promise<BuyerDoc> {
    if (!apiKey) throw new DeskError(401, "UNAUTHENTICATED", "missing buyer API key");
    const buyer = await this.c.buyers.findOne({ api_key_sha256: await sha256Hex(apiKey) });
    if (!buyer) throw new DeskError(401, "UNAUTHENTICATED", "unknown buyer API key");
    return buyer;
  }

  async openDeal(buyer: BuyerDoc, listingId: unknown): Promise<DealOpened> {
    if (typeof listingId !== "string") throw new DeskError(400, "BAD_REQUEST", "listing_id is required");
    const listing = await this.c.listings.findOne({ _id: listingId });
    if (!listing) throw new DeskError(404, "NOT_FOUND", "listing not found");
    if (listing.inventory <= 0) throw new DeskError(409, "SOLD_OUT", "listing has no inventory");

    // Counterparty Underwriting Gate, before round 1.
    const uw = underwrite(statsFromHistory(buyer.history));
    const now = new Date().toISOString();
    const id = `deal_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const deal: DealDoc = {
      _id: id,
      listing_id: listing._id,
      listing_title: listing.title,
      buyer_id: buyer._id,
      buyer_name: buyer.name,
      group_id: buyer.group_id,
      seller_id: listing.seller_id,
      status: "NEGOTIATING",
      tier: uw.tier,
      underwriting: uw,
      round: 0,
      opening: null,
      latest: null,
      gross: null,
      agreement: null,
      agreement_verified: false,
      quote_valid_until: null,
      quote_expired_at: null,
      violation: null,
      version: 0,
      created_at: now,
      updated_at: now,
    };
    await this.c.deals.insertOne(deal);
    await appendAudit(this.c, id, "DEAL_OPENED", `${buyer.name} opened a deal on ${listing.title}`, { listing_id: listing._id, buyer_id: buyer._id });
    await appendAudit(this.c, id, "UNDERWRITING", `Tier ${uw.tier}: ${uw.reasons.join("; ")}`, { tier: uw.tier, stats: uw.stats, requirement: TIER_REQUIREMENTS[uw.tier] });
    return { deal_id: id, listing, enforcement_tier: uw.tier, tier_requirements: TIER_REQUIREMENTS[uw.tier] };
  }

  private async loadDealFor(buyer: BuyerDoc, dealId: string): Promise<DealDoc> {
    const deal = await this.c.deals.findOne({ _id: dealId });
    if (!deal || deal.buyer_id !== buyer._id) throw new DeskError(404, "NOT_FOUND", "deal not found");
    return deal;
  }

  private async history(dealId: string): Promise<Envelope[]> {
    const rounds = await this.c.rounds.find({ deal_id: dealId }).sort({ round_number: 1, at: 1 }).toArray();
    return rounds.flatMap((r) => [r.inbound, r.outbound].filter((e): e is Envelope => e !== null));
  }

  private async groupOf(buyer: Pick<BuyerDoc, "_id" | "group_id">): Promise<BuyerDoc[]> {
    if (!buyer.group_id) return (await this.c.buyers.find({ _id: buyer._id }).toArray()) as BuyerDoc[];
    return this.c.buyers.find({ group_id: buyer.group_id }).toArray();
  }

  private async signedFor(buyerIds: string[]): Promise<SignedAgreement["agreement"][]> {
    const deals = await this.c.deals
      .find({ buyer_id: { $in: buyerIds }, seller_id: this.sellerId, agreement: { $ne: null } })
      .project<Pick<DealDoc, "agreement">>({ agreement: 1 })
      .toArray();
    return deals.map((d) => d.agreement!.agreement);
  }

  /**
   * Relationship tenure for a buyer's whole corporate group with this seller: seeded history plus
   * agreements signed on this desk. Verified outcomes only; nothing a buyer agent says counts.
   */
  async relationshipFor(buyer: BuyerDoc, now = new Date()): Promise<Relationship> {
    const members = await this.groupOf(buyer);
    const signed = await this.signedFor(members.map((b) => b._id));
    const orders = [
      ...members.flatMap((b) => ordersFromHistory(b.history, this.sellerId, now)),
      ...signed.map((a) => ({ at: new Date(a.decided_at), units: a.terms.quantity, gross: a.gross, late: false, disputed: false })),
    ];
    return buildRelationship(orders, now, { group_id: buyer.group_id ?? null, group_name: buyer.group_name ?? null });
  }

  /**
   * Dependent network: credit the buyer's group already owes this seller (agreed, inside payment
   * terms) and units of this listing already promised this quarter to anyone.
   */
  async exposureFor(buyer: BuyerDoc, listingId: string, excludeDealId: string | null, now = new Date()): Promise<Exposure> {
    const ids = (await this.groupOf(buyer)).map((b) => b._id);
    const signed = await this.c.deals
      .find({ buyer_id: { $in: ids }, agreement: { $ne: null }, ...(excludeDealId ? { _id: { $ne: excludeDealId } } : {}) })
      .project<Pick<DealDoc, "agreement">>({ agreement: 1 })
      .toArray();
    return {
      quarter: quarterOf(now),
      group_open_credit: signed.reduce((s, d) => s + openCredit(d.agreement!.agreement, now), 0),
      group_members: ids,
      listing_committed_units: await this.committedUnits(listingId, excludeDealId, now),
    };
  }

  private async committedUnits(listingId: string, excludeDealId: string | null, now: Date): Promise<number> {
    const rows = await this.c.deals
      .aggregate<{ units: number }>([
        {
          $match: {
            listing_id: listingId,
            agreement: { $ne: null },
            "agreement.agreement.decided_at": { $gte: quarterStart(now).toISOString() },
            ...(excludeDealId ? { _id: { $ne: excludeDealId } } : {}),
          },
        },
        { $group: { _id: null, units: { $sum: "$agreement.agreement.terms.quantity" } } },
      ])
      .toArray();
    return rows[0]?.units ?? 0;
  }

  private async recordViolation(deal: DealDoc, v: Omit<ViolationRow, "at" | "deal_id" | "buyer_id">) {
    await this.c.violations.insertOne({ ...v, deal_id: deal._id, buyer_id: deal.buyer_id, at: new Date().toISOString() });
  }

  /**
   * Accept one envelope from a buyer agent. `raw` is the request body exactly as received, so the
   * firewall can hash and size-check it before any parsing.
   */
  async submitEnvelope(buyer: BuyerDoc, dealId: string, raw: string): Promise<EnvelopeReply> {
    const deal = await this.loadDealFor(buyer, dealId);
    if (deal.status !== "NEGOTIATING") throw new DeskError(409, "DEAL_CLOSED", `deal is ${deal.status}`);
    const started = Date.now();

    // ---- Envelope firewall: size, JSON, strict schema. Nothing unparsed ever reaches the vault. ----
    const payloadHash = await sha256Hex(raw);
    let candidate: unknown = null;
    let firewallIssue: string | null = null;
    if (new TextEncoder().encode(raw).length > MAX_ENVELOPE_BYTES) firewallIssue = "payload too large";
    else {
      try {
        candidate = JSON.parse(raw);
      } catch {
        firewallIssue = "not JSON";
      }
    }
    const parsed = firewallIssue ? null : EnvelopeSchema.safeParse(candidate);
    if (!firewallIssue && parsed && !parsed.success) {
      const issue = parsed.error.issues[0]!;
      // Report the field path and issue kind only. Never echo attacker-controlled values.
      firewallIssue = `${issue.path.join(".") || "(root)"}: ${issue.code}${issue.code === "unrecognized_keys" ? ` [${(issue as { keys?: string[] }).keys?.length ?? 0} unknown key(s)]` : ""}`;
    }
    if (!firewallIssue && parsed?.success && parsed.data.deal_id !== deal._id) firewallIssue = "deal_id mismatch";
    if (!firewallIssue && parsed?.success && parsed.data.sender !== "BUYER") firewallIssue = "sender must be BUYER";
    if (firewallIssue || !parsed?.success) {
      return this.terminate(deal, { detail: firewallIssue ?? "invalid envelope", payloadHash, started });
    }
    const inbound = parsed.data;

    // ---- Seller vault: protocol checks, policy gate, utility, nudge, signature. ----
    const listing = (await this.c.listings.findOne({ _id: deal.listing_id }))!;
    const res = await this.vault.round({
      deal_id: deal._id,
      buyer_id: deal.buyer_id,
      listing,
      underwriting: { tier: deal.underwriting.tier, stats: deal.underwriting.stats },
      inbound,
      history: await this.history(deal._id),
      relationship: await this.relationshipFor(buyer),
      exposure: await this.exposureFor(buyer, listing._id, deal._id),
    });
    const latency = Date.now() - started;

    await this.c.rounds.insertOne({
      deal_id: deal._id,
      round_number: inbound.round_number,
      inbound,
      rejected_payload_sha256: null,
      outbound: res.outbound,
      decision: res.decision,
      latency_ms: latency,
      at: new Date().toISOString(),
    });
    if (res.model_calls.length) await this.c.modelCalls.insertMany(res.model_calls.map((m) => ({ ...m })));

    const d = res.decision;
    await appendAudit(
      this.c,
      deal._id,
      "ROUND",
      `R${inbound.round_number} buyer ${describeTerms(inbound)} → seller ${describeTerms(res.outbound)}${d.outbound_utility ? ` (U=${d.outbound_utility.total.toFixed(3)})` : ""}`,
      {
        inbound_envelope_id: inbound.envelope_id,
        outbound_envelope_id: res.outbound?.envelope_id ?? null,
        inbound_utility: d.inbound_utility,
        breaches: d.inbound_breaches,
        round_target: d.round_target,
        outbound_utility: d.outbound_utility?.total ?? null,
        candidates: d.candidates.length,
        chosen: d.candidates.find((c) => c.chosen)?.id ?? null,
        strategist: d.strategist?.source ?? null,
        gate_latency_ms: d.gate_latency_ms,
        mandate_version: d.mandate_version,
        market: d.market ?? null,
        network: d.network ?? null,
        relationship: d.relationship ?? null,
        memory: d.memory ?? null,
      },
    );
    for (const call of res.model_calls) {
      await appendAudit(this.c, deal._id, "MODEL_CALL", `${call.route} ${call.model}: ${call.outcome} (${call.input_tokens}+${call.output_tokens} tokens, ${call.latency_ms}ms)`, call);
    }

    const opening = deal.opening ?? (inbound.terms && inbound.action !== "ACCEPT" ? inbound.terms : null);
    const latest = res.outbound?.terms ?? inbound.terms ?? deal.latest;
    const update: Partial<DealDoc> = {
      round: inbound.round_number,
      opening,
      latest,
      gross: latest ? grossCents(latest) : deal.gross,
      status: res.status,
      // The seller's quote is firm until then; the desk's cron flags expiry.
      quote_valid_until: res.outbound?.valid_until ?? null,
      quote_expired_at: null,
      updated_at: new Date().toISOString(),
    };

    if (res.violation) {
      update.violation = res.violation.code;
      await this.recordViolation(deal, { code: res.violation.code, stage: "POLICY_GATE", detail: `round ${inbound.round_number} ${inbound.action} rejected` });
      await appendAudit(this.c, deal._id, "VIOLATION", `Policy Gate blocked ${inbound.action}: ${res.violation.code}. Deal terminated.`, { code: res.violation.code, stage: "POLICY_GATE" });
    }

    if (res.status === "AGREED" && res.agreement) {
      const verified = await this.verifyAgreement(res.agreement);
      update.agreement = res.agreement;
      update.agreement_verified = verified;
      const a = res.agreement.agreement;
      await appendAudit(
        this.c,
        deal._id,
        "AGREEMENT_SIGNED",
        `Vault signed ${fmt(a.gross)}: ${Math.round(a.terms.upfront_pct * 100)}% upfront, balance Net-${a.terms.net_days}; signature ${verified ? "verified" : "INVALID"}`,
        { signature: res.agreement.signature, public_key: res.agreement.public_key, gross: a.gross, verified },
      );
    }

    const cas = await this.c.deals.updateOne({ _id: deal._id, version: deal.version }, { $set: update, $inc: { version: 1 } });
    if (cas.modifiedCount !== 1) throw new DeskError(409, "CONCURRENT_UPDATE", "deal changed while this round was processed; resend");
    return { status: res.status, envelope: res.outbound };
  }

  private async terminate(deal: DealDoc, v: { detail: string; payloadHash: string; started: number }): Promise<EnvelopeReply> {
    const round = Math.min(50, deal.round + 1);
    const reply = makeEnvelope({ deal_id: deal._id, round_number: round, sender: "SELLER", action: "REJECT", terms: null, rationale_code: "MANDATE_VIOLATION" });
    await this.c.rounds.insertOne({
      deal_id: deal._id,
      round_number: round,
      inbound: null,
      rejected_payload_sha256: v.payloadHash,
      outbound: reply,
      decision: null,
      latency_ms: Date.now() - v.started,
      at: new Date().toISOString(),
    });
    await this.recordViolation(deal, { code: "MALFORMED_ENVELOPE", stage: "ENVELOPE_FIREWALL", detail: v.detail });
    await appendAudit(this.c, deal._id, "VIOLATION", `Envelope firewall rejected payload ${v.payloadHash.slice(0, 12)}…: ${v.detail}. Deal terminated.`, {
      code: "MALFORMED_ENVELOPE",
      stage: "ENVELOPE_FIREWALL",
      payload_sha256: v.payloadHash,
    });
    await this.c.deals.updateOne(
      { _id: deal._id },
      { $set: { status: "TERMINATED", violation: "MALFORMED_ENVELOPE", round, updated_at: new Date().toISOString() }, $inc: { version: 1 } },
    );
    return { status: "TERMINATED", envelope: reply };
  }

  /**
   * Scheduled (cron): flag negotiations whose firm quote has lapsed. Nothing is re-priced here (the
   * desk can't see costs); the vault re-prices at today's market when the buyer next responds.
   */
  async expireQuotes(now = new Date()): Promise<{ expired: string[] }> {
    const due = await this.c.deals
      .find({ status: "NEGOTIATING", quote_valid_until: { $ne: null, $lt: now.toISOString() }, quote_expired_at: null })
      .project<Pick<DealDoc, "_id" | "quote_valid_until">>({ _id: 1, quote_valid_until: 1 })
      .limit(200)
      .toArray();
    const expired: string[] = [];
    for (const d of due) {
      const res = await this.c.deals.updateOne({ _id: d._id, quote_expired_at: null }, { $set: { quote_expired_at: now.toISOString() }, $inc: { version: 1 } });
      if (res.modifiedCount !== 1) continue;
      await appendAudit(this.c, d._id, "QUOTE_EXPIRED", `Seller quote lapsed at ${d.quote_valid_until}; acceptance will be re-priced at the current market`, { valid_until: d.quote_valid_until });
      expired.push(d._id);
    }
    return { expired };
  }

  /** Pin the vault's public key on first contact; afterwards only that key is trusted. */
  async pinnedVaultKey(): Promise<string> {
    const pinned = await this.c.settings.findOne({ _id: "vault_public_key" });
    if (pinned) return pinned.value;
    const info = await this.vault.info();
    await this.c.settings.updateOne({ _id: "vault_public_key" }, { $setOnInsert: { value: info.public_key } }, { upsert: true });
    return (await this.c.settings.findOne({ _id: "vault_public_key" }))!.value;
  }

  async verifyAgreement(signed: SignedAgreement): Promise<boolean> {
    const pinned = await this.pinnedVaultKey();
    if (signed.public_key !== pinned) return false;
    return verifyEd25519(pinned, signed.agreement, signed.signature);
  }

  async buyerDealView(buyer: BuyerDoc, dealId: string): Promise<BuyerDealView> {
    const deal = await this.loadDealFor(buyer, dealId);
    return { deal_id: deal._id, status: deal.status, listing_id: deal.listing_id, enforcement_tier: deal.tier, envelopes: await this.history(dealId) };
  }

  async listings(): Promise<Listing[]> {
    return this.c.listings.find({}).sort({ _id: 1 }).toArray();
  }

  // -------------------------------------------------------------------------
  // Buyer personas (owner)
  // -------------------------------------------------------------------------

  async personas(now = new Date()): Promise<BuyerPersona[]> {
    const buyers = await this.c.buyers.find({}).sort({ group_id: 1, name: 1 }).toArray();
    return Promise.all(buyers.map((b) => this.personaOf(b, now)));
  }

  private async personaOf(b: BuyerDoc, now = new Date()): Promise<BuyerPersona> {
    const stats = statsFromHistory(b.history);
    const deals = await this.c.deals.find({ buyer_id: b._id }).project<Pick<DealDoc, "status" | "gross">>({ status: 1, gross: 1 }).toArray();
    const agreed = deals.filter((d) => d.status === "AGREED");
    return {
      _id: b._id,
      name: b.name,
      group_id: b.group_id ?? null,
      group_name: b.group_name ?? null,
      agent: b.agent,
      stats,
      underwriting: underwrite(stats),
      relationship: await this.relationshipFor(b, now),
      exposure: await this.exposureFor(b, b.agent.listing_id, null, now),
      deals: {
        total: deals.length,
        agreed: agreed.length,
        open: deals.filter((d) => d.status === "NEGOTIATING").length,
        gross_agreed: agreed.reduce((s, d) => s + (d.gross ?? 0), 0),
      },
    };
  }

  private async assertListing(id: string) {
    if (!(await this.c.listings.findOne({ _id: id }, { projection: { _id: 1 } }))) throw new DeskError(400, "UNKNOWN_LISTING", `no listing ${id}`);
  }

  private group(name: string | null): Pick<BuyerDoc, "group_id" | "group_name"> {
    return name ? { group_id: `grp_${slug(name)}`, group_name: name } : { group_id: null, group_name: null };
  }

  async createPersona(input: PersonaInput): Promise<PersonaCreated> {
    await this.assertListing(input.agent.listing_id);
    let id = `buyer_${slug(input.name)}`;
    if (await this.c.buyers.findOne({ _id: id }, { projection: { _id: 1 } })) id = `${id}_${crypto.randomUUID().slice(0, 4)}`;
    const apiKey = `bk_${toHex(crypto.getRandomValues(new Uint8Array(18)))}`;
    const now = new Date().toISOString();
    const doc: BuyerDoc = {
      _id: id,
      name: input.name,
      ...this.group(input.group_name),
      // New to the network: underwriting starts from no verified outcomes.
      history: [],
      agent: input.agent,
      api_key_sha256: await sha256Hex(apiKey),
      created_at: now,
      updated_at: now,
    };
    await this.c.buyers.insertOne(doc);
    return { persona: await this.personaOf(doc), api_key: apiKey };
  }

  async updatePersona(id: string, patch: PersonaPatch): Promise<BuyerPersona> {
    const current = await this.c.buyers.findOne({ _id: id });
    if (!current) throw new DeskError(404, "NOT_FOUND", "buyer not found");
    if (patch.agent) await this.assertListing(patch.agent.listing_id);
    const set: Partial<BuyerDoc> = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.group_name !== undefined) Object.assign(set, this.group(patch.group_name));
    if (patch.agent) set.agent = patch.agent;
    await this.c.buyers.updateOne({ _id: id }, { $set: set });
    return this.personaOf((await this.c.buyers.findOne({ _id: id }))!);
  }

  /** Only personas that never traded on this desk can be deleted: deals and the audit chain reference them. */
  async deletePersona(id: string): Promise<void> {
    if (await this.c.deals.findOne({ buyer_id: id }, { projection: { _id: 1 } })) throw new DeskError(409, "HAS_DEALS", "this buyer has deals on the desk");
    const res = await this.c.buyers.deleteOne({ _id: id });
    if (res.deletedCount !== 1) throw new DeskError(404, "NOT_FOUND", "buyer not found");
  }

  // -------------------------------------------------------------------------
  // Owner views
  // -------------------------------------------------------------------------

  async network(now = new Date()): Promise<NetworkView> {
    const [buyers, listings, trade] = await Promise.all([
      this.c.buyers.find({}).project<Pick<BuyerDoc, "_id" | "group_id" | "group_name">>({ _id: 1, group_id: 1, group_name: 1 }).toArray(),
      this.c.listings.find({}).project<{ _id: string }>({ _id: 1 }).toArray(),
      this.c.deals
        .aggregate<{ _id: { buyer_id: string; listing_id: string }; agreed_units: number; agreed_gross: number; open_deals: number }>([
          {
            $group: {
              _id: { buyer_id: "$buyer_id", listing_id: "$listing_id" },
              agreed_units: { $sum: { $cond: [{ $ne: ["$agreement", null] }, "$agreement.agreement.terms.quantity", 0] } },
              agreed_gross: { $sum: { $cond: [{ $ne: ["$agreement", null] }, "$agreement.agreement.gross", 0] } },
              open_deals: { $sum: { $cond: [{ $eq: ["$status", "NEGOTIATING"] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
    ]);
    const groups = new Map<string, { group_id: string; group_name: string; members: string[]; open_credit: number }>();
    for (const b of buyers) {
      if (!b.group_id) continue;
      const g = groups.get(b.group_id) ?? { group_id: b.group_id, group_name: b.group_name ?? b.group_id, members: [], open_credit: 0 };
      g.members.push(b._id);
      groups.set(b.group_id, g);
    }
    for (const g of groups.values()) g.open_credit = (await this.signedFor(g.members)).reduce((s, a) => s + openCredit(a, now), 0);
    const committed = await Promise.all(listings.map(async (l) => [l._id, await this.committedUnits(l._id, null, now)] as const));
    return {
      quarter: quarterOf(now),
      committed_units: Object.fromEntries(committed),
      groups: [...groups.values()],
      edges: trade.map((t) => ({ buyer_id: t._id.buyer_id, listing_id: t._id.listing_id, agreed_units: t.agreed_units, agreed_gross: t.agreed_gross, open_deals: t.open_deals })),
    };
  }

  async deals(limit = 200): Promise<DealSummary[]> {
    return (await this.c.deals.find({}).sort({ updated_at: -1 }).limit(limit).toArray()).map(summaryOf);
  }

  async dealDetail(dealId: string): Promise<DealDetail> {
    const deal = await this.c.deals.findOne({ _id: dealId });
    if (!deal) throw new DeskError(404, "NOT_FOUND", "deal not found");
    const [listing, rounds, audit, modelCalls, violations] = await Promise.all([
      this.c.listings.findOne({ _id: deal.listing_id }),
      this.c.rounds.find({ deal_id: dealId }).sort({ round_number: 1, at: 1 }).toArray(),
      this.c.audit.find({ deal_id: dealId }).sort({ seq: 1 }).toArray(),
      this.c.modelCalls.find({ deal_id: dealId }).sort({ at: 1 }).toArray(),
      this.c.violations.find({ deal_id: dealId }).sort({ at: 1 }).toArray(),
    ]);
    return {
      deal: summaryOf(deal),
      listing: listing!,
      underwriting: deal.underwriting,
      rounds: rounds.map(({ deal_id: _d, ...r }) => stripId(r) as RoundRow),
      agreement: deal.agreement,
      agreement_verified: deal.agreement_verified,
      audit: audit.map(({ seq, type, summary, hash, prev_hash, at }): AuditRow => ({ seq, type, summary, hash, prev_hash, at })),
      audit_chain_valid: await verifyChain(audit),
      model_calls: modelCalls.map((m) => stripId(m)),
      violations: violations.map((v) => stripId(v)),
    };
  }

  async status(): Promise<DeskStatus> {
    let vault: DeskStatus["vault"];
    try {
      vault = { ...(await this.vault.info()), reachable: true, url: this.vault.url };
    } catch (error) {
      vault = { reachable: false, url: this.vault.url, error: error instanceof Error ? error.message : String(error) };
    }
    const names = ["listings", "buyers", "deals", "rounds", "audit_log", "violations", "model_calls"] as const;
    const counts = await Promise.all(names.map((n) => this.c.db.collection(n).countDocuments()));
    return { seller_id: this.sellerId, vault, database: { ok: true, name: this.c.db.databaseName, collections: Object.fromEntries(names.map((n, i) => [n, counts[i]!])) } };
  }

  async audit(): Promise<AuditView> {
    const [activity, violations, calls, recentCalls, gate, agreed, deals, recent] = await Promise.all([
      this.c.audit.find({}, { projection: { _id: 0, payload: 0 } }).sort({ at: -1, seq: -1 }).limit(120).toArray(),
      this.c.violations.find({}).sort({ at: -1 }).limit(60).toArray(),
      this.c.modelCalls.aggregate<{ calls: number; tokens: number }>([{ $group: { _id: null, calls: { $sum: 1 }, tokens: { $sum: { $add: ["$input_tokens", "$output_tokens"] } } } }]).toArray(),
      this.c.modelCalls.find({}).sort({ at: -1 }).limit(40).toArray(),
      this.c.rounds.aggregate<{ avg: number }>([{ $match: { decision: { $ne: null } } }, { $group: { _id: null, avg: { $avg: "$decision.gate_latency_ms" } } }]).toArray(),
      this.c.deals.find({ status: "AGREED" }).project<{ gross: number | null }>({ gross: 1 }).toArray(),
      this.c.deals.estimatedDocumentCount(),
      this.c.deals.find({}).sort({ updated_at: -1 }).limit(25).project<{ _id: string }>({ _id: 1 }).toArray(),
    ]);
    const chains = await Promise.all(
      recent.map(async (d) => {
        const records = await this.c.audit.find({ deal_id: d._id }).sort({ seq: 1 }).toArray();
        return { deal_id: d._id, records: records.length, valid: await verifyChain(records) };
      }),
    );
    return {
      activity: activity.map(({ deal_id, seq, type, summary, hash, prev_hash, at }) => ({ deal_id, seq, type, summary, hash, prev_hash, at })),
      chains,
      violations: violations.map((v) => stripId(v)),
      model_calls: recentCalls.map((m) => stripId(m)),
      totals: {
        deals,
        agreed: agreed.length,
        gross_agreed: agreed.reduce((s, d) => s + (d.gross ?? 0), 0),
        violations: await this.c.violations.estimatedDocumentCount(),
        model_calls: calls[0]?.calls ?? 0,
        model_tokens: calls[0]?.tokens ?? 0,
        avg_gate_latency_ms: Math.round((gate[0]?.avg ?? 0) * 1000) / 1000,
      },
    };
  }
}

function stripId<T extends object>(doc: T): Omit<T, "_id"> {
  const { _id: _ignored, ...rest } = doc as T & { _id?: unknown };
  return rest;
}

export function summaryOf(d: DealDoc): DealSummary {
  return {
    deal_id: d._id,
    listing_id: d.listing_id,
    listing_title: d.listing_title,
    buyer_id: d.buyer_id,
    buyer_name: d.buyer_name,
    group_id: d.group_id ?? null,
    status: d.status,
    tier: d.tier,
    rounds: d.round,
    opening: d.opening,
    latest: d.latest,
    gross: d.gross,
    violation: d.violation,
    quote_valid_until: d.status === "NEGOTIATING" ? (d.quote_valid_until ?? null) : null,
    quote_expired: d.status === "NEGOTIATING" && !!d.quote_expired_at,
    created_at: d.created_at,
    updated_at: d.updated_at,
  };
}
