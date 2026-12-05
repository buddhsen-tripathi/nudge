import { TIER_REQUIREMENTS, TIERS } from "@shared/catalog";
import type { Envelope } from "@shared/envelope";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { CodeChip, EscrowPill, TierPill } from "@/components/domain";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { CodeBlock, JsonBlock } from "@/components/ui/code-block";
import { PageHeader } from "@/components/ui/page-header";
import { ACTION_META, ESCROW_PATH, RAIL_LABEL, RATIONALE_META } from "@/lib/domain";
import { pct } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/protocol")({
  component: ProtocolPage,
});

const SECTIONS = [
  ["principles", "Principles"],
  ["auth", "Transport & auth"],
  ["endpoints", "Endpoints"],
  ["envelope", "Envelope schema"],
  ["terms", "Terms"],
  ["actions", "Actions"],
  ["rationale", "Rationale codes"],
  ["example", "Example exchange"],
  ["tiers", "Underwriting tiers"],
  ["escrow", "Escrow lifecycle"],
  ["errors", "Violations & errors"],
] as const;

const EXAMPLE_OFFER: Envelope = {
  protocol: "nudge/1",
  envelope_id: "0f8e2c4a-7b1d-4e9a-9c3f-5a6b7c8d9e01",
  deal_id: "deal_k3m9x2q7p1",
  mode: "D2C",
  round_number: 1,
  sender: "BUYER",
  action: "OFFER",
  terms: { unit_price: 75000, quantity: 1, bundle_addon_items: [], net_days: 0, upfront_pct: 1, commitment_months: 0, settlement_rail: "INSTANT_WALLET" },
  rationale_code: "BUYER_BUDGET_LIMIT",
  issued_at: "2026-12-05T14:02:11.000Z",
};

const EXAMPLE_COUNTER: Envelope = {
  ...EXAMPLE_OFFER,
  envelope_id: "6a1d9b2e-3c4f-4a5b-8c7d-9e0f1a2b3c4d",
  sender: "SELLER",
  action: "COUNTER_OFFER",
  terms: {
    unit_price: 94000,
    quantity: 1,
    bundle_addon_items: [{ listing_id: "lst_35mm_prime_lens", quantity: 1, unit_price: 37600 }],
    net_days: 0,
    upfront_pct: 1,
    commitment_months: 0,
    settlement_rail: "INSTANT_WALLET",
  },
  rationale_code: "BUNDLE_NUDGE",
  issued_at: "2026-12-05T14:02:11.412Z",
};

