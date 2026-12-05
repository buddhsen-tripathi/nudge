/**
 * Programmable escrow state machine. Pure transition functions (easy to test
 * exhaustively); persistence and audit live in the service layer.
 *
 *   D2C: PROPOSED → POLICY_VERIFIED → FUNDS_LOCKED → DELIVERY_CONFIRMED → SETTLED
 *   B2B: PROPOSED → POLICY_VERIFIED → FUNDS_LOCKED → MILESTONE_ATTESTED → SETTLED
 *
 * Nothing moves past PROPOSED without the vault's verified signature, nothing
 * ships before the required lock is in, and nothing settles while an invoiced
 * balance is unpaid.
 */
import type { EscrowLedgerEntry, EscrowState, EscrowView } from "../shared/desk-api.ts";
import type { SignedAgreement } from "../shared/vault-api.ts";

export type EscrowAction =
  | { type: "VERIFY"; signature_valid: boolean }
  | { type: "FUND"; amount: number; rail: string }
  | { type: "CONFIRM" }
  | { type: "PAY_BALANCE"; amount: number; rail: string }
  | { type: "SETTLE" }
  | { type: "CANCEL"; reason: string };

export class EscrowError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function fulfilmentState(mode: "D2C" | "B2B"): EscrowState {
  return mode === "D2C" ? "DELIVERY_CONFIRMED" : "MILESTONE_ATTESTED";
}

export function nextState(e: Pick<EscrowView, "state" | "mode">): EscrowState | null {
  switch (e.state) {
    case "PROPOSED":
      return "POLICY_VERIFIED";
    case "POLICY_VERIFIED":
      return "FUNDS_LOCKED";
    case "FUNDS_LOCKED":
      return fulfilmentState(e.mode);
    case "DELIVERY_CONFIRMED":
    case "MILESTONE_ATTESTED":
      return "SETTLED";
    default:
      return null;
  }
}

/** Initial escrow for a freshly signed agreement. */
export function proposeEscrow(signed: SignedAgreement, at = new Date()): EscrowView {
  const { agreement } = signed;
  const gross = agreement.gross;
  // Marketplace (D2C) buyers always pre-fund the full basket; B2B locks the upfront share.
  const required_lock = agreement.mode === "D2C" ? gross : Math.round(gross * agreement.terms.upfront_pct);
  return {
    deal_id: agreement.deal_id,
    state: "PROPOSED",
    requirement: agreement.escrow,
    mode: agreement.mode,
    gross,
    required_lock,
    locked: 0,
    balance_due: gross - required_lock,
    balance_due_at: null,
    released: 0,
    ledger: [],
    next: "POLICY_VERIFIED",
    history: [{ from: null, to: "PROPOSED", at: at.toISOString(), actor: "desk" }],
  };
}

function move(e: EscrowView, to: EscrowState, actor: string, at: Date, ledger: EscrowLedgerEntry[] = []): EscrowView {
  const next = { ...e, state: to, ledger: [...e.ledger, ...ledger], history: [...e.history, { from: e.state, to, at: at.toISOString(), actor }] };
  return { ...next, next: nextState(next) };
}

export function applyEscrow(e: EscrowView, action: EscrowAction, ctx: { net_days: number; actor: string; at?: Date }): EscrowView {
  const at = ctx.at ?? new Date();
  if (e.state === "SETTLED" || e.state === "CANCELLED") throw new EscrowError("ESCROW_FINAL", `escrow is ${e.state}`);

  switch (action.type) {
    case "VERIFY":
      if (e.state !== "PROPOSED") throw new EscrowError("BAD_TRANSITION", `cannot verify from ${e.state}`);
      if (!action.signature_valid) throw new EscrowError("SIGNATURE_INVALID", "vault signature did not verify");
      return move(e, "POLICY_VERIFIED", ctx.actor, at);

    case "FUND": {
      if (e.state !== "POLICY_VERIFIED") throw new EscrowError("BAD_TRANSITION", `cannot fund from ${e.state}`);
      const outstanding = e.required_lock - e.locked;
      if (action.amount < outstanding) throw new EscrowError("INSUFFICIENT_FUNDS", `lock requires ${outstanding}, got ${action.amount}`);
      if (action.amount > outstanding) throw new EscrowError("OVERFUNDED", `lock requires exactly ${outstanding}`);
      const ledger: EscrowLedgerEntry[] = action.amount > 0 ? [{ type: "LOCK", amount: action.amount, rail: action.rail, at: at.toISOString() }] : [];
      return move({ ...e, locked: e.locked + action.amount }, "FUNDS_LOCKED", ctx.actor, at, ledger);
    }

    case "CONFIRM": {
      if (e.state !== "FUNDS_LOCKED") throw new EscrowError("BAD_TRANSITION", `cannot confirm fulfilment from ${e.state}`);
      const due = e.balance_due > 0 ? new Date(at.getTime() + ctx.net_days * 86_400_000).toISOString() : null;
      return move({ ...e, balance_due_at: due }, fulfilmentState(e.mode), ctx.actor, at);
    }

    case "PAY_BALANCE": {
      if (e.state !== fulfilmentState(e.mode)) throw new EscrowError("BAD_TRANSITION", `balance is payable after fulfilment, not in ${e.state}`);
      if (e.balance_due <= 0) throw new EscrowError("NOTHING_DUE", "no balance due");
      if (action.amount !== e.balance_due) throw new EscrowError("WRONG_AMOUNT", `balance due is ${e.balance_due}`);
      return {
        ...e,
        balance_due: 0,
        released: e.released + action.amount,
        ledger: [...e.ledger, { type: "BALANCE_PAYMENT", amount: action.amount, rail: action.rail, at: at.toISOString() }],
      };
    }

    case "SETTLE": {
      if (e.state !== fulfilmentState(e.mode)) throw new EscrowError("BAD_TRANSITION", `cannot settle from ${e.state}`);
      if (e.balance_due > 0) throw new EscrowError("BALANCE_OUTSTANDING", `invoice balance of ${e.balance_due} is unpaid`);
      const ledger: EscrowLedgerEntry[] = e.locked > 0 ? [{ type: "RELEASE", amount: e.locked, rail: "escrow→seller", at: at.toISOString() }] : [];
      return move({ ...e, released: e.released + e.locked, locked: 0 }, "SETTLED", ctx.actor, at, ledger);
    }

    case "CANCEL": {
      if (e.state === "DELIVERY_CONFIRMED" || e.state === "MILESTONE_ATTESTED") throw new EscrowError("BAD_TRANSITION", "fulfilled escrow cannot be cancelled");
      const ledger: EscrowLedgerEntry[] = e.locked > 0 ? [{ type: "REFUND", amount: e.locked, rail: "escrow→buyer", at: at.toISOString() }] : [];
      const next = move({ ...e, locked: 0 }, "CANCELLED", ctx.actor, at, ledger);
      return { ...next, next: null };
    }
  }
}
