/**
 * The deal desk: the public side of Nudge.
 *
 * Holds only public and transactional data (catalog, reputation graph,
 * negotiation transcript, escrow ledger, audit chain). It never sees a
 * mandate: every decision comes back from the seller's vault as an envelope
 * plus an owner-audit summary.
 */
import type { Listing } from "../shared/catalog.ts";
import { stickerPrice, TIER_REQUIREMENTS } from "../shared/catalog.ts";
import type { AuditRow, BuyerDealView, DealDetail, DealOpened, DealSummary, EnvelopeReply, EscrowView, Overview, RoundRow, ViolationRow } from "../shared/desk-api.ts";
import type { Envelope } from "../shared/envelope.ts";
import { Envelope as EnvelopeSchema, grossCents, makeEnvelope } from "../shared/envelope.ts";
import { buildRelationship, ordersFromHistory, quarterOf, quarterStart } from "../shared/relationship.ts";
import { seedListings, SEED_BUYERS, statsFromHistory } from "../shared/seed-data.ts";
import { sha256Hex, verifyEd25519 } from "../shared/signing.ts";
import { underwrite } from "../shared/underwriting.ts";
import type { Exposure, Relationship, RoundRequest, RoundResponse, SignedAgreement, VaultInfo } from "../shared/vault-api.ts";
import { appendAudit, verifyChain } from "./audit.ts";
import type { BuyerDoc, Collections, DealDoc, EscrowDoc } from "./db.ts";
import { ensureIndexes } from "./db.ts";
import type { EscrowAction } from "./escrow.ts";
import { applyEscrow, EscrowError, proposeEscrow } from "./escrow.ts";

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

