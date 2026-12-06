# Concordium x402 for CiteFlow — Design

Date: 2026-12-05. Status: design only — implementation follows this document.
Scope: ONE research flow (`GET /api/agent/research`) payable over Concordium x402
on **testnet**, alongside the existing Circle/Arc settlement. The Arc rails are not
changed, not replaced, and must keep working exactly as they do today.

## 1. Research findings (verified 2026-12-05)

### 1.1 The package: `@x402/concordium`

- npm: `@x402/concordium`, latest **2.33.0**; repo `x402-foundation/x402`.
- Scheme: `exact`, using **V1 sponsored transactions**. The buyer builds a transfer
  naming the facilitator as sponsor, signs as sender (sponsor slot empty), and sends
  the partially-signed transaction to the resource server. The facilitator verifies
  (9 rules), adds its sponsor signature, submits, and waits for ConcordiumBFT
  finalization (~10s). The client never broadcasts; the facilitator pays the gas.
- Assets: native **CCD** (6 decimals, amounts in microCCD) or PLT tokens by symbol
  (EURR, USDR, …). PLT on testnet requires a manual issuance request to Concordium —
  there is no public faucet for arbitrary PLT. **CCD is the only practical testnet
  asset for this port.**
- Networks: testnet CAIP-2 `ccd:4221332d34e1694168c2a0c0b3fd0f27`,
  gRPC `grpc.testnet.concordium.com:20000`; mainnet `ccd:9dd9ca4d19e9393877d2c44b70f89acb`.
- Version pin: the repo resolves `@x402/core` **2.19.0** (via `@x402/evm` 2.19.0).
  `@x402/concordium@2.19.0` depends on `@x402/core ~2.19.0` — an exact match.
  Use **2.19.0**, not latest (2.33.0 needs core ~2.33.0 and would install a second
  core version).
- Spec (authoritative): `x402-foundation/x402` —
  `specs/schemes/exact/scheme_exact_concordium.md`.
- The server side does **not** need `@x402/concordium` at runtime: verify/settle are
  plain HTTPS POSTs to the facilitator. This is proven by a fellow Trusted Agents
  entrant (see 1.3). The package is added to `package.json` for the test client
  and the canonical constants only.

### 1.2 The facilitator (current: OpenTab, keyless)

- **URL: `https://pay.useopentab.com/`** — community facilitator run by fellow
  Trusted Agents entrant OoJae (OpenTab), live, verified 2026-12-06: `GET
  /supported` returns HTTP 200, x402Version 2, scheme `exact`, network
  `ccd:4221332d34e1694168c2a0c0b3fd0f27`, `extra.feePayer` + `extra.sponsor`
  `3DG5CPMm8SX6yFymJBs8C37ijkenDa3irdVF47pcUZ87KEkXrE`, extensions
  `["payment-identifier"]`. **No API key, no signup.**
- Auth: none. `/supported`, `/verify`, `/settle` take plain JSON POSTs.
- Endpoints (x402 v2, same shape as the hosted facilitator):
  - `GET /supported` → `{ kinds: [{ x402Version: 2, scheme: 'exact',
    network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
    extra: { feePayer: '<sponsor>', sponsor: '<sponsor>', relay: '<relay>',
    bureau: { index: '13064', subindex: '0' } } }], extensions:
    ['payment-identifier'], signers: { 'ccd:*': ['<sponsor>'] } }`
  - `POST /verify` body `{ x402Version: 2, paymentPayload, paymentRequirements }`
    → `{ isValid, payer?, invalidReason? }`
  - `POST /settle` same body → `{ success, transaction?, payer?, errorReason? }`
