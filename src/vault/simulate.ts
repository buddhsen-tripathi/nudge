/**
 * What-if negotiation simulator for the seller (owner only).
 *
 * Runs a scripted buyer agent against the real round engine with the vault's current mandate and
 * market book, plus a scenario applied to this run only: knob changes, an input-price shock, capacity
 * already committed this quarter, open credit across the buyer's group, a different opening offer.
 *
 * Nothing persists: no desk, no database, no memory writes, and agreements are signed with a
 * throwaway key so a simulated agreement can never verify against the vault's pinned key.
 */
import { z } from "zod";
import type { BuyerProfile } from "../shared/buyer-agent.ts";
import { ACME_PROFILE, FRAME_PROFILE, newBuyerState, nextBuyerEnvelope, VOLT_PROFILE } from "../shared/buyer-agent.ts";
import type { Envelope, Terms } from "../shared/envelope.ts";
import { buildRelationship, ordersFromHistory, quarterOf } from "../shared/relationship.ts";
import { seedListings, SEED_BUYERS, statsFromHistory } from "../shared/seed-data.ts";
import { canonicalJson, toHex } from "../shared/signing.ts";
import { underwrite } from "../shared/underwriting.ts";
import type { SimPersona, SimulationResult, SimulationRound } from "../shared/owner-api.ts";
import type { Exposure } from "../shared/vault-api.ts";
import { decideRound } from "./engine.ts";
import { GovernedModel } from "./governance.ts";
import type { VaultSigner } from "./keys.ts";
import type { SellerMandate } from "./mandate.ts";
import { applyPatch, MandatePatch } from "./mandate.ts";
import type { MarketBook } from "./market.ts";
import { addObservation, priceAt, resolveItem } from "./market.ts";

/** Scripted buyer personas the simulator can play (same agents as the demos and tests). */
export const SIM_PERSONAS = {
  acme_spot: ACME_PROFILE,
  frame_12m: FRAME_PROFILE,
  volt_credit: VOLT_PROFILE,
} as const satisfies Record<SimPersona, BuyerProfile>;
export type { SimPersona, SimulationResult, SimulationRound } from "../shared/owner-api.ts";

export const SimulationRequest = z.object({
  persona: z.enum(["acme_spot", "frame_12m", "volt_credit"]),
  /** Use the buyer group's verified order history (tenure, QoQ, loyalty) or treat it as a first deal. */
  history: z.enum(["verified", "none"]).default("verified"),
  /** Change the buyer's opening offer and limits. */
  buyer: z
    .object({
      quantity: z.number().int().min(1).max(100_000).optional(),
      commitment_months: z.number().int().min(0).max(36).optional(),
      accepts_index_clause: z.boolean().optional(),
      /** Most the buyer will pay per unit (present value), minor units. */
      max_effective_unit: z.number().int().min(1).optional(),
    })
    .default({}),
  scenario: z
    .object({
      /** Knob overrides for this run only. */
      mandate: MandatePatch.optional(),
      /** Every partner and index input moves by this share, as of now (e.g. 0.2 = +20%). */
      input_shock_pct: z.number().min(-0.5).max(2).default(0),
      /** Share of this quarter's capacity already committed to other deals. */
      capacity_used_pct: z.number().min(0).max(1.5).default(0),
      /** Invoiced, unpaid balance across the buyer's group, minor units. */
      group_open_credit: z.number().int().min(0).default(0),
    })
    .default({ input_shock_pct: 0, capacity_used_pct: 0, group_open_credit: 0 }),
  strategist: z.enum(["deterministic", "llm"]).default("deterministic"),
});
export type SimulationRequest = z.infer<typeof SimulationRequest>;
/** What the browser sends (defaults optional). */
export type SimulationInput = z.input<typeof SimulationRequest>;

async function throwawaySigner(): Promise<VaultSigner> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    publicKeyHex: toHex((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    sign: async (p) => toHex(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(canonicalJson(p)))),
  };
}

function shockBook(book: MarketBook, pct: number, at: Date): MarketBook {
  if (Math.abs(pct) < 1e-9) return book;
  let out = book;
  for (const f of Object.values(book.feeds)) out = addObservation(out, f.id, { at: at.toISOString(), value: priceAt(f, at).value * (1 + pct) });
  return out;
}

