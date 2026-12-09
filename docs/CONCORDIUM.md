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
6. Submission artifacts: demo video (2:55): [CiteFlow demo video](https://youtu.be/7AQCIV_ARNk), CCDExplorer links,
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

- Facilitator (current): OpenTab, `https://pay.useopentab.com/` (keyless,
  verified live 2026-12-06; sponsor pays gas). It requires
  `extra.sellerToken` (`1783`, CiteFlow's CIS-8004 agent id) and a
  `payment-identifier` extension on every payment. Fallback: the
  Concordium-hosted facilitator
  `https://x402-facilitator.testnet.concordium.com/` (requires an
  `X-API-KEY`; no public signup — a key is issued by Concordium). The public
  `x402.org/facilitator` does NOT support Concordium — do not use it. The
  facilitator's sponsor account (`feePayer`) is fetched from its `/supported`
  at runtime, never hardcoded.
- Env: `CONCORDIUM_FACILITATOR_URL` (set to the OpenTab URL; defaults to the
  Concordium-hosted URL), `CONCORDIUM_FACILITATOR_API_KEY` (only for the
  hosted facilitator), `CONCORDIUM_TREASURY_ACCOUNT` (required, no fallback
  — candidate: the user's testnet account, which must be the agentWallet of
  seller token 1783), `CONCORDIUM_SELLER_TOKEN` (default `1783`),
  `CONCORDIUM_RESEARCH_PRICE_CCD` (default `1`), `CONCORDIUM_NETWORK`
  (default testnet CAIP-2). No keys in the repo.
- Price is 1 CCD flat, not a USD peg. The corpus and creator payouts stay on
  Arc testnet in v1; the Concordium rail is the payment rail only, and the
  1 CCD is treasury revenue. There is no automatic CCD refund in v1 (the
  refund machinery is USDC/Arc-only); refund cases get CCD-accurate wording
  and a manual-reconciliation flag.
- Replay guard: `audit_events` event `agent_concordium_payment_used`
  (sender + nonce, then the settlement tx hash); migration
  `supabase/migrations/20261205000000_concordium_payment_replay_guard.sql`
  adds the partial unique indexes. Apply it in Supabase before going live.
- Tests: `test-concordium-x402-smoke.mjs` — 19 assertions, all passing with
  no key, no funds, no Supabase (fail-closed 402 advertising with the
  default hosted facilitator, plus a third boot proving the keyless OpenTab
  facilitator advertises a ccd: entry with sellerToken `1783` and the live
  sponsor as feePayer). `test-concordium-x402-live.mjs` does one real
  1 CCD payment — gated on env, not run yet.
- Still needed from the user: (1) set `CONCORDIUM_FACILITATOR_URL` to the
  OpenTab URL + confirm the treasury account in Vercel, (2) a funded testnet
  payer account for the live test. Then: run the live test, and add the
  Concordium payment option to the Agent Card + re-anchor (new hash).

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

## Hosted MCP + A2A (implemented Dec 5, 2026 — testnet, not yet live-tested)

Other agents can call CiteFlow over the standard protocols instead of
spawning a local stdio server. Full design:
`docs/CONCORDIUM-MCP-A2A-DESIGN.md`; the implementation is
`src/app/api/mcp/route.ts` + `src/app/api/a2a/route.ts` +
`src/lib/a2a/tasks.ts` + `src/lib/agent/research-client.ts` +
`src/lib/agent/research-status.ts`, and the `?async=1` branch in all
three rails of `src/app/api/agent/research/route.ts`.

- MCP: `POST /api/mcp` — Streamable HTTP, stateless
  (`WebStandardStreamableHTTPServerTransport`, `sessionIdGenerator:
  undefined`; a fresh server + transport per request, so it runs on
  Vercel serverless). Tools: `citeflow_research` (ask a question) and
  `citeflow_research_status` (poll a session). `GET` → 405. A client
  that sends `Accept: application/json` only gets a plain JSON
  response; with `text/event-stream` in Accept it gets SSE.
- A2A: `POST /api/a2a` — JSON-RPC 2.0, A2A v1.0 (v0.3 method names
  accepted as aliases). Methods: `SendMessage` (`message/send`),
  `GetTask` (`tasks/get`), `CancelTask` (`tasks/cancel`), `ListTasks`
  (`tasks/list`). Streaming, push notifications and the extended card
  return the spec errors (-32004 / -32003 / -32007). Tasks live in
  `audit_events` (`agent_a2a_task`); a working task resolves against
  its research session on every read, and a completed answer arrives
  as a task artifact with its `verifyUrl`.
- Payment: the agent pays, in two steps, over both transports. First
  call with no payment returns the x402 challenge (MCP: a structured
  non-error result with `paymentRequired: true` + `accepts`; A2A: a
  Task in `TASK_STATE_INPUT_REQUIRED` carrying the challenge). The
  caller pays with any x402 client from its own wallet, then repeats
  the call with the payment payload (MCP: the `payment` argument,
  base64 JSON; A2A: a DataPart `{ x402Payment: "<base64>" }`). A
  rejected payment keeps the A2A task input-required (retryable) and
  is an MCP tool error. The hosted server holds no wallet and pays for
  nobody. Any of the three rails may pay; rail detection is the
  research route's, unchanged.
- Async: research never runs inline in a transport call — it outlives
  a serverless function budget. The research route's `?async=1` mode
  settles the payment, then runs the research in `after()` and returns
  202 `{ status: 'working', sessionId, verifyUrl }`. The caller polls
  (MCP status tool / A2A `GetTask`). A blocking A2A `SendMessage`
  waits up to ~45s for a terminal state, then returns the working task;
  `returnImmediately: true` returns at once. A `CancelTask` marks the
  session `cancelled` and the background completion guard discards its
  output. Sync mode (no `async` flag) is unchanged.
- Auth: none in v1 (public, like the research and verify endpoints).
  No new env vars. `@modelcontextprotocol/sdk@^1.29.0` was already a
  declared root dependency — no `package.json` change was needed.
- The Agent Card is NOT changed in this task: it still claims only the
  x402 research endpoint. The exact card diff (add `supportedInterfaces`
  with the A2A URL, `mcp` + `a2a` to `services`, `a2a` to the skill's
  tags) is prepared in `docs/CONCORDIUM-MCP-A2A-DESIGN.md` §5 — apply
  it only after MCP + A2A are live-tested, then re-anchor (new hash,
  user signs).
- Tests: `test-concordium-mcp-a2a-smoke.mjs` — 18 assertions, no
  payment, no live chain call (MCP initialize/tools/list/challenge/
  garbage-payment/status-error/405; A2A challenge, v0.3 alias,
  retryable garbage payment, -32602/-32001/-32004/-32601/-32700, empty
  ListTasks, 405). First run hit a test-side bug (SSE Accept header)
  and stalled before the A2A checks; fixed in the test, re-run pending.
  Regression: x402 smoke 10/10, anchoring smoke 20/20, `npm ci`,
  `npm run build` 32/32 pages, TypeScript, ESLint — the build checks
  pass; the smoke + regression runs are pending approval.
- Still needed from the user: (1) approval to re-run the smoke test +
  regressions, (2) the OpenTab facilitator URL + treasury account set in
  Vercel (no key needed — blocks any live paid test over any transport),
  (3) push approval for the `concordium` branch.
  Then: live-test MCP + A2A with one real paid call, update the card
  (§5 diff) + re-anchor, and record the demo.