- **OpenTab policy checks (before the official x402 rules)** — from
  `OoJae/opentab` `services/facilitator/API.md`:
  - `payTo` MUST equal the `agentWallet` of `extra.sellerToken` on CIS-8004.
    Our requirement sets `extra.sellerToken: '1783'` (CiteFlow's registered
    agent id; owner + agentWallet is the user's testnet account
    `318D53C2…`, which is also the treasury account).
  - `extensions['payment-identifier'].info.id` is required, 16–128 chars of
    `[A-Za-z0-9_-]`. The installed `@x402/concordium` 2.19.0 client does NOT
    emit extensions, so the live test client attaches it by hand.
  - Minimum CCD amount 0.05 — our 1 CCD price is fine.
  - The facilitator can only settle the signed transfer to the `payTo` in the
    requirement; it cannot redirect funds. Worst case is refusal/downtime.
- Caveats: single replica, per-account owner budgets, a global cap, and rate
  limits (120 req/min per client). Fine for a testnet demo; not a mainnet
  dependency. If it is down or a budget is hit, the rail fails closed (402).
- **Fallback: the Concordium-hosted facilitator**,
  `https://x402-facilitator.testnet.concordium.com/` — live, verified 2026-12-05
  (returns HTTP 401 `{"success":false,"error":"Unauthorized"}` with no key and
  with a dummy key). Auth: `X-API-KEY` on every call. **There is no public
  self-service signup** — a key is issued by a person at Concordium (the
  fellow entrant's `.env.example` says "Testnet x402 facilitator (from
  Concordium, Piotr)"). Switch back by setting `CONCORDIUM_FACILITATOR_URL`
  to that URL (or unsetting it — it is the code default) and setting
  `CONCORDIUM_FACILITATOR_API_KEY`. The server sends the key header only when
  a key is configured, so the same code serves both facilitators.
- The public `x402.org/facilitator` does **not** support Concordium: its
  `/supported` (checked 2026-12-05) lists eip155:84532, Solana, Algorand,
  Aptos, Stellar, Hedera, XRPL — no `ccd:` network. Do not use it for this rail.
- Alternative if neither facilitator works: self-host a facilitator with
  `@x402/concordium/exact/facilitator` + your own sponsor account funded with
  CCD for gas. Bigger lift, out of scope for this task.

### 1.3 Reference implementation (same hackathon, live)

- `HarshAnand1900/accountable-report-inbox` (Concordium Trusted Agents entry):
  charges 1–2 CCD per report over x402 on testnet, sponsor pays gas, with real
  settled transactions on CCDExplorer.
- Pattern copied: hand-built `PaymentRequirements`, `fetch` to the facilitator with
  `X-API-KEY`, `feePayer` taken from `supported.kinds[0].extra.feePayer` at startup,
  replay guard on the settlement transaction hash, and a known-bug note:
  `x402-foundation/x402#4492` — settle can report failure after the transfer was
  sent, so they re-check the chain. (Our v1 handles that case by returning the tx
  hash for reconciliation instead of silently failing; a gRPC re-check is a
  documented follow-up, not in v1.)

### 1.4 Price

- **1 CCD per research call** (`amount: "1000000"` microCCD), flat testnet price.
- This is NOT a USD peg. There is no CCD/USD price feed in v1, and USDR on testnet
  is not publicly obtainable. 1 CCD is the same order as the other entries' fees
  (1–2 CCD) and keeps the accounting simple: 1 CCD buys $1.00 of research budget
  for creator-payout purposes (see 3.4).
- Mainnet go-live would need a CCD/USD feed or a USDR PLT — out of scope.

## 2. Where the rail plugs in (current code, main d635b69e)

- `src/lib/x402/server.ts` — builds the 402 challenge (`RESEARCH_PAYMENT_ACCEPTS`,
  4 Arc entries) and holds the `x402ResourceServer` + Circle facilitators. The
  Arc treasury addresses have hardcoded fallbacks (`0x4465…` testnet,
  `0x30d2…` mainnet) — **left untouched**: changing them risks the live Arc flow.
  The Concordium treasury config is separate and has **no** fallback (see 4).
