import type { Envelope, Terms } from "@shared/envelope";
import { ActionLabel, CodeChip } from "@/components/domain";
import { Hash } from "@/components/ui/hash";
import { RAIL_LABEL } from "@/lib/domain";
import { clock, pct, usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import { grossOf } from "./util";

export type TitleLookup = (listingId: string) => string;

/** A typed Intent Envelope: header (sender, action, time), terms, envelope id. */
export function EnvelopePacket({ env, side, titleOf, tone }: { env: Envelope; side: "BUYER" | "SELLER"; titleOf: TitleLookup; tone?: "error" | "positive" }) {
  const buyer = side === "BUYER";
  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border bg-card",
        tone === "error" ? "border-red-300 dark:border-red-500/40" : tone === "positive" ? "border-emerald-300 dark:border-emerald-500/40" : "border-border",
      )}
    >
      <div className={cn("flex items-center gap-2 border-b border-border bg-muted/40 px-3.5 py-2", !buyer && "flex-row-reverse")}>
        <span className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">{buyer ? "Buyer agent" : "Seller agent"}</span>
        <ActionLabel action={env.action} />
        <span className={cn("font-mono text-[11px] text-muted-foreground", buyer ? "ml-auto" : "mr-auto")}>{clock(env.issued_at)}</span>
      </div>
      <div className="px-3.5 py-3">
        {env.terms ? <TermsBody terms={env.terms} titleOf={titleOf} align={buyer ? "left" : "right"} /> : <p className="text-xs text-muted-foreground italic">No terms carried</p>}
        {(env.rationale_code || env.valid_until) && (
          <div className={cn("mt-3 flex items-center gap-2", buyer ? "justify-start" : "flex-row-reverse justify-start")}>
            {env.rationale_code && <CodeChip code={env.rationale_code} />}
            {env.valid_until && <span className="text-[11px] text-muted-foreground">valid until {shortDate(env.valid_until)}</span>}
          </div>
        )}
      </div>
      <div className={cn("flex items-center gap-2 border-t border-border px-3.5 py-1.5", !buyer && "flex-row-reverse")}>
        <span className="font-mono text-[10px] text-muted-foreground">{env.protocol}</span>
        <Hash value={env.envelope_id} head={8} tail={0} label="envelope_id" className="text-[11px]" />
      </div>
    </div>
  );
}

export function TermsBody({ terms, titleOf, align = "left", compact }: { terms: Terms; titleOf: TitleLookup; align?: "left" | "right"; compact?: boolean }) {
  const right = align === "right";
  return (
    <div className={cn(right && "text-right")}>
      <div className={cn("flex items-baseline gap-2", right && "flex-row-reverse")}>
        <span className={cn("font-mono font-semibold tracking-tight tabular-nums", compact ? "text-base" : "text-lg")}>{usd(terms.unit_price)}</span>
        <span className="font-mono text-xs text-muted-foreground">× {terms.quantity.toLocaleString("en-US")}</span>
        <span className={cn("font-mono text-[11px] text-muted-foreground tabular-nums", right ? "mr-auto" : "ml-auto")}>Σ {usd(grossOf(terms))}</span>
      </div>
      {terms.bundle_addon_items.length > 0 && (
        <ul className="mt-2 space-y-1">
          {terms.bundle_addon_items.map((a) => (
            <li key={a.listing_id} className={cn("flex items-baseline gap-2 text-xs", right && "flex-row-reverse")}>
              <span className="font-mono text-muted-foreground">+</span>
              <span className="truncate text-foreground">{titleOf(a.listing_id)}</span>
              <span className={cn("shrink-0 font-mono text-muted-foreground tabular-nums", right ? "mr-auto" : "ml-auto")}>
                {a.quantity > 1 ? `${a.quantity} × ` : ""}
                {usd(a.unit_price)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <dl className={cn("mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px]", right && "justify-end")}>
        <Term k="Net" v={terms.net_days === 0 ? "0" : `${terms.net_days}d`} />
        <Term k="Upfront" v={pct(terms.upfront_pct)} />
        <Term k="Commit" v={terms.commitment_months ? `${terms.commitment_months}mo` : "—"} />
        <Term k="Rail" v={RAIL_LABEL[terms.settlement_rail]} />
        {terms.price_adjustment && (
          <Term
            k="Index"
            v={`${terms.price_adjustment.index_id.replace(/^idx_/, "")} ${pct(terms.price_adjustment.pass_through_pct)} ±${pct(terms.price_adjustment.band_pct, 1)}`}
          />
        )}
      </dl>
    </div>
  );
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function Term({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline gap-1">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="font-mono text-foreground">{v}</dd>
    </div>
  );
}
