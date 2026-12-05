/**
 * What-if negotiation simulator (owner only).
 *
 * Runs a buyer persona's agent against the real round engine with the vault's current mandate and
 * market book, plus a scenario applied to this run only: knob changes, an input-price shock, capacity
 * already booked this quarter, open credit across the buyer's group.
 *
 * Nothing persists: no desk, no database, no memory writes, and agreements are signed with a
 * throwaway key so a simulated agreement can never verify against the vault's pinned key.
 */
import { z } from "zod";
import { BuyerAgentConfig, newBuyerState, nextBuyerEnvelope } from "../shared/buyer-agent.ts";
import { BuyerStats, Listing, Tier } from "../shared/catalog.ts";
import type { Envelope, Terms } from "../shared/envelope.ts";
import type { SimulationInput, SimulationResult, SimulationRound } from "../shared/owner-api.ts";
import { quarterOf } from "../shared/relationship.ts";
import { canonicalJson, toHex } from "../shared/signing.ts";
import type { Exposure } from "../shared/vault-api.ts";
import { Relationship } from "../shared/vault-api.ts";
import { decideRound } from "./engine.ts";
import { GovernedModel } from "./governance.ts";
import type { VaultSigner } from "./keys.ts";
import type { SellerMandate } from "./mandate.ts";
import { applyPatch, MandatePatch } from "./mandate.ts";
import type { MarketBook } from "./market.ts";
import { addObservation, priceAt, resolveItem } from "./market.ts";

export type { SimulationResult, SimulationRound } from "../shared/owner-api.ts";

export const SimulationRequest = z.object({
  buyer: z.object({ buyer_id: z.string(), config: BuyerAgentConfig }),
  listing: Listing,
  underwriting: z.object({ tier: Tier, stats: BuyerStats }),
  relationship: Relationship.nullable().default(null),
  group_members: z.array(z.string()).default([]),
  scenario: z
    .object({
      /** Knob overrides for this run only. */
      mandate: MandatePatch.optional(),
      /** Every partner and index input moves by this share, as of now (e.g. 0.2 = +20%). */
      input_shock_pct: z.number().min(-0.5).max(2).default(0),
      /** Units of this listing already committed this quarter. */
      committed_units: z.number().int().min(0).default(0),
      /** Invoiced, unpaid balance across the buyer's group, minor units. */
      group_open_credit: z.number().int().min(0).default(0),
    })
    .default({ input_shock_pct: 0, committed_units: 0, group_open_credit: 0 }),
  strategist: z.enum(["deterministic", "llm"]).default("deterministic"),
});
export type SimulationRequest = z.infer<typeof SimulationRequest>;
export type { SimulationInput };
/** Compile-time check: the console's request type stays assignable to what the vault parses. */
export const _wireCompatible = (input: SimulationInput): z.input<typeof SimulationRequest> => input;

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
  const mandate = req.scenario.mandate ? applyPatch(base.mandate, req.scenario.mandate) : base.mandate;
  const market = base.market ? shockBook(base.market, req.scenario.input_shock_pct, now) : null;
  const model = req.strategist === "llm" ? base.model : new GovernedModel({ NUDGE_STRATEGIST: "deterministic" });
  const signer = await throwawaySigner();
  const listing = req.listing;
  const profile = { buyer_id: req.buyer.buyer_id, config: { ...req.buyer.config, listing_id: listing._id } };
  const exposure: Exposure = {
    quarter: quarterOf(now),
    group_open_credit: req.scenario.group_open_credit,
    group_members: req.group_members,
    listing_committed_units: req.scenario.committed_units,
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
        buyer_id: profile.buyer_id,
        listing,
        underwriting: req.underwriting,
        inbound,
        history: [...history],
        ...(req.relationship ? { relationship: req.relationship } : {}),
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
  const scenarioEcon = econ ? resolveItem(econ, market, now) : null;
  const baselineEcon = econ ? resolveItem(base.mandate.items[listing._id] ?? econ, base.market, now) : null;

  return {
    buyer_id: profile.buyer_id,
    listing_id: listing._id,
    tier: rounds[0]?.decision.effective_tier ?? req.underwriting.tier,
    relationship: req.relationship,
    outcome,
    rounds,
    final_terms: finalTerms,
    economics:
      scenarioEcon && baselineEcon
        ? {
            unit_cost: scenarioEcon.unit_cost,
            floor: scenarioEcon.floor,
            baseline_unit_cost: baselineEcon.unit_cost,
            baseline_floor: baselineEcon.floor,
            cost_vol: scenarioEcon.cost_vol,
            cost_trend: scenarioEcon.cost_trend,
          }
        : null,
    model_calls: modelCalls,
    mandate_version: mandate.version,
    elapsed_ms: Math.round(performance.now() - started),
  };
}