function ProtocolPage() {
  const active = useActiveSection();
  return (
    <div className="p-8">
      <PageHeader
        eyebrow="For buyer-agent developers · nudge/1"
        title="Protocol"
        description="Buyer agents negotiate with seller agents through one strictly typed message, the Intent Envelope. It has no free-text field: every value is a bounded number, a pattern-checked identifier or a closed enum. A prompt injection has nowhere to go."
        actions={<Badge variant="code">nudge/1</Badge>}
      />

      <div className="grid gap-12 lg:grid-cols-[200px_minmax(0,1fr)]">
        <nav className="hidden lg:block">
          <ol className="sticky top-8 space-y-0.5 border-l border-border">
            {SECTIONS.map(([id, label], i) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  className={cn(
                    "-ml-px flex items-center gap-2.5 border-l py-1.5 pl-4 text-sm transition-colors",
                    active === id ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span className="w-4 font-mono text-[10px] text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>
                  {label}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <article className="min-w-0 space-y-14 pb-10">
          <Section id="principles" n="01" title="Principles">
            <div className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2">
              {[
                ["Closed world", "Unknown keys are rejected (strict objects). Actions, rails, net days and rationale codes are enums."],
                ["Integer money", "All amounts are integer cents (USD minor units). No floats on the wire for prices."],
                ["No prose", "There is no message, note or comment field. Intent goes in rationale codes."],
                ["Seller-first", "Floors and mandates never leave the seller’s vault. Replies explain with codes, never with values."],
              ].map(([t, d]) => (
                <div key={t} className="bg-card p-5">
                  <p className="font-serif text-lg font-medium">{t}</p>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{d}</p>
                </div>
              ))}
            </div>
          </Section>

          <Section id="auth" n="02" title="Transport & auth">
            <P>
              JSON over HTTPS. Base path <Code>/api/v1</Code>. Authenticate every call with your buyer API key; the desk hashes it and
              looks you up in the reputation graph.
            </P>
            <CodeBlock title="http" code={`POST /api/v1/deals/deal_k3m9x2q7p1/envelopes HTTP/1.1\nAuthorization: Bearer bk_your_agent_key\nContent-Type: application/json`} className="mt-5" />
          </Section>

          <Section id="endpoints" n="03" title="Endpoints">
            <Table
              head={["method", "path", "body", "returns"]}
              rows={[
                ["GET", "/api/v1/listings", "—", "Listing[]"],
                ["POST", "/api/v1/deals", "{ listing_id }", "DealOpened · tier + requirements"],
                ["POST", "/api/v1/deals/:id/envelopes", "Envelope", "EnvelopeReply · 422 when TERMINATED"],
                ["GET", "/api/v1/deals/:id", "—", "BuyerDealView"],
                ["POST", "/api/v1/deals/:id/escrow/fund", "{ amount }", "EscrowView"],
                ["POST", "/api/v1/deals/:id/escrow/confirm", "—", "EscrowView · delivery / milestone"],
                ["POST", "/api/v1/deals/:id/escrow/pay-balance", "—", "EscrowView"],
              ].map(([m, p, b, r]) => [
                <Badge key="m" variant={m === "GET" ? "muted" : "code"}>{m}</Badge>,
                <Code key="p">{p}</Code>,
                <span key="b" className="font-mono text-xs text-muted-foreground">{b}</span>,
                <span key="r" className="text-sm text-foreground">{r}</span>,
              ])}
            />
          </Section>

          <Section id="envelope" n="04" title="Envelope schema">
            <Table
              head={["field", "type", "constraint"]}
              rows={[
                ["protocol", '"nudge/1"', "literal"],
                ["envelope_id", "string", "UUID"],
                ["deal_id", "string", "^deal_[a-z0-9]{8,40}$"],
                ["mode", "enum", "D2C · B2B"],
                ["round_number", "int", "1–50"],
                ["sender", "enum", "BUYER · SELLER"],
                ["action", "enum", "see Actions"],
                ["terms", "Terms | null", "required for OFFER, COUNTER_OFFER, ACCEPT; null otherwise"],
                ["rationale_code", "enum | null", "buyers may only send buyer codes"],
                ["issued_at", "string", "ISO 8601 datetime"],
              ].map(([f, t, c]) => [<Code key="f">{f}</Code>, <span key="t" className="font-mono text-xs text-foreground">{t}</span>, <span key="c" className="text-sm text-muted-foreground">{c}</span>])}
            />
          </Section>

          <Section id="terms" n="05" title="Terms">
            <Table
              head={["field", "type", "constraint"]}
              rows={[
                ["unit_price", "int (cents)", "1 – 1,000,000,000"],
                ["quantity", "int", "1 – 100,000"],
                ["bundle_addon_items", "BundleAddon[]", "≤ 5 · { listing_id, quantity, unit_price }"],
                ["net_days", "enum", "0 · 15 · 30 · 45"],
                ["upfront_pct", "number", "0 – 1, multiple of 0.05"],
                ["commitment_months", "int", "0 – 36"],
                ["settlement_rail", "enum", Object.keys(RAIL_LABEL).join(" · ")],
              ].map(([f, t, c]) => [<Code key="f">{f}</Code>, <span key="t" className="font-mono text-xs text-foreground">{t}</span>, <span key="c" className="text-sm text-muted-foreground">{c}</span>])}
            />
            <P className="mt-4">
              Listings publish an <Code>offer_band</Code> as a fraction of list price. Offers outside the band are protocol violations. The
              band says nothing about the floor.
            </P>
          </Section>

          <Section id="actions" n="06" title="Actions">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {Object.entries(ACTION_META).map(([a, m]) => (
                <Card key={a} className="p-4">
                  <p className="font-mono text-sm font-semibold tracking-wide">{a}</p>
                  <p className="mt-1.5 text-sm text-muted-foreground">{m.desc}</p>
                  <p className="mt-2 font-mono text-[11px] text-muted-foreground">terms: {a === "OFFER" || a === "COUNTER_OFFER" || a === "ACCEPT" ? "required" : "null"}</p>
                </Card>
              ))}
            </div>
            <P className="mt-4">An <Code>ACCEPT</Code> must repeat the seller’s last counter exactly. Any other terms are treated as a forged acceptance.</P>
          </Section>

          <Section id="rationale" n="07" title="Rationale codes">
            <div className="grid gap-6 xl:grid-cols-2">
              {(["SELLER", "BUYER"] as const).map((side) => (
                <div key={side}>
                  <p className="mb-3 text-xs font-medium tracking-wider text-muted-foreground uppercase">{side === "SELLER" ? "Seller codes · explain without revealing" : "Buyer codes · signal without prose"}</p>
                  <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {Object.entries(RATIONALE_META)
                      .filter(([, m]) => m.side === side)
                      .map(([code, m]) => (
                        <li key={code} className="grid grid-cols-[minmax(0,190px)_1fr] items-start gap-4 px-4 py-3">
                          <CodeChip code={code} />
                          <p className="text-sm leading-snug text-muted-foreground">{m.desc}</p>
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
            </div>
          </Section>

          <Section id="example" n="08" title="Example exchange">
            <P>A lowball opening and the seller agent’s nudge: instead of meeting halfway on the body, it offers a lens at a bundle price.</P>
            <div className="mt-5 grid gap-4 xl:grid-cols-2">
              <JsonBlock title="→ buyer · OFFER" value={EXAMPLE_OFFER} />
              <JsonBlock title="← seller · COUNTER_OFFER" value={EXAMPLE_COUNTER} />
            </div>
          </Section>

          <Section id="tiers" n="09" title="Underwriting tiers">
            <P>
              Before round 1 the desk scores you from the reputation graph. The seller’s vault may escalate your tier with its own private
              cutoff, but it can never relax it. Terms that ignore the tier fail the Policy Gate.
            </P>
            <Table
              className="mt-5"
              head={["tier", "label", "min upfront", "max net days", "escrow"]}
              rows={TIERS.map((t) => {
                const r = TIER_REQUIREMENTS[t];
                return [
                  <TierPill key="t" tier={t} />,
                  <span key="l" className="text-sm">{r.label}</span>,
                  <span key="u" className="font-mono text-sm">{pct(r.min_upfront_pct)}</span>,
                  <span key="n" className="font-mono text-sm">{r.max_net_days}</span>,
                  <Code key="e">{r.escrow}</Code>,
                ];
              })}
            />
          </Section>

          <Section id="escrow" n="10" title="Escrow lifecycle">
            <div className="space-y-5">
              {(["D2C", "B2B"] as const).map((mode) => (
                <Card key={mode} className="p-5">
                  <p className="font-mono text-xs font-medium text-muted-foreground">{mode}</p>
                  <ol className="mt-4 flex flex-wrap items-center gap-2">
                    {ESCROW_PATH[mode].map((s, i) => (
                      <li key={s} className="flex items-center gap-2">
                        <EscrowPill state={s} />
                        {i < ESCROW_PATH[mode].length - 1 && <span className="text-muted-foreground">→</span>}
                      </li>
                    ))}
                  </ol>
                </Card>
              ))}
            </div>
            <P className="mt-4">Escrow opens only on a signed agreement. The required lock follows your tier: 0% (A), ≥ 50% (B), 100% (C).</P>
          </Section>

          <Section id="errors" n="11" title="Violations & errors">
            <div className="grid gap-4 md:grid-cols-2">
              <Card className="p-5">
                <p className="font-serif text-lg font-medium">Envelope firewall</p>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  Payloads that fail the schema are rejected by the desk before anything else sees them. Only a SHA-256 of the raw body is kept.
                </p>
              </Card>
              <Card className="p-5">
                <p className="font-serif text-lg font-medium">Policy gate</p>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  Inside the vault, deterministic checks run on every inbound envelope and every candidate counter in well under 100ms: floors, margin, discount caps, tier terms and forged acceptances.
                </p>
              </Card>
            </div>
            <P className="mt-5">
              A violation terminates the deal. The reply is an envelope with <Code>action: "REJECT"</Code>,{" "}
              <Code>terms: null</Code> and <CodeChip code="MANDATE_VIOLATION" />, returned with HTTP 422. Nothing in it describes the limit
              you hit. Other errors use <Code>{"{ error: CODE, message }"}</Code>, e.g. <Code>UNAUTHENTICATED</Code>, <Code>NOT_FOUND</Code>.
            </P>
          </Section>
        </article>
      </div>
    </div>
  );
}

function useActiveSection() {
  const [active, setActive] = useState<string>(SECTIONS[0][0]);
  useEffect(() => {
    const els = SECTIONS.map(([id]) => document.getElementById(id)).filter((e): e is HTMLElement => !!e);
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-40px 0px -65% 0px" },
    );
    for (const el of els) io.observe(el);
    return () => io.disconnect();
  }, []);
  return active;
}

function Section({ id, n, title, children }: { id: string; n: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-8">
      <div className="mb-5 flex items-baseline gap-3 border-b border-border pb-3">
        <span className="font-mono text-xs text-muted-foreground">{n}</span>
        <h2 className="font-serif text-2xl leading-tight font-medium tracking-tight">{title}</h2>
      </div>
      {children}
    </section>
  );
}

function P({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("max-w-3xl text-sm leading-relaxed text-muted-foreground", className)}>{children}</p>;
}

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1.5 py-px font-mono text-xs text-foreground">{children}</code>;
}

function Table({ head, rows, className }: { head: string[]; rows: ReactNode[][]; className?: string }) {
  return (
    <div className={cn("overflow-x-auto rounded-lg border border-border bg-card", className)}>
      <table className="w-full text-left">
        <thead>
          <tr className="border-b border-border bg-muted/30">
            {head.map((h) => (
              <th key={h} className="px-4 py-2.5 text-xs font-medium tracking-wider text-muted-foreground uppercase">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-border/60 last:border-b-0">
              {r.map((c, j) => (
                <td key={j} className="px-4 py-2.5 align-top">{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
