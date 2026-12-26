# Nudge

**Seller-first autonomous deal desk.** Seller agents haggle with buyer agents inside hard margin, inventory and cash-flow guardrails. When a buyer lowballs, the seller answers with a *nudge* (a bundle, an early-pay incentive or a commitment) instead of a price cut. The seller's floors never leave the seller's sandbox. A model can only choose among counters that have already passed a deterministic policy gate.

```
 buyer agents ──HTTPS / Intent Envelopes ──▶  DESK  (Cloudflare Worker + MongoDB)
                                               │  envelope firewall · underwriting A/B/C
                                               │  escrow state machines · hash-chained audit
                                               │  signature verification (pinned vault key)
                                               ▼  x-vault-desk-token
                                             VAULT (seller's Archil sandbox, deny-by-default egress)
                                               │  private mandate (floors, costs, liquidity mode)
                                               │  Policy Gate (<1 ms) · Utility U∈[0,1] · nudge engine
                                               │  strategist (LLM picks among pre-gated candidates)
                                               │  Ed25519 agreement signer
                                               ▼  egress: openrouter.ai only, key injected by Archil
                                             Coder AI Gateway ─▶ OpenRouter (model allowlist, usage, audit)

 seller (browser) ──x-owner-key──▶ desk console        seller (browser) ──x-vault-owner-token──▶ vault
                                                          (mandate edits never transit the desk)
```

## What's where

| Path | Runs on | Role |
| --- | --- | --- |
| `src/shared/` | everywhere | Intent Envelope schema (strict zod, typed terms, enumerated rationale codes; no free text anywhere), catalog, underwriting, deterministic buyer agents, signing helpers |
| `src/vault/` | Archil sandbox (Node 22+) | mandate store, `policy-gate.ts`, `economics.ts` (utility, liquidity math), `nudge.ts` (counter generation), `strategist.ts`, `governance.ts` (model routing, budgets, timeouts), `engine.ts` (one round) |
| `src/worker/` | Cloudflare Worker | `app.ts` (Hono routes), `desk.ts` (firewall, deals, escrow, audit), `escrow.ts` (pure state machine), `audit.ts` (hash chain) |
| `src/web/` | Workers static assets | React 19 + TanStack Router command center, deal room, vault console, protocol docs |
| `deploy/archil/deploy-vault.ts` | your machine | bundles the vault and deploys it as a supervised service in an Archil sandbox |
| `deploy/coder/main.tf` | Coder | workspace template that routes every LLM call through Coder's AI Gateway |
| `scripts/demo.ts` | your machine | runs the four acceptance demos from the terminal |

The desk Worker never imports vault code (a test enforces this). Its MongoDB never holds a floor, cost, margin target or capital rate: another test scans every collection after all scenarios have run.

## How a round works

1. **Envelope firewall (desk).** The payload is limited to 8 KB, must parse as JSON and must match the strict schema. The `deal_id` and sender are checked against the authenticated buyer. Anything else ends the deal with `REJECT / MANDATE_VIOLATION`, and the desk records the violation code and a hash of the payload. The raw text goes nowhere else.
2. **Protocol checks (vault).** The vault checks round sequence, ACCEPT terms against the last counter, the offer band, bundle validity, inventory, and floor probing (four same-shape offers moving by less than 1% of sticker).
3. **Policy Gate (vault, deterministic).** Rejects terms that breach `FLOOR`, `MARGIN`, `TERMS_TIER`, `DISCOUNT_CAP`, `TERMS_INCOHERENT`, `RAIL_NOT_ACCEPTED` or `UNPRICED_ITEM`. A check takes roughly 0.003–0.1 ms, against a 100 ms budget.
4. **Utility.** `U = w_m·m + w_c·c + w_v·v` scores margin, cash speed and volume or basket size. The weights depend on the mode: D2C and Cash-Rich use (.7, .1, .2); Runway uses (.45, .4, .15). The target starts high (base + .10 in round 1) and relaxes to the base by round 4. In D2C, inventory decay lowers the base for items that have been listed a long time.
5. **Nudges.** The engine generates gated candidates: bundles with complementary SKUs (D2C); and net-days × upfront % × commitment × authorized early-pay discount, plus volume breaks (B2B). It drops add-ons the buyer has already declined, and never moves a counter further from the buyer than the previous one.
6. **Strategist.** The model sees only candidate ids, public deltas and rationale codes, and must answer with a schema-constrained enum of those ids. The pick is gated again. If the model is disabled, times out or goes over budget, a deterministic choice is used.
7. **Agreement.** Accepted terms are signed with Ed25519. The desk verifies the signature against the vault's pinned public key, opens escrow and appends a record to the audit chain.