- `src/app/api/agent/research/route.ts` — the only route changed:
  - No payment header → 402 with `RESEARCH_PAYMENT_ACCEPTS`.
  - Payment present → rail detection (`isGatewayBatched`), then two rails:
    standard EIP-3009 (verify via `verifyEip3009Payment`, settle via Circle,
    replay guard on the auth nonce in `audit_events`, session create, settle
    BEFORE research, `runResearchAgent`, `PAYMENT-RESPONSE` header) and Circle
    Gateway batched (same shape, facilitator verify/settle).
  - The Concordium rail slots in as a **third branch**, detected first by
    `accepted.network` starting with `ccd:` (before the EIP-3009 branch, which
    would otherwise reject a `ccd:` network as unsupported).
- `src/lib/ai/research-agent.ts` — refunds are USDC/Arc-only (`queueRefund`,
  network `'arc-testnet' | 'arc-mainnet'`) and every refund call is guarded by
  `if (walletAddress)`. Passing `walletAddress = undefined` disables refunds
  cleanly (see 3.4). The corpus is network-isolated (`activeNetworkId` is
  `arc-mainnet` or `arc-testnet`); there is no Concordium corpus in v1.
- `src/lib/payments/treasury.ts` — Arc-only (`authorizePayment` reserves creator
  payouts in USDC). Unchanged.

## 3. The flow (one research call, testnet)

1. **402.** `GET /api/agent/research?q=…` with no payment returns 402. `accepts`
   includes the Concordium requirement **only when the rail is configured**
   (env present AND facilitator reachable — see 3.6). Otherwise the requirement is
   omitted so the endpoint never advertises a rail that cannot settle.
   ```json
   {
     "scheme": "exact",
     "network": "ccd:4221332d34e1694168c2a0c0b3fd0f27",
     "asset": "CCD",
     "amount": "1000000",
     "payTo": "<CONCORDIUM_TREASURY_ACCOUNT>",
     "maxTimeoutSeconds": 600,
     "extra": { "feePayer": "<facilitator sponsor account>" }
   }
   ```
2. **Client pays.** The caller (any x402 Concordium client, e.g. `@x402/concordium`
   `ExactConcordiumScheme` client) builds a V1 sponsored transfer of 1 CCD to
   `payTo`, sponsor = `extra.feePayer`, signs as sender, and retries the request
   with `PAYMENT-SIGNATURE: base64(JSON PaymentPayload)`. The payload shape is
   `{ x402Version: 2, accepted: {…}, payload: { signedTransaction, sender } }`.
   The client needs testnet CCD (faucet) and pays no gas — the facilitator does.
3. **Rail detection.** The route reads `parsedPayment.accepted.network`; a `ccd:`
   prefix routes to the Concordium branch. The client's echoed `accepted` is
   **never trusted** for amount/asset/payTo: the server rebuilds the requirement
   from its own config (same discipline as the Gateway rail).
4. **Verify.** `POST {facilitator}/verify` with `{ x402Version: 2, paymentPayload,
   paymentRequirements }` + `X-API-KEY`. Requires `isValid === true` and a payer.
   The facilitator enforces the 9 spec rules (version, sender, sponsor, recipient,
   exact amount, asset type, expiry, sender signature, payload safety). Payer is
   `signedTransaction.header.sender` (facilitator is source of truth).
5. **Replay guard.** Before settling, check `audit_events` for
   `event_type = 'agent_concordium_payment_used'` with
   `details->>transaction = <settlement tx hash>` — the tx hash is only known
   after settle, so the guard runs in two steps: (a) pre-settle, reject if the
   same sender + account nonce was already used (the signed tx header carries
   both); (b) post-settle, insert the tx hash and reject a repeat (409). The
   facilitator also rejects double-settle because the sender nonce is consumed.
6. **Settle.** `POST {facilitator}/settle`, same body. On success the facilitator
   returns `{ success: true, transaction: '<64-hex hash>', payer }`. The 1 CCD is
   now in the Concordium treasury account. **Settle happens before research**,
   same as the Arc rails: an unsettled authorization never triggers payouts.
   On failure: if a transaction hash came back, return 402 with the hash and an
   explorer link and tell the caller not to pay again (the transfer may have
   landed despite the error — `x402-foundation/x402#4492`); record the hash for
   reconciliation. A gRPC-web on-chain re-check is a follow-up, not in v1.
