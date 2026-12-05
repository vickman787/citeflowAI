# CiteFlow on Concordium — Trusted Agents Hackathon

Branch: `concordium` — the Concordium port of CiteFlow AI.
`main` stays production on Arc exactly as it is. Nothing on this branch
touches production until after judging.

## What CiteFlow is

The research agent that pays its sources. A researcher locks a budget
(e.g. $1 USDC) in escrow; the agent answers only from registered,
ownership-verified sources; every source it actually cites gets paid in
USDC on the spot; unspent budget is refunded. Live at
https://citeflowai.xyz, settling on Arc Mainnet via Circle Gateway, with
an x402 agent endpoint (`/api/agent/research`) and a bundled MCP server.

## What this branch adds (Encode Club x Concordium, submissions close Dec 9, 2026 23:59 UTC)

1. Concordium identity + **Verified by Concordium** badge (a verified human
   stands behind the agent).
2. Agent Registry entry (CIS-8004) + Agent Card, URL and hash pinned.
3. Concordium x402 (`@x402/concordium`) alongside the Circle/Arc
   settlement, with sponsored transactions.
4. Accountability anchoring of citation/payment records on Concordium
   (`registerData`, EU AI Act Art. 12 record keeping).
5. Hosted MCP server + A2A endpoint serving the Agent Card.
6. Submission artifacts: demo video (<=3 min), CCDExplorer links,
   go-live plan.

## Base state (verified Dec 5, 2026)

- Install (`npm ci`) and build (`next build`) clean, zero errors,
  TypeScript passes, 29/29 pages generated. No repair needed.
- No automated test suite exists; the port adds a smoke test for the
  research endpoint.
- Runtime needs Supabase + one LLM key + Circle keys; all 19 env vars are
  already set in Vercel for preview and production, so branch previews
  boot against the existing `citeflow` Supabase project.
- Key files for the port: `src/lib/x402/server.ts` (x402 resource server),
  `mcp-server/index.mjs` (stdio MCP server), `src/lib/payments/treasury.ts`
  (escrow / settle / refund ledger).

## Rules for this branch

- Never touch the Ikenga repo or anything Celo; that entry is judged
  separately (winners announced Dec 11).
- Never push to `main` from this branch until after judging.
- The Concordium escrow pieces are new code; the Arc/Circle settlement
  stays intact beside them.

## Concordium x402 (implemented Dec 5, 2026 — testnet, not yet live-tested)

`GET /api/agent/research` accepts a third payment rail alongside the two Arc
rails: Concordium x402 `exact`, 1 CCD per call, sponsored gas. Full design:
`docs/CONCORDIUM-X402-DESIGN.md`; the implementation is
`src/lib/x402/concordium.ts` + the Concordium branch in
`src/app/api/agent/research/route.ts`.

- Facilitator: `https://x402-facilitator.testnet.concordium.com/` (Concordium-hosted,
  verified live; requires an `X-API-KEY`). The public `x402.org/facilitator`
  does NOT support Concordium — do not use it. The facilitator's sponsor
  account (`feePayer`) is fetched from its `/supported` at runtime, never
  hardcoded.