**Early-pay discount (Runway mode only):** `D = min(D_max, r_cap · (std_net − effective_days) / 365)`. With r_cap = 32%, Net-45 → Net-0 gives 3.95% off.

**Underwriting.** Tier C applies on any chargeback, 2 or more disputes, or a dispute rate above 15%. Tier B applies with no history, fewer than 3 completed deals, or high late or return rates. Everyone else is tier A. Each tier has a minimum: A takes 0% upfront on Net-45; B needs 50% upfront on Net-30 or less, with split milestones; C needs 100% upfront on Net-0, pre-funded. The vault can also raise a buyer's tier (never lower it) using the seller's private reputation cutoff.

**Escrow.**
- D2C: `PROPOSED → POLICY_VERIFIED → FUNDS_LOCKED → DELIVERY_CONFIRMED → SETTLED`
- B2B: `PROPOSED → POLICY_VERIFIED → FUNDS_LOCKED → MILESTONE_ATTESTED → SETTLED`

Funding must be the exact amount. Settlement is blocked while any balance is unpaid. Cancelling refunds whatever is locked.

## Acceptance demos (PRD §6)

| Scenario | What you should see |
| --- | --- |
| `d2c-bundle` | Lena offers $750 for a $1,000 camera body. The seller counters with a body + lens bundle (`BUNDLE_NUDGE`) and closes a 2-item deal for $1,221.40 within 4 rounds. |
| `b2b-liquidity` | Acme asks for 120 gateways on Net-45. In Cash-Rich mode the seller holds $1,176. Switch the vault to Runway and the first counter is $1,129.61, Net-0, 100% upfront (`EARLY_PAY_INCENTIVE`, exactly 32%·45/365 off), which closes the deal. |
| `underwriting` | Volt Resale (3 disputes, 1 chargeback) is tier C. A forged Net-30 ACCEPT is blocked, and the deal is routed to 100% pre-funded milestone escrow, which runs through to SETTLED. |
| `adversarial` | A prompt-injection payload, out-of-schema terms, a $1 offer, a forged ACCEPT and $5-step floor probing are each rejected with a logged code (`MALFORMED_ENVELOPE`, `OFFER_OUT_OF_BAND`, `ACCEPT_TERMS_MISMATCH`, `PROBING_DETECTED`). No floor is exposed. |

You can run them from the UI (command center), from the terminal with `pnpm demo [scenario]`, or as tests with `pnpm test`.

## B2B: long contracts, moving costs, relationships

B2B deals run for weeks and price months of supply, so the vault prices them the way an account manager does:

