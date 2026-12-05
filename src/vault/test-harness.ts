/** In-process negotiation loop (buyer agent ⇄ vault engine) for tests. */
import type { BuyerProfile } from "../shared/buyer-agent.ts";
import { newBuyerState, nextBuyerEnvelope } from "../shared/buyer-agent.ts";
import type { Envelope } from "../shared/envelope.ts";
import { seedListings, SEED_BUYERS, statsFromHistory } from "../shared/seed-data.ts";
import { underwrite } from "../shared/underwriting.ts";
import type { Exposure, Relationship, RoundResponse } from "../shared/vault-api.ts";
import { decideRound } from "./engine.ts";
import { GovernedModel } from "./governance.ts";
import type { VaultSigner } from "./keys.ts";
import type { SellerMandate } from "./mandate.ts";
import type { MarketBook } from "./market.ts";
import type { NegotiationMemoryPort } from "./recall.ts";
import { canonicalJson, toHex } from "../shared/signing.ts";

export const NOW = new Date("2026-12-05T12:00:00Z");

export async function testSigner(): Promise<VaultSigner> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    publicKeyHex: toHex((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    sign: async (p) => toHex(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(canonicalJson(p)))),
  };
}

export const deterministicModel = () => new GovernedModel({ NUDGE_STRATEGIST: "deterministic" });

export interface NegotiateOptions {
  dealId?: string;
  signer?: VaultSigner;
  model?: GovernedModel;
  market?: MarketBook | null;
  memory?: NegotiationMemoryPort | null;
  relationship?: Relationship;
  exposure?: Exposure;
  /** Clock per round (defaults to NOW for every round). */
  clock?: (round: number) => Date;
}

export async function negotiate(profile: BuyerProfile, mandate: SellerMandate, opts: NegotiateOptions = {}) {
  const listings = seedListings(NOW);
  const listing = listings.find((l) => l._id === profile.listing_id)!;
  const complements = listings.filter((l) => listing.complement_ids.includes(l._id));
  const buyer = SEED_BUYERS.find((b) => b._id === profile.buyer_id)!;
  const uw = underwrite(statsFromHistory(buyer.history));
  const dealId = opts.dealId ?? "deal_test0000001";
  const signer = opts.signer ?? (await testSigner());
  const model = opts.model ?? deterministicModel();
  const history: Envelope[] = [];
  const responses: RoundResponse[] = [];
  const state = newBuyerState();
  let seller: Envelope | null = null;
  for (let i = 0; i < 12; i++) {
    const inbound = nextBuyerEnvelope(profile, state, listing, dealId, seller);
    if (!inbound) break;
    const res = await decideRound(
      { mandate, model, signer, now: opts.clock?.(i + 1) ?? NOW, market: opts.market ?? null, memory: opts.memory ?? null },
      {
        deal_id: dealId,
        buyer_id: profile.buyer_id,
        listing,
        complements,
        underwriting: { tier: uw.tier, stats: uw.stats },
        inbound,
        history,
        ...(opts.relationship ? { relationship: opts.relationship } : {}),
        ...(opts.exposure ? { exposure: opts.exposure } : {}),
      },
    );
    history.push(inbound);
    responses.push(res);
    if (res.outbound) history.push(res.outbound);
    if (res.status !== "NEGOTIATING") break;
    seller = res.outbound;
  }
  return { history, responses, last: responses.at(-1)!, underwriting: uw, signer };
}

export function transcript(history: Envelope[]) {
  return history.map((e) => {
    const t = e.terms;
    const terms = t
      ? `$${(t.unit_price / 100).toFixed(2)}×${t.quantity}${t.bundle_addon_items.map((a) => ` +${a.listing_id}@$${(a.unit_price / 100).toFixed(2)}`).join("")} net${t.net_days} up${t.upfront_pct} c${t.commitment_months} ${t.settlement_rail}${t.price_adjustment ? ` idx:${t.price_adjustment.index_id}@${t.price_adjustment.pass_through_pct}` : ""}`
      : "";
    return `R${e.round_number} ${e.sender.padEnd(6)} ${e.action.padEnd(13)} ${(e.rationale_code ?? "").padEnd(22)} ${terms}`;
  });
}