- Env: `CONCORDIUM_FACILITATOR_URL` (defaults to the URL above),
  `CONCORDIUM_FACILITATOR_API_KEY` (required for any live payment — **the user
  must obtain this from Concordium; no public signup exists**),
  `CONCORDIUM_TREASURY_ACCOUNT` (required, no fallback — candidate: the
  user's testnet account), `CONCORDIUM_RESEARCH_PRICE_CCD` (default `1`),
  `CONCORDIUM_NETWORK` (default testnet CAIP-2). No keys in the repo.
- Price is 1 CCD flat, not a USD peg. The corpus and creator payouts stay on
  Arc testnet in v1; the Concordium rail is the payment rail only, and the
  1 CCD is treasury revenue. There is no automatic CCD refund in v1 (the
  refund machinery is USDC/Arc-only); refund cases get CCD-accurate wording
  and a manual-reconciliation flag.
- Replay guard: `audit_events` event `agent_concordium_payment_used`
  (sender + nonce, then the settlement tx hash); migration
  `supabase/migrations/20261205000000_concordium_payment_replay_guard.sql`
  adds the partial unique indexes. Apply it in Supabase before going live.
- Tests: `test-concordium-x402-smoke.mjs` — 10 assertions, all passing with
  no key, no funds, no Supabase (fail-closed 402 advertising, rail detection,
  facilitator 401 handling). `test-concordium-x402-live.mjs` does one real
  1 CCD payment — gated on env, not run yet.
- Still needed from the user: (1) the facilitator API key, (2) confirmation
  of the treasury account, (3) a funded testnet payer account for the live
  test. Then: run the live test, and add the Concordium payment option to the
  Agent Card + re-anchor (new hash).

## Accountability anchoring (implemented Dec 5, 2026 — testnet, not yet live-tested)

Every completed research answer leaves a checkable on-chain trail: after
the response is sent, the session's record is hashed and anchored with one
`registerData` transaction on Concordium testnet (EU AI Act Art. 12 shape).
Full design: `docs/CONCORDIUM-ANCHORING-DESIGN.md`; the implementation is
`src/lib/concordium/record.ts` + `src/lib/concordium/anchoring.ts`, the
`after()` hook in `src/app/api/agent/research/route.ts` (all three rails),
and `GET /api/agent/research/verify?session=<uuid>`.

- What is anchored: SHA-256 of a canonical record (session, query, payment
  rail/payer/tx, every cited source with price + payout tx + grounding
  score, hash of the served answer, outcome/refund state) — never the full
  answer text or source content. The chain carries `CF1:<session-uuid>:
  <sha256hex>` (105 bytes; `DataBlob` caps a registerData at 256 bytes).
  One anchor per session (per-call, not batched — measured cost is ~6
  testnet CCD, so batching would save almost nothing).
- Cost (measured live, Dec 5): 568 NRG per anchor ≈ 6.12 testnet CCD at
  current testnet chain parameters (~0.01 CCD worth of energy on mainnet).
  The anchor account's balance funds ~3,261 anchors at that rate.
- Signing: a dedicated testnet anchor account. The user creates it in the
  Concordium Wallet app, funds it from the in-app faucet, and puts its
  64-hex private key in Vercel as `CONCORDIUM_ANCHOR_PRIVATE_KEY` via the
  secure env flow. Never the user's main identity-linked account, never in
  the repo. No facilitator key is involved.
- Env: `CONCORDIUM_ANCHOR_ACCOUNT` (required, 50-char base58),
  `CONCORDIUM_ANCHOR_PRIVATE_KEY` (required, server-only),
  `CONCORDIUM_GRPC_URL` (default `grpc.testnet.concordium.com:20000`),
  `CONCORDIUM_ANCHOR_ENABLED` (default `true`; `false` disables anchoring).
- Failure semantics: anchoring runs in `after()`, after the response — it
  never delays or breaks the answer (fail-open). Every failure is recorded
  in `audit_events` (`agent_concordium_anchor`, status `failed`) and
  surfaced by the verify endpoint (fail-visible). One anchor per session,
  enforced by the partial unique index in
  `supabase/migrations/20261205010000_concordium_anchor_guard.sql` — apply
  it in Supabase before going live.
- Verification (public, no key): `GET /api/agent/research/verify?session=
  <uuid>` rebuilds the record, recomputes the hash, reads the anchor tx
  back from the node (`getBlockItemStatus`, `dataRegistered.data`), and
  returns named checks + a verdict (`anchored` / `not_anchored` /
  `anchor_failed` / `mismatch` / `verification_unavailable`). Every
  research response carries a `verifyUrl` for its session.
- Build note: `@concordium/web-sdk` and `@grpc/grpc-js` are direct
  dependencies, and `next.config.ts` lists them under
  `serverExternalPackages` — Turbopack cannot bundle the Node gRPC client
  for the server build. `credentials` must come from the top-level
  `@grpc/grpc-js`; the copy nested under the web-sdk fails the transport's
  instanceof check.
- Tests: `test-concordium-anchoring-smoke.mjs` — 20 assertions, all passing
  (verify 400/404 paths, 402 unchanged, record determinism, payload
  round-trip, 568 NRG cost). `test-concordium-anchor-live.ts` submits one
  real anchor and verifies the bytes on chain — gated on env, run with
  `npx -y tsx@4.20.6`, not run yet. The node read path was proven live
  against the user's real setAgentURI tx (found + finalized, correctly
  identified as not a registerData tx).
- Still needed from the user: (1) create the dedicated anchor account +
  supply its key, (2) apply the anchor-guard migration, (3) push approval.
  Then: run the live anchor test, and add anchoring (+ the Concordium
  payment option, once live-tested) to the Agent Card + re-anchor.