7. **Research.** Create the `research_sessions` row with
   `network = 'concordium-testnet'`, `budget_usdc = 1.0`, `payer_address` =
   sender account, `funding_transaction_id` = tx hash. Then call
   `runResearchAgent(sessionId, query, 1.0, undefined, undefined, undefined,
   'arc-testnet')`:
   - `walletAddress = undefined` → **all USDC refund attempts are skipped**
     (every refund call is `if (walletAddress)`-guarded). A Concordium base58
     address must never enter the Arc/USDC refund machinery.
   - Working network `'arc-testnet'` → the corpus and creator payouts stay on
     Arc testnet (the only corpus that exists). The Concordium rail is the
     **payment rail only** in v1; the 1 CCD is treasury revenue on Concordium.
   - If the agent reports a refund (`refunded: true`, or zero citations used),
     the route rewrites the user-facing answer: the stock text ("A refund has
     been queued") is wrong for CCD, so it says the 1 CCD refund is pending
     manual reconciliation, and records `concordium.refundPending: true` in the
     stored session result. There is no automatic CCD refund in v1.
8. **Response.** 200 + `PAYMENT-RESPONSE` / `X-PAYMENT-RESPONSE` base64 headers,
   same shape as the Arc rails plus `asset: 'CCD'`:
   `{ success, transaction, network, amount: '1000000', payer, asset: 'CCD' }`.

### 3.6 Fail-closed rules

- The rail is *configured* when `CONCORDIUM_TREASURY_ACCOUNT` is set and valid
  (plus a valid `CONCORDIUM_SELLER_TOKEN`, a sane price and the testnet
  network). The facilitator API key is deliberately not part of "configured":
  a keyless facilitator (OpenTab) verifies without one, and a key-gated one
  that cannot be reached simply keeps the rail off — so a *presented* payment
  gets a 402 ("facilitator unavailable") instead of a misleading 500.
- The rail is *advertised* only when it is configured AND the facilitator's
  `/supported` call succeeds (reachable, right shape — a key-gated facilitator
  without a valid key answers 401 here) — otherwise the Concordium requirement
  is omitted from the 402 and no payment can be verified. The endpoint never
  advertises a rail that cannot settle.
- `feePayer` is fetched from `/supported` at runtime and cached (module-level,
  10-minute TTL, same pattern as `getX402Server`'s cached init). It is never
  hardcoded: the sponsor account belongs to the facilitator and can change.
- The route never trusts client-supplied `payTo` / `amount` / `asset` / `network`.

## 4. Configuration (env vars)

| Variable | Required | Default | Notes |
|---|---|---|---|
| `CONCORDIUM_FACILITATOR_URL` | no | `https://x402-facilitator.testnet.concordium.com/` | Code default is the Concordium-hosted facilitator. **Set to `https://pay.useopentab.com/` for the current (keyless) facilitator.** |
| `CONCORDIUM_FACILITATOR_API_KEY` | no | — (none) | Only for the Concordium-hosted facilitator. Not needed for OpenTab; sent as `X-API-KEY` only when set. No public signup exists — a key is issued by Concordium. |
| `CONCORDIUM_TREASURY_ACCOUNT` | **yes** | — (none) | **User to confirm.** Candidate: his testnet account `318D53C2iF9ycmzK3QuTBZUjPw8hBLMYdRwAhBQXjiqipPGJV7`. Must be the agentWallet of the seller token (OpenTab enforces this). Never a hardcoded fallback. |
| `CONCORDIUM_SELLER_TOKEN` | no | `1783` | CiteFlow's CIS-8004 agent token id. Digits only; any other value makes the rail unconfigured. |
| `CONCORDIUM_RESEARCH_PRICE_CCD` | no | `1` | Flat CCD price per call. |
| `CONCORDIUM_NETWORK` | no | `ccd:4221332d34e1694168c2a0c0b3fd0f27` | Testnet only. Mainnet is out of scope. |

No private keys, seed phrases, or facilitator keys are stored in the repo, in
code, or in any test file. The test client reads the payer key from env only.

## 5. Files to change (implementation)

- `src/lib/x402/concordium.ts` (new): facilitator client (`verify`, `settle`,
  `supported` + cached `feePayer`), requirement builder, config loader that fails
  closed. No `@x402/concordium` import needed here (plain `fetch`).
- `src/lib/x402/server.ts`: add `getConcordiumRequirement()` /
  `CONCORDIUM_RESEARCH_ACCEPTS` (built only when configured; `payTo` from env,
  no fallback) and include it in `RESEARCH_PAYMENT_ACCEPTS` when available.
  Arc entries untouched.
- `src/app/api/agent/research/route.ts`: Concordium branch before the EIP-3009
  branch (detection, verify, replay guard, session create, settle-before-research,
  `runResearchAgent` with `walletAddress = undefined`, CCD-accurate refund text,
  `PAYMENT-RESPONSE` header). Shared session/audit helpers stay as they are.
- `package.json` + `package-lock.json`: add `@x402/concordium@2.19.0` (matches
  `@x402/core` 2.19.0) for the test client.
- `test-concordium-x402-smoke.mjs` (new, repo root, manual-script pattern):
  boots `next start` and checks the 402 shape, the fail-closed paths, and the
  facilitator 401 handling. A `live` mode (gated by env) does a full paid call
  once a facilitator key + funded payer key exist — it does not run here.
- `docs/CONCORDIUM.md`: add the x402 section (facilitator, env vars, price,
  how to test, what is still manual).

## 6. Testing (no live payment in this task)

Smoke test asserts, without Supabase, without funds:
1. No-payment GET → 402; `accepts` contains the 4 Arc entries and **no**
   Concordium entry (fail-closed advertising: the default Concordium-hosted
   facilitator 401s without a key).
2. `CONCORDIUM_TREASURY_ACCOUNT` unset → same as (1).
3. Garbage `PAYMENT-SIGNATURE` → 402, no crash.
4. Well-formed Concordium-shaped payload → route detects the `ccd:` rail,
   the facilitator is unreachable without a key, returns 402 with a clear
   facilitator error (proves URL + wiring).
5. Facilitator pointed at OpenTab (keyless) → 402 **does** list a Concordium
   entry whose `extra` has `sellerToken '1783'` and `feePayer` equal to
   OpenTab's sponsor from its live `/supported`; `payTo` is the treasury
   account and `amount` is `1000000`. Same boot, garbage Concordium-shaped
   payload → 402 (not 500).
6. `npm ci`, `npm run build`, TypeScript pass with exact counts reported.
The positive path (a real 1 CCD payment settles and research runs) can only
be verified once the user confirms the treasury account, sets
`CONCORDIUM_FACILITATOR_URL=https://pay.useopentab.com/` in Vercel, and a
funded testnet payer account exists. That live test is a separate, user-gated
step (`test-concordium-x402-live.mjs`).

**Correction (verified 2026-12-05 during implementation): the public testnet
node DOES speak native gRPC.** `ConcordiumGRPCNodeClient` from
`@concordium/web-sdk` v12 reached `grpc.testnet.concordium.com:20000` from this
VM and returned the user's account (nonce 3, ~19,951 CCD). The earlier
"gRPC-web only" conclusion (from the concordium-client failures) was wrong —
those failures were client/network specific. This means the `@x402/concordium`
client scheme's nonce fetch works, and the live test client can run from here
once the facilitator key exists.

## 8. Implementation results (2026-12-05, verified in scratch copy)

- `npm ci`: exit 0, 616 packages.
- `npx tsc --noEmit`: exit 0, zero errors.
- `npm run build`: exit 0, 29/29 pages.
- `npx eslint` on the three changed TS files: exit 0.
- Smoke test `test-concordium-x402-smoke.mjs`: **10 passed, 0 failed** (two
  server boots; no key, no funds, no real Supabase). The live script
  `test-concordium-x402-live.mjs` refuses to run without env (exit 2) — no
  payment was made anywhere in this task.
- Two bugs found and fixed during testing: (1) the rail config initially
  required the facilitator key, so a presented payment got a 500 instead of a
  402 — split into configured (treasury present) vs verifiable (key present);
  (2) the smoke test left stale `next-server` processes behind (killing the
  `npx` wrapper does not kill the server) — now uses a per-run port and kills
  the whole process group.
- Files changed vs main d635b69e: modified `package.json`,
  `src/app/api/agent/research/route.ts`, `src/lib/x402/server.ts`,
  `docs/CONCORDIUM.md`; new `src/lib/x402/concordium.ts`,
  `supabase/migrations/20261205000000_concordium_payment_replay_guard.sql`,
  `docs/CONCORDIUM-X402-DESIGN.md`, `test-concordium-x402-smoke.mjs`,
  `test-concordium-x402-live.mjs`. Nothing pushed; change set lives in the
  scratch copy only.

### 8.1 OpenTab facilitator switch (2026-12-06, verified in scratch copy)

- OoJae (fellow Trusted Agents entrant) offered his keyless facilitator,
  `https://pay.useopentab.com/`, in the hackathon Discord; the user approved
  wiring it up. Its `/supported` was verified live (200, exact, testnet,
  sponsor pays gas, `payment-identifier` extension).
- `src/lib/x402/concordium.ts`: the no-key gates in `getConcordiumFeePayer`
  and `callFacilitator` dropped (the `X-API-KEY` header is sent only when a
  key is configured); `extra.sellerToken` added to the requirement, from env
  `CONCORDIUM_SELLER_TOKEN` (default `'1783'`, digits-only or the rail is
  unconfigured). The facilitator URL was already env-driven, so switching
  facilitators needs no code change beyond this.
- `test-concordium-x402-live.mjs`: no longer requires
  `CONCORDIUM_FACILITATOR_API_KEY` (warns only when the configured facilitator
  is Concordium-hosted and no key is set); asserts the served requirement's
  `extra.sellerToken`; attaches the payment-identifier extension by hand
  (`pay_` + 32 hex chars) because `@x402/concordium` 2.19.0
  `createPaymentPayload` has no extension support (verified in the installed
  package source).
- `test-concordium-x402-smoke.mjs`: **19 passed, 0 failed** (three server
  boots — the original 10 assertions unchanged, plus Boot 3: OpenTab keyless
  advertises a ccd: entry with sellerToken `1783` and feePayer matching
  OpenTab's live `/supported` sponsor, and a garbage Concordium payload gets
  a 402, not a 500). No payment made. Verification counts for this change
  set: `npm ci` exit 0, `tsc --noEmit` exit 0, eslint exit 0 on both changed
  TS files, `npm run build` exit 0 (32/32 pages), anchoring smoke 20/20,
  MCP+A2A smoke 18/18, live script refuses without env (exit 2).

## 7. Open items / follow-ups (not in v1)

- Treasury account confirmation + `CONCORDIUM_FACILITATOR_URL` set to OpenTab
  in Vercel (Production + Preview) — user to do after the push. Blocks the
  live test. (The Concordium facilitator key is no longer a blocker: OpenTab
  needs no key.)
- Automatic CCD refunds (unspent / no-source / audit-rejected) — manual in v1.
- On-chain re-check after a `finalization_failed` settle (gRPC-web via
  `@concordium/web-sdk`, as the fellow entrant does) — follow-up.
- CCD/USD pricing for mainnet, and a USDR PLT option — go-live work, not testnet.
- Card `services` update: the Agent Card currently lists only the Arc x402
  endpoint. Once the Concordium rail is live-tested, add the Concordium payment
  option to the card and re-anchor (new hash).
