import { describe, expect, it } from "vitest";
import type { Terms } from "../shared/envelope.ts";
import type { SignedAgreement } from "../shared/vault-api.ts";
import { applyEscrow, EscrowError, proposeEscrow } from "./escrow.ts";

function signed(mode: "D2C" | "B2B", terms: Partial<Terms> = {}, escrow: SignedAgreement["agreement"]["escrow"] = "STANDARD"): SignedAgreement {
  const t: Terms = { unit_price: 100_00, quantity: 10, bundle_addon_items: [], net_days: 30, upfront_pct: 0.5, commitment_months: 0, settlement_rail: "SCHEDULED_INVOICE", ...terms };
  return {
    agreement: { deal_id: "deal_x", listing_id: "l", buyer_id: "b", seller_id: "s", mode, terms: t, tier: "B", escrow, gross: t.unit_price * t.quantity, mandate_version: 1, verdict: "PASS", decided_at: new Date().toISOString() },
    signature: "00",
    public_key: "00",
  };
}

const ctx = { net_days: 30, actor: "test" };

describe("escrow state machine", () => {
  it("walks the B2B path with a split deposit and an invoiced balance", () => {
    let e = proposeEscrow(signed("B2B"));
    expect(e).toMatchObject({ state: "PROPOSED", required_lock: 500_00, balance_due: 500_00 });
    e = applyEscrow(e, { type: "VERIFY", signature_valid: true }, ctx);
    e = applyEscrow(e, { type: "FUND", amount: 500_00, rail: "INSTANT_BANK" }, ctx);
    e = applyEscrow(e, { type: "CONFIRM" }, ctx);
    expect(e.state).toBe("MILESTONE_ATTESTED");
    expect(e.balance_due_at).not.toBeNull();
    expect(() => applyEscrow(e, { type: "SETTLE" }, ctx)).toThrow(/unpaid/);
    e = applyEscrow(e, { type: "PAY_BALANCE", amount: 500_00, rail: "SCHEDULED_INVOICE" }, ctx);
    e = applyEscrow(e, { type: "SETTLE" }, ctx);
    expect(e).toMatchObject({ state: "SETTLED", locked: 0, released: 1_000_00, next: null });
    expect(e.history.map((h) => h.to)).toEqual(["PROPOSED", "POLICY_VERIFIED", "FUNDS_LOCKED", "MILESTONE_ATTESTED", "SETTLED"]);
  });

  it("D2C always pre-funds the full basket and confirms delivery", () => {
    let e = proposeEscrow(signed("D2C", { net_days: 0, upfront_pct: 1, settlement_rail: "INSTANT_WALLET" }));
    expect(e.required_lock).toBe(e.gross);
    e = applyEscrow(e, { type: "VERIFY", signature_valid: true }, ctx);
    e = applyEscrow(e, { type: "FUND", amount: e.gross, rail: "INSTANT_WALLET" }, ctx);
    e = applyEscrow(e, { type: "CONFIRM" }, ctx);
    expect(e.state).toBe("DELIVERY_CONFIRMED");
    expect(applyEscrow(e, { type: "SETTLE" }, ctx).state).toBe("SETTLED");
  });

  it("refuses to verify a bad signature, under-fund, skip states, or move after settlement", () => {
    const e = proposeEscrow(signed("B2B", { net_days: 0, upfront_pct: 1 }, "PREFUNDED_100"));
    expect(() => applyEscrow(e, { type: "VERIFY", signature_valid: false }, ctx)).toThrow(EscrowError);
    expect(() => applyEscrow(e, { type: "FUND", amount: e.gross, rail: "x" }, ctx)).toThrow(/cannot fund/);
    const v = applyEscrow(e, { type: "VERIFY", signature_valid: true }, ctx);
    expect(() => applyEscrow(v, { type: "FUND", amount: e.gross - 1, rail: "x" }, ctx)).toThrow(/requires/);
    expect(() => applyEscrow(v, { type: "CONFIRM" }, ctx)).toThrow(/cannot confirm/);
    const done = applyEscrow(applyEscrow(applyEscrow(v, { type: "FUND", amount: e.gross, rail: "x" }, ctx), { type: "CONFIRM" }, ctx), { type: "SETTLE" }, ctx);
    expect(() => applyEscrow(done, { type: "CANCEL", reason: "x" }, ctx)).toThrow(/SETTLED/);
  });

  it("refunds locked funds on cancellation before fulfilment", () => {
    let e = proposeEscrow(signed("B2B", { net_days: 0, upfront_pct: 1 }));
    e = applyEscrow(e, { type: "VERIFY", signature_valid: true }, ctx);
    e = applyEscrow(e, { type: "FUND", amount: e.gross, rail: "x" }, ctx);
    e = applyEscrow(e, { type: "CANCEL", reason: "buyer withdrew" }, ctx);
    expect(e).toMatchObject({ state: "CANCELLED", locked: 0 });
    expect(e.ledger.at(-1)).toMatchObject({ type: "REFUND", amount: e.gross });
  });
});