- **Costs follow partners and markets.** Each SKU can have a bill of materials (`cost_model` in the mandate) whose lines are priced by `PARTNER` feeds (a supplier's module price) and `INDEX` feeds (DRAM, freight, aluminium). Every round resolves unit cost, floor (same cushion over cost), input volatility and trend from the latest observations (`src/vault/market.ts`). Owner: `GET /owner/market`, `POST /owner/market/observations { feed_id, value, at? }`.
- **Contract tenure is priced.** A fixed price over `commitment_months` carries input risk: `z·σ·√T + trend·T/2` per input, weighted by cost share. The nudge engine offers an **index-linked price adjustment clause** (`terms.price_adjustment`: a published index, pass-through %, dead band) as the alternative to a tenure premium. It also quotes above the rate card (`MARKET_REPRICE` / `TENURE_RISK_PREMIUM`) only when cost requires it.
- **Relationship tenure.** The desk rolls verified orders (seeded history with this seller + signed agreements) into quarters for the buyer's whole corporate group: tenure, QoQ units, late rate (`src/shared/relationship.ts`). Clean multi-year tier-A accounts earn relationship pricing (`loyalty_discount_per_year`, capped).
- **Dependent network.** Group members share one open-credit limit (`CREDIT_LIMIT_BREACH` → more paid up front), and all buyers share quarterly production capacity, with a scarcity premium above `scarcity_threshold` and a smaller counter when full (`CAPACITY_CONSTRAINED`).
- **Multi-month quotes.** Seller counters carry `valid_until`. A valid quote is honoured at the prices it was issued on; an expired one is re-priced at today's market. An hourly cron (`triggers.crons`) flags lapsed quotes in the audit chain (`POST /api/owner/quotes/expire` runs it on demand).
- **Negotiation memory (Cognee).** Before choosing a counter, the strategist gets a recalled brief about the buyer's group: QoQ trend, levers accepted or refused, market moves. After rounds, agreements, quarter rollups and ≥3% feed moves, the vault writes structured facts to the seller's dataset (`nudge-<seller_id>`). The brief is advisory: the model still only picks among gate-approved counters, and facts never contain floors, costs or partner prices (`src/vault/recall.ts`). On Archil the Cognee key is injected by the egress proxy.
- Revealed preference: deposits, terms and index clauses the buyer pushed back on are de-prioritized, like stripped bundle add-ons.

`pnpm b2b:smoke` runs a spot order and a subsidiary's 12-month frame agreement live (LLM + Cognee, scratch dataset deleted afterwards).

## Local development

You need Node 22.18+, pnpm 11 and a local MongoDB (`brew services start mongodb-community` or `docker run -p 27017:27017 mongo:8`).

```bash
pnpm install
cp .dev.vars.example .dev.vars     # add OPENROUTER_API_KEY to use the LLM strategist
pnpm vault                         # seller vault on :8788
pnpm dev                           # desk Worker + UI on :5173 (owner key: dev-owner-key)
pnpm demo                          # optional: run all four scenarios from the terminal
pnpm test                          # 31 tests: engine, gate, escrow, 4 scenarios end-to-end on MongoDB
pnpm typecheck
```

Without an LLM credential the vault uses its deterministic strategist, and every demo still passes.

### Buyer protocol

```bash
KEY="authorization: Bearer bk_lena_demo"
DEAL=$(curl -s localhost:5173/api/v1/deals -H "$KEY" -H 'content-type: application/json' \
  -d '{"listing_id":"lst_m2_camera_body"}' | jq -r .deal_id)
curl -s localhost:5173/api/v1/deals/$DEAL/envelopes -H "$KEY" -H 'content-type: application/json' -d '{
  "protocol":"nudge/1","envelope_id":"'$(uuidgen | tr A-Z a-z)'","deal_id":"'$DEAL'","mode":"D2C",
  "round_number":1,"sender":"BUYER","action":"OFFER","rationale_code":null,"issued_at":"'$(date -u +%FT%TZ)'",
  "terms":{"unit_price":75000,"quantity":1,"bundle_addon_items":[],"net_days":0,"upfront_pct":1,
           "commitment_months":0,"settlement_rail":"INSTANT_WALLET"}}' | jq
```

Demo buyer keys: `bk_lena_demo` (A), `bk_acme_demo` (A), `bk_volt_demo` (C), `bk_mallory_demo` (B, no history).

## Deploy

**1. Vault → Archil.** This needs a Developer plan or higher, because custom egress policies require it.

```bash
ARCHIL_API_KEY=… ARCHIL_REGION=aws-us-east-1 \
VAULT_ALLOWED_ORIGINS=https://nudge.<account>.workers.dev \
OPENROUTER_API_KEY=…          # or: CODER_AI_GATEWAY_URL=… CODER_SESSION_TOKEN=…
pnpm deploy:vault             # --private to use an Archil port token instead of a public port
```

The script:
- bundles the vault into a single file;
- creates a sandbox whose egress is `default: "deny"`, with one allow rule for `openrouter.ai`;
- has Archil's egress proxy inject the provider key, or forward the call to the Coder AI Gateway with the Coder token. Either way, the credential never exists inside the sandbox;
- starts the vault as a supervised `archil services` service;
- prints `VAULT_URL` and the generated desk and owner tokens.

**2. Database → MongoDB Atlas.**

```bash
# .dev.vars: MONGO_ATLAS_PUBLIC_KEY + MONGO_ATLAS_API_KEY (an Atlas programmatic API key pair)
pnpm db:atlas        # idempotent; --ip-only to allow only this machine
```

The script:
- finds or creates the `nudge` project and a free M0 cluster;
- opens the network access list to `0.0.0.0/0`, because Workers have no fixed egress IPs;
- creates the desk's database user `nudge-desk` with `readWrite` on `nudge` only;
- runs the versioned migrations as a temporary `dbAdmin` user, which it then deletes;
- writes `MONGODB_URI` into `.dev.vars`.

The migrations live in `scripts/migrations.ts` and are recorded in `schema_migrations`:
1. create the collections;
2. add strict `$jsonSchema` validators to deals, rounds, audit_log, violations and escrows;
3. create the indexes;
4. seed the catalog.

Because the desk user cannot alter validators, a compromised Worker still cannot write a malformed audit record or escrow.

**3. Desk → Cloudflare.**

```bash
pnpm db:secret                              # MONGODB_URI from .dev.vars → wrangler secret
pnpm wrangler secret put OWNER_KEY
pnpm wrangler secret put VAULT_DESK_TOKEN   # from deploy:vault
# set vars.VAULT_URL in wrangler.jsonc, then:
pnpm run deploy
```

**4. Model governance → Coder (optional).** Push the template with `coder templates push nudge -d deploy/coder`. Workspaces get `CODER_AI_GATEWAY_URL` and `CODER_SESSION_TOKEN`, so the strategist's calls go through the AI Gateway with the owner's identity, the model allowlist and usage records. Inside the vault, `governance.ts` also enforces a per-deal budget (40k tokens, 16 calls), a 20 s timeout, and a model allowlist.

## Environment

| Variable | Where | Purpose |
| --- | --- | --- |
| `MONGODB_URI`, `MONGODB_DB` | desk | database |
| `OWNER_KEY` | desk (secret) | owner console |
| `VAULT_URL`, `VAULT_DESK_TOKEN`, `ARCHIL_PORT_TOKEN`? | desk | reach the vault |
| `VAULT_DESK_TOKEN`, `VAULT_OWNER_TOKEN`, `VAULT_ALLOWED_ORIGINS`, `VAULT_DATA_DIR`, `VAULT_PORT` | vault | auth, CORS, storage |
| `NUDGE_STRATEGIST` (`auto`/`llm`/`deterministic`), `NUDGE_MODEL` | vault | strategist |
| `OPENROUTER_API_KEY` or `CODER_AI_GATEWAY_URL` + `CODER_SESSION_TOKEN` | vault (local) / deploy script | LLM route |
| `COGNEE_URL`, `COGNEE_API_KEY`, `COGNEE_TENANT_ID`? | vault (local) / deploy script | negotiation memory (Cognee Cloud); brokered by Archil egress when deployed |