export async function simulate(
  base: { mandate: SellerMandate; market: MarketBook | null; model: GovernedModel },
  req: SimulationRequest,
  now = new Date(),
): Promise<SimulationResult> {
  const started = performance.now();
  const p: BuyerProfile = SIM_PERSONAS[req.persona];
  const mandate = req.scenario.mandate ? applyPatch(base.mandate, req.scenario.mandate) : base.mandate;
  const market = base.market ? shockBook(base.market, req.scenario.input_shock_pct, now) : null;
  const model = req.strategist === "llm" ? base.model : new GovernedModel({ NUDGE_STRATEGIST: "deterministic" });
  const signer = await throwawaySigner();

  const listings = seedListings(now);
  const listing = listings.find((l) => l._id === p.listing_id)!;
  const complements = listings.filter((l) => listing.complement_ids.includes(l._id));
  const buyer = SEED_BUYERS.find((x) => x._id === p.buyer_id)!;
  const uw = underwrite(statsFromHistory(buyer.history));
  const members = buyer.group_id ? SEED_BUYERS.filter((x) => x.group_id === buyer.group_id) : [buyer];
  const relationship =
    req.history === "verified"
      ? buildRelationship(
          members.flatMap((x) => ordersFromHistory(x.history, mandate.seller_id, now)),
          now,
          { group_id: buyer.group_id ?? null, group_name: buyer.group_name ?? null },
        )
      : null;

  const b = req.buyer;
  const opening: Terms = {
    ...p.opening,
    ...(b.quantity !== undefined ? { quantity: b.quantity } : {}),
    ...(b.commitment_months !== undefined ? { commitment_months: b.commitment_months } : {}),
  };
  if (p.prefs.kind !== "B2B") throw new Error("simulator plays B2B buyers only");
  const profile: BuyerProfile = {
    ...p,
    opening,
    prefs: {
      ...p.prefs,
      max_commitment_months: Math.max(p.prefs.max_commitment_months, opening.commitment_months),
      ...(b.accepts_index_clause !== undefined ? { accepts_index_clause: b.accepts_index_clause } : {}),
      ...(b.max_effective_unit !== undefined ? { max_effective_unit: b.max_effective_unit } : {}),
    },
  };

  const capacity = mandate.b2b.capacity_per_quarter[listing._id];
  const exposure: Exposure = {
    quarter: quarterOf(now),
    group_open_credit: req.scenario.group_open_credit,
    group_members: members.map((x) => x._id),
    listing_committed_units: capacity ? Math.round(capacity * req.scenario.capacity_used_pct) : 0,
  };

  const dealId = `deal_sim${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const history: Envelope[] = [];
  const rounds: SimulationRound[] = [];
  const state = newBuyerState();
  let seller: Envelope | null = null;
  let outcome: SimulationResult["outcome"] = "NEGOTIATING";
  let finalTerms: Terms | null = null;
  let modelCalls = 0;
  for (let i = 0; i < 12; i++) {
    const inbound = nextBuyerEnvelope(profile, state, listing, dealId, seller);
    if (!inbound) break;
    const res = await decideRound(
      { mandate, model, signer, market, memory: null, now },
      {
        deal_id: dealId,
        buyer_id: p.buyer_id,
        listing,
        complements,
        underwriting: { tier: uw.tier, stats: uw.stats },
        inbound,
        history: [...history],
        ...(relationship ? { relationship } : {}),
        exposure,
      },
    );
    history.push(inbound);
    if (res.outbound) history.push(res.outbound);
    rounds.push({ round: inbound.round_number, buyer: inbound, seller: res.outbound, decision: res.decision });
    modelCalls += res.model_calls.length;
    outcome = res.status;
    if (res.agreement) finalTerms = res.agreement.agreement.terms;
    if (res.status !== "NEGOTIATING") break;
    seller = res.outbound;
  }

  const econ = mandate.items[listing._id];
  const economics = econ
    ? (() => {
        const scenario = resolveItem(econ, market, now);
        const baseline = resolveItem(base.mandate.items[listing._id] ?? econ, base.market, now);
        return {
          unit_cost: scenario.unit_cost,
          floor: scenario.floor,
          baseline_unit_cost: baseline.unit_cost,
          baseline_floor: baseline.floor,
          cost_vol: scenario.cost_vol,
          cost_trend: scenario.cost_trend,
        };
      })()
    : null;

  return {
    persona: req.persona,
    buyer_id: p.buyer_id,
    listing_id: listing._id,
    tier: uw.tier,
    relationship,
    outcome,
    rounds,
    final_terms: finalTerms,
    economics,
    model_calls: modelCalls,
    mandate_version: mandate.version,
    elapsed_ms: Math.round(performance.now() - started),
  };
}
