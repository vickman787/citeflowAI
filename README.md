# CiteFlow AI

> **The research agent that pays its sources.**
> Ask a question. Get a grounded, cited answer. The creators behind it get paid: in USDC, automatically, the moment the citation happens.

CiteFlow AI is a Web3 native artificial intelligence research agent built to solve a fundamental problem: content creators are rarely compensated when an agent scrapes and synthesizes their work. A researcher locks a budget, the agent grounds its answer only in registered, verified sources, and every source it actually cites gets paid on the spot: no subscriptions, no ad revenue splits, no invoices.

CiteFlow AI is payable by humans through the web terminal, and by autonomous agents directly over HTTP via the [x402 payment protocol](https://x402.org), OKX Agentic Wallet, a direct Gateway SDK integration, or the bundled [MCP server](mcp-server/README.md): so Claude, Codex, Antigravity, or any x402 aware client can pay for and run a research session with no CiteFlow AI login or API key. Circle Agent Wallet support on Arc Mainnet is currently paused for public use while its Gateway refund/reconciliation path is hardened.

![Next.js](https://img.shields.io/badge/Next.js-16-black?style=flat&logo=next.js)
![Supabase](https://img.shields.io/badge/Supabase-Database-3ECF8E?style=flat&logo=supabase)
![Circle](https://img.shields.io/badge/Circle-Web3_Services-2B88D8?style=flat)
![x402](https://img.shields.io/badge/x402-Agent_Payments-orange?style=flat)
![Arc Mainnet](https://img.shields.io/badge/Network-Arc_Mainnet_5042-C6FF4D?style=flat&labelColor=0B0D09)

**Live Production:** [citeflowai.xyz](https://citeflowai.xyz)

***

## How the money moves

1. **Budget escrow:** The researcher connects a Circle User Controlled Wallet and locks an upfront prompt budget (e.g. $1.00 USDC): one signature, no recurring subscription.
2. **Metered citation payments:** The agent evaluates registered, ownership verified sources against the query. Every source it actually cites gets paid: the rest cost nothing.
3. **Platform fee:** A small percentage of each citation payment covers LLM inference and infrastructure.
4. **Refund of unspent budget:** Unspent funds are queued for an idempotent transfer; the UI reports them as paid only after on-chain confirmation.
5. **Agent native payment (x402):** The same research endpoint is callable by any autonomous agent over HTTP: the agent pays via the x402 protocol (settled through Circle Gateway on Arc Mainnet), the research runs, and unspent budget is refunded the same way.

## Core Features

* **Arc Mainnet settlement:** All USDC micropayments settle on Arc Mainnet (chain ID 5042) with sub second finality.
* **Creator ownership verification (hard gate):** Before anyone can register a source, they must prove control of it: domain, X, Medium, Substack, or Arc House. Enforced at the database level so no one can register someone else work and intercept their payments.
* **Invisible Web2 to Web3 auth (Circle + Supabase):** Email plus PIN onboarding via Circle User Controlled Wallets, no seed phrase. The backend maps the Circle Wallet identity into a Supabase auth session so research history and payouts persist across devices.
* **RAG via embeddings:** Registered sources are embedded and retrieved by relevance (`src/lib/ai/embeddings.ts`), not keyword match, so citation and payment are tied to what actually grounded the answer.
* **Strict grounding gate:** If no registered sources match the query, the agent refuses to synthesize an answer and queues the unused budget for refund.
* **Multi model LLM fallback:** Uses OpenAI first when `OPENAI_API_KEY` is configured, then falls back to Gemini and OpenRouter if a provider is unavailable.
* **Live ledger:** A terminal themed dashboard showing real time budgets, citations, and payouts as they settle on chain.
* **x402 agent endpoint and agent integrations:** `/api/agent/research` is a spec compliant, agent payable HTTP 402 endpoint. Call it with OKX Agentic Wallet, the direct Gateway SDK, or the `citeflow_research` tool from the bundled [MCP server](mcp-server/README.md).
  * Circle Agent Wallet is paused for public Arc Mainnet use. If testing it internally or on testnet, calls must include `refundAddress=<agent-wallet-sca>` in the endpoint URL, using the same SCA passed to `circle services pay --address`. Circle signs Gateway payments with a backing EOA, but CiteFlow AI refunds unspent budget only to the user-controlled Agent Wallet SCA.

## Concordium Integration

Concordium is CiteFlow AI's trust and verification layer: agent identity, 1 CCD payments, and anchored, publicly verifiable research records. Registry and anchoring run on Concordium testnet; USDC settlement to creators still happens on Arc.

* **Trusted agent registry + badge:** CiteFlow AI is registered in the CIS-8004 Agent Registry on Concordium testnet (registry `<12802, 0>`, agent token `1783`, badge token `JyP9YYmdQng9y1zgQERtG`), with a machine-readable Agent Card and a "Verified by Concordium" badge. See [docs/CONCORDIUM.md](docs/CONCORDIUM.md).
* **x402 in CCD:** the same `/api/agent/research` endpoint accepts **1 CCD per call** through the keyless OpenTab facilitator (sponsor pays gas, no key needed). Live proof: [the demo's sponsored 1 CCD payment](https://ccdexplorer.io/testnet/transaction/cfdae6dbb8cf71e875064a1e0481644727cf86ef5aba6f4b9d92dfe0dc40aea9). See [docs/CONCORDIUM-X402-DESIGN.md](docs/CONCORDIUM-X402-DESIGN.md).
* **Anchoring:** every research record is hashed and anchored on Concordium with `registerData`. See [docs/CONCORDIUM-ANCHORING-DESIGN.md](docs/CONCORDIUM-ANCHORING-DESIGN.md).
* **Public verify:** anyone can check a record with no login at `GET /api/agent/research/verify?session=<uuid>` — try the [demo record](https://citeflowai.xyz/api/agent/research/verify?session=3fc2cdd4-922c-466b-bae6-4c3a8c400418), where all six checks pass: anchored, payments confirmed, source ownership current.
* **MCP + A2A:** hosted MCP and A2A run on Concordium too. See [docs/CONCORDIUM-MCP-A2A-DESIGN.md](docs/CONCORDIUM-MCP-A2A-DESIGN.md).
* **Demo video (v2, Dec 9, 2026, 2:56):** [CiteFlow: The Research Agent That Pays Its Sources](https://youtu.be/wsQCzEg9loM) — a live research run, the 1 CCD payment, the anchor on the Concordium testnet explorer, and the verify page giving three honest verdicts. To try it yourself, switch to Arc Testnet with the top-right network switcher before signing in; the demo sources live on testnet.
* **Latest updates (Dec 9, 2026):** the public verify page now returns an explicit ownership verdict, `ownership_status` (`current` | `revoked` | `unknown`) with `ownership_reason`, and payouts stay blocked while a cited source reads revoked or unknown. Verify records also carry `refundTxHash` and `settlementCheckedAt` for paid refunds, so anyone can confirm the refund on chain with no login. Dashboard research now queues a Concordium anchor after the answer, and the daily disburse run retries deferred anchors. Proven live on throwaway sessions: deleting a source reads revoked, deleting the underlying post reads unknown.

## Primitives for builders (open source)

* **`src/lib/ai/research-agent.ts`**: the LLM orchestration loop: evaluates source relevance, decides what to cite, and drives the payment ledger.
* **`src/lib/ai/embeddings.ts`**: embedding generation and similarity retrieval over registered sources.
* **`src/lib/payments/circle-api.ts` / `src/lib/payments/treasury.ts`**: Circle Wallets integration and the pay per prompt escrow and refund logic. USDC token ID is resolved live from the treasury wallet balance on Arc Mainnet.
* **`src/lib/x402/server.ts` / `src/lib/x402/next-adapter.ts`**: the x402 resource server (via `@x402/core` plus `@circle-fin/x402-batching`) and its Next.js route adapter, backing the agent payable research endpoint.
* **`src/lib/verification/`**: domain and social ownership verification used to gate source registration.
* **`src/context/NetworkContext.tsx`**: network context providing Arc Mainnet production configuration across the application.
* **`mcp-server/`**: standalone MCP server exposing CiteFlow AI research as a tool any MCP client can call.

***

## Getting Started

### Prerequisites
* Node.js (v18+)
* A Supabase project
* A Circle Web3 Services account (User Controlled and Developer Controlled Wallets)

### Environment Variables
Create `.env.local` and fill in your keys. Keep all secret values out of version control:

```bash
# Supabase
NEXT_PUBLIC_SUPABASE_URL=your_supabase_url
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_anon_key
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key

# AI Providers
GEMINI_API_KEY=your_gemini_key
OPENAI_API_KEY=your_openai_key
OPENROUTER_API_KEY=your_openrouter_key
# Optional: defaults to gpt-4o-mini
OPENAI_RESEARCH_MODEL=gpt-4o-mini

# Circle Web3 Infrastructure (Arc Mainnet Production)
CIRCLE_API_KEY_MAINNET=your_circle_mainnet_key
NEXT_PUBLIC_CIRCLE_APP_ID_MAINNET=your_circle_mainnet_app_id
CIRCLE_WALLET_ID_MAINNET=your_mainnet_treasury_wallet_id
AGENT_TREASURY_ADDRESS_MAINNET=your_mainnet_treasury_address
RAW_ENTITY_SECRET_MAINNET=your_mainnet_entity_secret
CRON_SECRET=a_long_random_secret_for_the_disbursement_scheduler

# Concordium (Trusted Agents — testnet)
CONCORDIUM_NETWORK=ccd:4221332d34e1694168c2a0c0b3fd0f27
CONCORDIUM_GRPC_URL=grpc.testnet.concordium.com:20000
CONCORDIUM_FACILITATOR_URL=https://pay.useopentab.com/
# Optional: only for the Concordium-hosted facilitator; not needed for keyless OpenTab
CONCORDIUM_FACILITATOR_API_KEY=
CONCORDIUM_TREASURY_ACCOUNT=your_concordium_treasury_account
CONCORDIUM_SELLER_TOKEN=1783
CONCORDIUM_RESEARCH_PRICE_CCD=1
CONCORDIUM_ANCHOR_ENABLED=true
CONCORDIUM_ANCHOR_ACCOUNT=your_concordium_anchor_account
CONCORDIUM_ANCHOR_PRIVATE_KEY=your_concordium_anchor_private_key
```

`CRON_SECRET` is required: `/api/treasury/disburse` fails closed without it. Configure a second AI provider if you want fallback when OpenAI is unavailable. Concordium vars are all testnet: the facilitator URL defaults to the Concordium-hosted facilitator, set it to the OpenTab URL for keyless payments; anchoring is on by default and needs CONCORDIUM_ANCHOR_ACCOUNT and CONCORDIUM_ANCHOR_PRIVATE_KEY.

### Mainnet safety rollout

1. Back up the Supabase database. Review and apply `supabase/migrations/20260930000000_payment_and_network_integrity.sql` **before** deploying this application version. The migration preserves existing testnet rows while adding network-specific source/identity uniqueness, payment/refund claims, and restrictive payment-table policies. Check for duplicate settlement authorization IDs and refund session IDs first; the new unique indexes will reject duplicates rather than silently delete them.
2. Configure distinct mainnet/testnet Circle API keys, app IDs, treasury wallet IDs, and entity secrets. Configure `CRON_SECRET` and the scheduled disbursement job.
3. Verify testnet dashboard sources, a fresh mainnet registration, a confirmed creator payout, and a refund using small test amounts before enabling general mainnet use. Circle submission IDs are not on-chain transaction hashes; submitted payments may need later reconciliation.
4. Review `processing` or `failed` rows in `payment_settlements` and `pending_refunds` before retrying manually. The app intentionally does not issue a second transfer when the first submission is uncertain.

CiteFlow AI operates in production on Arc Mainnet (Chain ID 5042). All citation micropayments and agent transactions settle directly on chain in live USDC.

To generate an Arc Mainnet treasury wallet and register your entity secret:

```bash
node scripts/setup-mainnet-treasury.mjs
```

### Installation

1. Clone the repository and install dependencies:
```bash
git clone https://github.com/vickman787/citeflowAI.git
cd citeflowAI
npm install
```

2. Run the development server:
```bash
npm run dev
```

3. Open [http://localhost:3000](http://localhost:3000) with your browser to see the live app.

For agent integrations, see the [web documentation](src/app/docs/page.tsx) and [MCP server guide](mcp-server/README.md). The [Circle Agent Wallet guide](CIRCLE_AGENT_WALLET_X402.md) is retained for testnet and internal mainnet testing while public Arc Mainnet use is paused.

## License
MIT License