const fmt = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function describeTerms(e: Envelope | null): string {
  if (!e) return "—";
  const t = e.terms;
  if (!t) return `${e.action}${e.rationale_code ? ` (${e.rationale_code})` : ""}`;
  const addons = t.bundle_addon_items.length ? ` + ${t.bundle_addon_items.length} add-on${t.bundle_addon_items.length > 1 ? "s" : ""}` : "";
  return `${e.action} ${fmt(t.unit_price)}×${t.quantity}${addons}, Net-${t.net_days}, ${Math.round(t.upfront_pct * 100)}% upfront${t.commitment_months ? `, ${t.commitment_months}mo` : ""}${e.rationale_code ? ` [${e.rationale_code}]` : ""}`;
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
  // Seed / reset
  // -------------------------------------------------------------------------

  async ensureSeeded(): Promise<void> {
    if ((await this.c.settings.findOne({ _id: "seeded" })) && (await this.c.listings.estimatedDocumentCount()) > 0) return;
    await this.seed();
  }

  async seed(): Promise<void> {
    await ensureIndexes(this.c);
    for (const listing of seedListings()) await this.c.listings.replaceOne({ _id: listing._id }, listing, { upsert: true });
    for (const b of SEED_BUYERS) {
      const { api_key, ...rest } = b;
      const doc: BuyerDoc = { ...rest, api_key_sha256: await sha256Hex(api_key) };
      await this.c.buyers.replaceOne({ _id: b._id }, doc, { upsert: true });
    }
    await this.c.settings.updateOne({ _id: "seeded" }, { $set: { value: new Date().toISOString() } }, { upsert: true });
  }

  async resetDemo(): Promise<void> {
    await Promise.all([
      this.c.deals.deleteMany({}),
      this.c.rounds.deleteMany({}),
      this.c.audit.deleteMany({}),
      this.c.violations.deleteMany({}),
      this.c.modelCalls.deleteMany({}),
      this.c.escrows.deleteMany({}),
    ]);
    await this.seed();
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

  async openDeal(buyer: BuyerDoc, listingId: unknown, scenario: string | null = null): Promise<DealOpened> {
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
      seller_id: listing.seller_id,
      mode: listing.mode,
      status: "NEGOTIATING",
      tier: uw.tier,
      underwriting: uw,
      round: 0,
      opening: null,
      latest: null,
      gross: null,
      agreement: null,
      agreement_verified: false,
      escrow_state: null,
      violation: null,
      scenario,
      version: 0,
      created_at: now,
      updated_at: now,
    };
    await this.c.deals.insertOne(deal);
    await appendAudit(this.c, id, "DEAL_OPENED", `${buyer.name} opened a ${listing.mode} deal on ${listing.title}`, { listing_id: listing._id, buyer_id: buyer._id });
    await appendAudit(this.c, id, "UNDERWRITING", `Tier ${uw.tier}: ${uw.reasons.join("; ")}`, { tier: uw.tier, stats: uw.stats, requirement: TIER_REQUIREMENTS[uw.tier] });
    return { deal_id: id, mode: listing.mode, listing, enforcement_tier: uw.tier, tier_requirements: TIER_REQUIREMENTS[uw.tier] };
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

  /**
   * Relationship tenure for a buyer's whole corporate group with this seller: seeded history plus
   * agreements signed on this desk. Verified outcomes only; nothing a buyer agent says counts.
   */
  async relationshipFor(buyer: BuyerDoc, now = new Date()): Promise<Relationship> {
    const members = await this.groupOf(buyer);
    const ids = members.map((b) => b._id);
    const signed = await this.c.deals
      .find({ buyer_id: { $in: ids }, seller_id: this.sellerId, mode: "B2B", agreement: { $ne: null } })
      .project<Pick<DealDoc, "agreement" | "escrow_state">>({ agreement: 1, escrow_state: 1 })
      .toArray();
    const orders = [
      ...members.flatMap((b) => ordersFromHistory(b.history, this.sellerId, now)),
      ...signed
        .filter((d) => d.agreement && d.escrow_state !== "CANCELLED")
        .map((d) => ({ at: new Date(d.agreement!.agreement.decided_at), units: d.agreement!.agreement.terms.quantity, gross: d.agreement!.agreement.gross, late: false, disputed: false })),
    ];
    return buildRelationship(orders, now, { group_id: buyer.group_id ?? null, group_name: buyer.group_name ?? null });
  }

  /**
   * Dependent network: the credit the buyer's group already owes this seller (invoiced, unpaid) and the
   * units of this listing already promised this quarter to anyone, both of which the next deal draws on.
   */
  async exposureFor(buyer: BuyerDoc, listingId: string, excludeDealId: string, now = new Date()): Promise<Exposure> {
    const members = await this.groupOf(buyer);
    const ids = members.map((b) => b._id);
    const groupDeals = await this.c.deals
      .find({ buyer_id: { $in: ids }, _id: { $ne: excludeDealId }, escrow_state: { $nin: ["SETTLED", "CANCELLED", null] } })
      .project<{ _id: string }>({ _id: 1 })
      .toArray();
    const open = groupDeals.length ? await this.c.escrows.find({ _id: { $in: groupDeals.map((d) => d._id) } }).project<{ balance_due: number }>({ balance_due: 1 }).toArray() : [];
    const committed = await this.c.deals
      .aggregate<{ units: number }>([
        { $match: { listing_id: listingId, _id: { $ne: excludeDealId }, agreement: { $ne: null }, escrow_state: { $ne: "CANCELLED" }, "agreement.agreement.decided_at": { $gte: quarterStart(now).toISOString() } } },
        { $group: { _id: null, units: { $sum: "$agreement.agreement.terms.quantity" } } },
      ])
      .toArray();
    return {
      quarter: quarterOf(now),
      group_open_credit: open.reduce((s, e) => s + Math.max(0, e.balance_due), 0),
      group_members: ids,
      listing_committed_units: committed[0]?.units ?? 0,
    };
  }

  private async groupOf(buyer: BuyerDoc): Promise<BuyerDoc[]> {
    if (!buyer.group_id) return [buyer];
    const members = await this.c.buyers.find({ group_id: buyer.group_id }).toArray();
    return members.length ? members : [buyer];
  }

  private async recordViolation(deal: DealDoc, v: Omit<ViolationRow, "at" | "deal_id" | "buyer_id">) {
    await this.c.violations.insertOne({ ...v, deal_id: deal._id, buyer_id: deal.buyer_id, at: new Date().toISOString() });
  }

  /**
   * Accept one envelope from a buyer agent. `raw` is the request body exactly
   * as received (string), so the firewall can hash and size-check it before
   * any parsing.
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
      return this.terminate(deal, {
        code: "MALFORMED_ENVELOPE",
        stage: "ENVELOPE_FIREWALL",
        detail: firewallIssue ?? "invalid envelope",
        payloadHash,
        started,
      });
    }
    const inbound = parsed.data;

    // ---- Seller vault: protocol checks, policy gate, utility, nudge, signature. ----
    const listing = (await this.c.listings.findOne({ _id: deal.listing_id }))!;
    const complements = listing.complement_ids.length ? await this.c.listings.find({ _id: { $in: listing.complement_ids } }).toArray() : [];
    const history = await this.history(deal._id);
    // B2B: the relationship and network context this seller's agent prices against.
    const network =
      listing.mode === "B2B" ? { relationship: await this.relationshipFor(buyer), exposure: await this.exposureFor(buyer, listing._id, deal._id) } : {};
    const res = await this.vault.round({
      deal_id: deal._id,
      buyer_id: deal.buyer_id,
      listing,
      complements,
      underwriting: { tier: deal.underwriting.tier, stats: deal.underwriting.stats },
      inbound,
      history,
      ...network,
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
      // Multi-month negotiations: the seller's quote is firm until then (the desk's cron flags expiry).
      quote_valid_until: res.outbound?.valid_until ?? null,
      quote_expired_at: null,
      updated_at: new Date().toISOString(),
    };

    if (res.violation) {
      update.violation = res.violation.code;
      await this.recordViolation(deal, { code: res.violation.code, stage: "POLICY_GATE", detail: `round ${inbound.round_number} ${inbound.action} rejected` });
      await appendAudit(this.c, deal._id, "VIOLATION", `Policy Gate blocked ${inbound.action}: ${res.violation.code}. Deal terminated.`, { code: res.violation.code, stage: "POLICY_GATE" });
    }

    let escrowState: EscrowView["state"] | null = null;
    if (res.status === "AGREED" && res.agreement) {
      const verified = await this.verifyAgreement(res.agreement);
      update.agreement = res.agreement;
      update.agreement_verified = verified;
      escrowState = await this.openEscrow(deal, res.agreement, verified);
      update.escrow_state = escrowState;
    }

    const cas = await this.c.deals.updateOne({ _id: deal._id, version: deal.version }, { $set: update, $inc: { version: 1 } });
    if (cas.modifiedCount !== 1) throw new DeskError(409, "CONCURRENT_UPDATE", "deal changed while this round was processed; resend");
    return { status: res.status, envelope: res.outbound, escrow_state: escrowState };
  }

  private async terminate(
    deal: DealDoc,
    v: { code: string; stage: "ENVELOPE_FIREWALL"; detail: string; payloadHash: string; started: number },
  ): Promise<EnvelopeReply> {
    const round = Math.min(50, deal.round + 1);
    const reply = makeEnvelope({ deal_id: deal._id, mode: deal.mode, round_number: round, sender: "SELLER", action: "REJECT", terms: null, rationale_code: "MANDATE_VIOLATION" });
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
    await this.recordViolation(deal, { code: v.code, stage: v.stage, detail: v.detail });
    await appendAudit(this.c, deal._id, "VIOLATION", `Envelope firewall rejected payload ${v.payloadHash.slice(0, 12)}…: ${v.detail}. Deal terminated.`, {
      code: v.code,
      stage: v.stage,
      payload_sha256: v.payloadHash,
    });
    await this.c.deals.updateOne(
      { _id: deal._id },
      { $set: { status: "TERMINATED", violation: v.code, round, updated_at: new Date().toISOString() }, $inc: { version: 1 } },
    );
    return { status: "TERMINATED", envelope: reply, escrow_state: null };
  }

  /** Pin the vault's public key on first contact; afterwards only that key is trusted. */
  /**
   * Scheduled (cron): flag B2B negotiations whose firm quote has lapsed. Nothing is re-priced here (the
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

  private async openEscrow(deal: DealDoc, signed: SignedAgreement, verified: boolean): Promise<EscrowView["state"]> {
    let escrow = proposeEscrow(signed);
    const doc: EscrowDoc = { ...escrow, _id: deal._id, net_days: signed.agreement.terms.net_days, version: 0 };
    await appendAudit(this.c, deal._id, "AGREEMENT_SIGNED", `Vault signed ${fmt(signed.agreement.gross)} ${signed.agreement.mode} agreement (escrow ${signed.agreement.escrow}); signature ${verified ? "verified" : "INVALID"}`, {
      signature: signed.signature,
      public_key: signed.public_key,
      gross: signed.agreement.gross,
      escrow: signed.agreement.escrow,
      verified,
    });
    await appendAudit(this.c, deal._id, "ESCROW", `PROPOSED: lock ${fmt(escrow.required_lock)} before fulfilment, ${fmt(escrow.balance_due)} on Net-${doc.net_days}`, { state: "PROPOSED" });
    if (verified) {
      escrow = applyEscrow(escrow, { type: "VERIFY", signature_valid: true }, { net_days: doc.net_days, actor: "desk" });
      await appendAudit(this.c, deal._id, "ESCROW", "PROPOSED → POLICY_VERIFIED (vault Ed25519 signature checked against pinned key)", { from: "PROPOSED", to: "POLICY_VERIFIED" });
    }
    await this.c.escrows.insertOne({ ...doc, ...escrow, _id: deal._id, version: 0 });
    return escrow.state;
  }

  // -------------------------------------------------------------------------
  // Escrow
  // -------------------------------------------------------------------------

  async escrowAction(dealId: string, action: EscrowAction, actor: string): Promise<EscrowView> {
    const doc = await this.c.escrows.findOne({ _id: dealId });
    if (!doc) throw new DeskError(404, "NOT_FOUND", "no escrow for this deal");
    let next: EscrowView;
    try {
      next = applyEscrow(doc, action, { net_days: doc.net_days, actor });
    } catch (error) {
      if (error instanceof EscrowError) throw new DeskError(409, error.code, error.message);
      throw error;
    }
    const cas = await this.c.escrows.updateOne({ _id: dealId, version: doc.version }, { $set: { ...viewOf(next) }, $inc: { version: 1 } });
    if (cas.modifiedCount !== 1) throw new DeskError(409, "CONCURRENT_UPDATE", "escrow changed concurrently");
    const summary =
      action.type === "PAY_BALANCE"
        ? `Invoice balance ${fmt(action.amount)} paid via ${action.rail}`
        : `${doc.state} → ${next.state}${action.type === "FUND" ? ` (locked ${fmt(action.amount)} via ${action.rail})` : ""}`;
    await appendAudit(this.c, dealId, "ESCROW", summary, { action: action.type, from: doc.state, to: next.state, actor });
    await this.c.deals.updateOne({ _id: dealId }, { $set: { escrow_state: next.state, updated_at: new Date().toISOString() } });
    return viewOf(next);
  }

  /** Demo helper: perform the next escrow step on behalf of buyer / carrier / invoice system. */
  async advanceEscrow(dealId: string): Promise<EscrowView> {
    const doc = await this.c.escrows.findOne({ _id: dealId });
    if (!doc) throw new DeskError(404, "NOT_FOUND", "no escrow for this deal");
    const deal = await this.c.deals.findOne({ _id: dealId });
    const rail = deal?.latest?.settlement_rail ?? "INSTANT_BANK";
    switch (doc.state) {
      case "PROPOSED":
        if (!deal?.agreement) throw new DeskError(409, "NO_AGREEMENT", "no signed agreement");
        return this.escrowAction(dealId, { type: "VERIFY", signature_valid: await this.verifyAgreement(deal.agreement) }, "desk");
      case "POLICY_VERIFIED":
        return this.escrowAction(dealId, { type: "FUND", amount: doc.required_lock - doc.locked, rail }, "buyer");
      case "FUNDS_LOCKED":
        return this.escrowAction(dealId, { type: "CONFIRM" }, doc.mode === "D2C" ? "carrier" : "buyer");
      case "DELIVERY_CONFIRMED":
      case "MILESTONE_ATTESTED":
        if (doc.balance_due > 0) await this.escrowAction(dealId, { type: "PAY_BALANCE", amount: doc.balance_due, rail: "SCHEDULED_INVOICE" }, "buyer");
        return this.escrowAction(dealId, { type: "SETTLE" }, "desk");
      default:
        throw new DeskError(409, "ESCROW_FINAL", `escrow is ${doc.state}`);
    }
  }

  async buyerEscrowAction(buyer: BuyerDoc, dealId: string, kind: "fund" | "confirm" | "pay-balance", amount: unknown): Promise<EscrowView> {
    const deal = await this.loadDealFor(buyer, dealId);
    const rail = deal.latest?.settlement_rail ?? "INSTANT_BANK";
    if (kind === "fund") {
      if (typeof amount !== "number" || !Number.isInteger(amount)) throw new DeskError(400, "BAD_REQUEST", "amount (integer cents) is required");
      return this.escrowAction(dealId, { type: "FUND", amount, rail }, "buyer");
    }
    if (kind === "confirm") return this.escrowAction(dealId, { type: "CONFIRM" }, "buyer");
    if (typeof amount !== "number") throw new DeskError(400, "BAD_REQUEST", "amount is required");
    return this.escrowAction(dealId, { type: "PAY_BALANCE", amount, rail: "SCHEDULED_INVOICE" }, "buyer");
  }

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  async buyerDealView(buyer: BuyerDoc, dealId: string): Promise<BuyerDealView> {
    const deal = await this.loadDealFor(buyer, dealId);
    const escrow = await this.c.escrows.findOne({ _id: dealId });
    return {
      deal_id: deal._id,
      status: deal.status,
      mode: deal.mode,
      listing_id: deal.listing_id,
      enforcement_tier: deal.tier,
      envelopes: await this.history(dealId),
      escrow: escrow ? viewOf(escrow) : null,
    };
  }

  async dealDetail(dealId: string): Promise<DealDetail> {
    const deal = await this.c.deals.findOne({ _id: dealId });
    if (!deal) throw new DeskError(404, "NOT_FOUND", "deal not found");
    const [listing, rounds, audit, modelCalls, violations, escrow] = await Promise.all([
      this.c.listings.findOne({ _id: deal.listing_id }),
      this.c.rounds.find({ deal_id: dealId }).sort({ round_number: 1, at: 1 }).toArray(),
      this.c.audit.find({ deal_id: dealId }).sort({ seq: 1 }).toArray(),
      this.c.modelCalls.find({ deal_id: dealId }).sort({ at: 1 }).toArray(),
      this.c.violations.find({ deal_id: dealId }).sort({ at: 1 }).toArray(),
      this.c.escrows.findOne({ _id: dealId }),
    ]);
    return {
      deal: summaryOf(deal),
      listing: listing!,
      underwriting: deal.underwriting,
      rounds: rounds.map(({ deal_id: _d, ...r }) => stripId(r) as RoundRow),
      agreement: deal.agreement,
      agreement_verified: deal.agreement_verified,
      escrow: escrow ? viewOf(escrow) : null,
      audit: audit.map(({ seq, type, summary, hash, prev_hash, at }): AuditRow => ({ seq, type, summary, hash, prev_hash, at })),
      audit_chain_valid: await verifyChain(audit),
      model_calls: modelCalls.map((m) => stripId(m)),
      violations: violations.map((v) => stripId(v)),
    };
  }

  async overview(): Promise<Overview> {
    let vault: Overview["vault"];
    try {
      vault = { ...(await this.vault.info()), reachable: true, url: this.vault.url };
    } catch (error) {
      vault = { reachable: false, url: this.vault.url, error: error instanceof Error ? error.message : String(error) };
    }
    const [listings, buyers, deals, violations, counts, calls, gate, activity, openEscrows] = await Promise.all([
      this.c.listings.find({}).sort({ mode: -1, _id: 1 }).toArray(),
      this.c.buyers.find({}).toArray(),
      this.c.deals.find({}).sort({ created_at: -1 }).limit(60).toArray(),
      this.c.violations.find({}).sort({ at: -1 }).limit(40).toArray(),
      this.collectionCounts(),
      this.c.modelCalls.aggregate<{ calls: number; tokens: number }>([{ $group: { _id: null, calls: { $sum: 1 }, tokens: { $sum: { $add: ["$input_tokens", "$output_tokens"] } } } }]).toArray(),
      this.c.rounds.aggregate<{ avg: number }>([{ $match: { decision: { $ne: null } } }, { $group: { _id: null, avg: { $avg: "$decision.gate_latency_ms" } } }]).toArray(),
      this.c.audit.find({}, { projection: { _id: 0, payload: 0 } }).sort({ at: -1, seq: -1 }).limit(80).toArray(),
      this.c.escrows.find({ state: { $nin: ["SETTLED", "CANCELLED"] } }).sort({ _id: 1 }).limit(40).toArray(),
    ]);
    const agreed = await this.c.deals.find({ status: "AGREED" }).project<{ gross: number | null }>({ gross: 1 }).toArray();
    return {
      seller_id: this.sellerId,
      vault,
      database: { ok: true, name: this.c.db.databaseName, collections: counts },
      listings,
      buyers: await Promise.all(
        buyers.map(async (b) => ({
          _id: b._id,
          name: b.name,
          kind: b.kind,
          group_id: b.group_id ?? null,
          group_name: b.group_name ?? null,
          underwriting: underwrite(statsFromHistory(b.history)),
          relationship: await this.relationshipFor(b),
        })),
      ),
      deals: deals.map(summaryOf),
      violations: violations.map((v) => stripId(v)),
      activity: activity.map(({ deal_id, seq, type, summary, hash, prev_hash, at }) => ({ deal_id, seq, type, summary, hash, prev_hash, at })),
      open_escrows: openEscrows.map(viewOf),
      totals: {
        deals: counts.deals ?? 0,
        agreed: agreed.length,
        gross_agreed: agreed.reduce((s, d) => s + (d.gross ?? 0), 0),
        violations_blocked: counts.violations ?? 0,
        model_calls: calls[0]?.calls ?? 0,
        model_tokens: calls[0]?.tokens ?? 0,
        avg_gate_latency_ms: Math.round((gate[0]?.avg ?? 0) * 1000) / 1000,
      },
    };
  }

  private async collectionCounts(): Promise<Record<string, number>> {
    const names = ["listings", "buyers", "deals", "rounds", "audit_log", "violations", "model_calls", "escrows"] as const;
    const counts = await Promise.all(names.map((n) => this.c.db.collection(n).countDocuments()));
    return Object.fromEntries(names.map((n, i) => [n, counts[i]!]));
  }

  async listings(): Promise<Listing[]> {
    return this.c.listings.find({}).toArray();
  }

  /** Public listing view with sticker price for a quantity (helper for buyer agents). */
  static sticker(listing: Listing, quantity: number) {
    return stickerPrice(listing, quantity);
  }
}

function stripId<T extends object>(doc: T): Omit<T, "_id"> {
  const { _id: _ignored, ...rest } = doc as T & { _id?: unknown };
  return rest;
}

function viewOf(doc: EscrowView | EscrowDoc): EscrowView {
  const { _id: _a, net_days: _b, version: _c, ...view } = doc as EscrowDoc;
  return view;
}

export function summaryOf(d: DealDoc): DealSummary {
  return {
    deal_id: d._id,
    listing_id: d.listing_id,
    listing_title: d.listing_title,
    buyer_id: d.buyer_id,
    buyer_name: d.buyer_name,
    mode: d.mode,
    status: d.status,
    tier: d.tier,
    rounds: d.round,
    opening: d.opening,
    latest: d.latest,
    gross: d.gross,
    escrow_state: d.escrow_state,
    violation: d.violation,
    scenario: d.scenario,
    quote_valid_until: d.status === "NEGOTIATING" ? (d.quote_valid_until ?? null) : null,
    quote_expired: d.status === "NEGOTIATING" && !!d.quote_expired_at,
    created_at: d.created_at,
    updated_at: d.updated_at,
  };
}
