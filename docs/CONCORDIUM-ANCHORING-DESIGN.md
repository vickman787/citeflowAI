# Accountability anchoring for CiteFlow — Design

Date: 2026-12-05. Status: design — implementation follows this document.
Scope: anchor every completed research answer's record on Concordium testnet so
anyone can check it against the chain (EU AI Act Art. 12 shape: automatic,
tamper-evident logging of what the agent did, which sources it used, what it
paid, and what came out). Applies to ALL THREE payment rails (Arc EIP-3009,
Arc Gateway, Concordium x402) — anchoring is rail-agnostic. The Arc settlement
and the x402 rail are not changed by this work.

## 1. Research findings (verified 2026-12-05)

### 1.1 registerData mechanics (`@concordium/web-sdk` 12.1.0)

- Docs (official, JS SDK v12): https://docs.concordium.com/concordium-node-sdk-js/12.0.0/pages/transactions.html
  ("Create a Register data transaction").
- Construction (verified against the installed package):
  ```ts
  import { Transaction, DataBlob, AccountAddress, SequenceNumber } from '@concordium/web-sdk';
  import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
  import { credentials } from '@grpc/grpc-js';
  const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
  const tx = Transaction.registerData({ data: new DataBlob(bytes) })
    .addMetadata({ sender, nonce })
    .build();
  const signed = await Transaction.signAndFinalize(tx, signer); // signer = buildBasicAccountSigner(hexKey)
  const hash = await client.sendTransaction(signed);
  const status = await client.waitForTransactionFinalization(hash);
  ```
- **`DataBlob enforces byte length <= 256`** (SDK type doc, verified in
  `node_modules/@concordium/web-sdk/lib/esm/types/DataBlob.d.ts`). A full
  record does NOT fit on chain. We anchor a **hash + locator**, never the
  record itself. The full record stays in Supabase; the chain holds the
  tamper-evident fingerprint.
- Read-back: `client.getBlockItemStatus(txHash)` returns the finalized summary;
  for a registerData tx it is `DataRegisteredSummary` with
  `dataRegistered: DataRegisteredEvent { tag, data: HexString }` — the exact
  bytes that were registered. Verification = fetch the tx from the node,
  extract `dataRegistered.data`, compare with the expected anchor bytes.
  No key is needed for reads. Explorer link for humans:
  `https://testnet.ccdexplorer.io/transaction/<hash>`.
- Energy: `Transaction.getEnergyCost(tx)` computes the total (execution +
  signature + size). No separate estimation call is needed.
- Node client gotcha (found by the probe): `credentials` must come from the
  **top-level** `@grpc/grpc-js` (`import { credentials } from '@grpc/grpc-js'`),
  NOT the copy re-exported from `@concordium/web-sdk/nodejs`. The SDK's nested
  copy fails the transport's instanceof check
  ("Channel credentials must be a ChannelCredentials object"). Both
  `@concordium/web-sdk` and `@grpc/grpc-js` become direct dependencies.

### 1.2 Measured cost (probe `probe-cost.mjs`, read-only, 2026-12-05)

Anchor payload `CF1:<uuid>:<64-hex sha256>` = **105 bytes**.
`Transaction.getEnergyCost` for that payload: **568 NRG**.
Chain parameters (live, testnet): `euroPerEnergy = 1/50000`,
`microGTUPerEuro = 11915660663503040000/22128621441` (≈ 538,496,000).
Cost: 568 × (1/50000) EUR × 538,496,000 microCCD/EUR
= **6,117,050 microCCD ≈ 6.12 testnet CCD per anchor**.
The testnet rate makes CCD nearly worthless in the chain parameters, so the
same 568 NRG would be ~0.01 CCD on mainnet. The user's testnet account holds
19,951.67 CCD → **~3,261 anchors** at current parameters. Cost is a non-issue
for the hackathon; batching would save almost nothing in absolute terms.

### 1.3 What the record is (read from the actual code)

- `research_sessions`: id, user_id, query, budget_usdc, status
  (`active`/`completed`/`refund_pending`/`failed`/`funding_pending`), network
  (`arc-mainnet` | `arc-testnet` | `concordium-testnet`), payer_address,
  funding_transaction_id, `result` JSONB, created_at.
- `result` JSONB (stored by the route after `runResearchAgent`): `{ answer,
  citationsUsed: [{id, title, url, ...}], purchasedSources: [{id, title, url,
  paymentStatus, receipt: {transactionId, txHash}}], refunded?, refundReason?,
  concordium?: {...} }`. The answer text itself is in `result.answer`.
- `citation_decisions`: session_id, source_id, contribution_score, accepted,
  reasoning. Two rows per cited source: the relevance evaluation, then the
  grounding-audit row whose reasoning starts with `[Grounding Verified: X.XX]`
  or `[Grounding Rejected: X.XX]`. The grounding score is parsed from there.
- Creator payouts: `authorizePayment` + `settleCreatorLicense` → payout tx
  hash in `result.purchasedSources[].receipt.txHash` (Arc tx hash).
- Researcher payment: `funding_transaction_id` (Arc EIP-3009/Gateway tx hash,
  or Concordium CCD settlement tx hash on the Concordium rail).
- `audit_events`: id, event_type, details JSONB, created_at — the established
  durable-log pattern in this codebase (replay guards use it).

## 2. What gets anchored

### 2.1 The canonical record (hash input)

SHA-256 over the UTF-8 bytes of a stable-stringified JSON object (recursive
key sort, fixed field set — no timestamps with sub-second jitter, no free
text beyond the query). Fields:

```json
{
  "v": 1,
  "kind": "citeflow-research-record",
  "sessionId": "<uuid>",
  "query": "<the research question>",
  "createdAt": "<session created_at, ISO>",
  "network": "concordium-testnet" | "arc-testnet" | "arc-mainnet",
  "payment": {
    "rail": "concordium-x402" | "arc-eip3009" | "arc-gateway",
    "payer": "<payer address>",
    "amount": "<budget as decimal string>",
    "currency": "CCD" | "USDC",
    "txHash": "<funding_transaction_id>"
  },
  "citations": [
    {
      "sourceId": "<uuid>",
      "url": "<source url>",
      "title": "<source title>",
      "priceUsdc": "<decimal string>",
      "payoutTxHash": "<Arc tx hash or null>",
      "payoutStatus": "<confirmed|submitted|free|...>",
      "groundingScore": 0.92
    }
  ],
  "answerSha256": "<hex SHA-256 of the exact answer text that was served>",
  "status": "completed" | "refund_pending",
  "refunded": false,
  "refundReason": null | "grounding_audit_rejected" | ...,
  "refundTxHash": "<on-chain refund tx hash, only when a refund was confirmed paid>",
  "settlementCheckedAt": "<ISO timestamp when the refund was confirmed paid, only when a refund was confirmed paid>"
}
```

`refundTxHash` and `settlementCheckedAt` are optional and omitted
entirely when no refund was confirmed paid, so records without a refund
hash exactly as before — including records already anchored on chain.
`settlementCheckedAt` is read from the stored refund row (the time
`reconcileRefund` marked it paid), never generated at build time, so the
record stays deterministic and re-verifiable.

Deliberately NOT on chain and NOT in the hash input: the full answer text
(only its hash — privacy + size), source chunk content, LLM reasoning.
Anyone with the record from the verify endpoint can recompute the hash
offline; anyone with only the chain bytes can confirm the record's
fingerprint matches.

### 2.2 The anchor payload (max 256 bytes, actual 105)

```
CF1:<session-uuid>:<sha256hex of the canonical record>
```

`CF1` is a version tag so the format can evolve. The session UUID is the
locator: from the chain bytes alone, a verifier knows which record to fetch
and check. The 64-hex hash is the fingerprint.

### 2.3 Per-call vs batched — per-call

**Recommendation: one registerData tx per research session.**
- Cost is ~6 testnet CCD (measured); batching would save ~5 CCD per record
  and cost a queue, delayed anchoring, and a Merkle/batch-manifest design.
- Per-call is 1:1 verifiable with no infrastructure: session ↔ anchor tx,
  immediately after the answer, no waiting window in which records sit
  unanchored.
- Volume is low (each research call is already a paid $1/1-CCD transaction);
  the anchor account's ~19,951 CCD funds ~3,261 anchors.
- Batching (e.g. an hourly Merkle root) is the documented follow-up if
  volume ever grows. The `CF1` version tag leaves room for a `CF2` batch
  format later.

## 3. The flow

1. Research completes on any rail; the route stores `{status, result}` on the
   session row (unchanged behaviour) and returns the answer.
2. **After the response** (`after()` from `next/server`, stable in Next 16),
   the anchor runs: `queueResearchAnchor(sessionId)`.
   - Load session + `citation_decisions` + source rows; build the canonical
     record; SHA-256 it; build the `CF1:…` payload.
   - Idempotency: check `audit_events` for
     `event_type = 'agent_concordium_anchor'` with
     `details->>'sessionId' = <id>`; if a row exists (any status), skip.
     A partial unique index on `(details->>'sessionId')` for that event type
     is the atomic backstop (same pattern as the x402 replay guard).
   - Submit: fetch next nonce, build + sign + send registerData, wait for
     finalization (timeout ~60s).
   - On success: insert the `agent_concordium_anchor` audit row
     `{sessionId, recordHash, transaction, blockHash, energyCost, status:
     'confirmed'}` and mirror `{anchor: {transaction, recordHash,
     blockHash, energyCost, explorer}}` into `research_sessions.result.anchor`
     (one uniform shape on every rail, so the verify endpoint and any reader
     of the session find it without a second table lookup; the verify
     endpoint resolves the block height from the node at check time).
   - On failure: insert the audit row with `status: 'failed'` + error, log
     it. The research answer is already delivered; nothing is retried inline
     (a later re-anchor pass can pick up `failed` rows — documented
     follow-up, not in v1).
3. **Verification** — `GET /api/agent/research/verify?session=<uuid>` (new,
   public, no key):
   - 400 if `session` is missing/invalid; 404 if the session does not exist.
   - Rebuild the canonical record from Supabase, recompute the hash and the
     expected anchor payload.
   - Look up the anchor row; if none → `{anchored: false, status:
     'not_anchored', recordHash, ...}` (200 — a real answer to a real
     question, not an error).
   - If a tx hash exists → `getBlockItemStatus(txHash)` from the node:
     extract `dataRegistered.data`, compare bytes with the expected payload.
     Return the full verdict: `{sessionId, recordHash, anchorTransaction,
     anchorBlock, chainData, matches, anchoredAt, explorerUrl, record}` plus
     a named `checks` object (session_found, record_built, anchor_recorded,
     tx_finalized, data_matches) in the style of the badge check.
   - If the node cannot be reached → 200 with `status:
     'verification_unavailable'` and the reason (fail-visible, not a crash).
   - Ownership is re-read live at check time, not from the anchored
     snapshot, and reported explicitly: top-level `ownership_status`
     (`'current'` | `'revoked'` | `'unknown'`) and `ownership_reason`,
     plus `ownershipCheckedAt`. `checks.ownership_status_current` is kept
     as a boolean-or-null for backward compatibility (true = current,
     false = revoked, null = unknown). Revoked and unknown both fail
     closed for payment, but they are different states: revoked means the
     ownership proof is gone (the source stops being paid until it
     re-registers); unknown means the proof could not be read at check
     time (the payout is held for retry and the source is not marked
     revoked).
   - Freshness: the verify endpoint re-reads ownership on every call, so
     a response you just fetched is fresh. Consumers reading a *cached*
     response should treat it as stale if `ownershipCheckedAt` is more
     than 5 minutes old and re-fetch. The payout path always re-checks
     live at payout time and never trusts a cached check.
4. The research response on every rail gains a `verifyUrl` field
   (`/api/agent/research/verify?session=<id>`) so any caller can check the
   anchor without knowing the internals.

### 3.1 Failure semantics — fail-open answer, fail-visible anchor

- Anchoring **never blocks or fails the research answer**: it runs in
  `after()`, after the response is sent. If the anchor account is
  unconfigured, the node is down, or the tx fails, the answer is unaffected.
- Every failure is **visible**: an `agent_concordium_anchor` audit row with
  `status: 'failed'` + the error, a `console.error`, and the verify endpoint
  reports `not_anchored` / `verification_unavailable`. Nothing fails
  silently.
- A session whose result was never stored (500 paths, evaluation aborts)
  is NOT anchored — the rule is simple: a stored result is anchored.

## 4. Signing — who holds the key

**Recommended: a dedicated testnet anchor account.**
- The user creates a fresh account in the Concordium Wallet app (testnet;
  identity already verified, so this takes ~2 minutes), requests testnet CCD
  from the in-app faucet, exports the account key, and puts the 64-hex
  Ed25519 private key into Vercel as `CONCORDIUM_ANCHOR_PRIVATE_KEY` via the
  secure env flow. The server signs with `buildBasicAccountSigner(key)`.
- Why dedicated, not the user's main testnet account: the main account is
  identity-linked and owns the registry entry; its key should never live on
  a server. The anchor key is testnet-only and low-value — compromise lets
  someone spend testnet CCD and write junk anchors, nothing else.
- Alternatives (not recommended): the facilitator cannot sign anchors (it
  only handles x402 payments); browser-extension signing per anchor does not
  scale and blocks automation; a VPS anchor service has the same key problem
  on a different host.

### Nonce safety

Anchor submissions are serialized with an in-process promise-chain mutex and
retried on nonce errors (fresh nonce → rebuild → re-sign, up to 3 attempts).
Concurrent serverless instances can still race; the retry handles it in
practice at demo volume. A durable Supabase-backed anchor queue is the
follow-up if volume grows.

## 5. Configuration (env vars)

| Variable | Required | Default | Notes |
|---|---|---|---|
| `CONCORDIUM_ANCHOR_ACCOUNT` | yes | — (none) | Anchor account address (50-char base58). User to create. |
| `CONCORDIUM_ANCHOR_PRIVATE_KEY` | yes | — (none) | 64-hex Ed25519 private key, server-only, via secure env flow. Never in repo/code/tests. |
| `CONCORDIUM_GRPC_URL` | no | `grpc.testnet.concordium.com:20000` | Testnet node host:port. |
| `CONCORDIUM_ANCHOR_ENABLED` | no | `true` | Set `false` to disable anchoring without removing keys. |

No facilitator key is needed for anchoring — it is fully independent of the
x402 rail and its (still pending) API key.

## 6. Files to change (implementation)

- `src/lib/concordium/record.ts` (new, pure — no `@/` imports, only
  `node:crypto`): canonical record builder (from a session row + decisions +
  source rows + stored result), stable stringify, SHA-256, anchor payload
  encode/decode.
- `src/lib/concordium/anchoring.ts` (new): config loader (fail-closed),
  node client factory, `submitAnchor` (nonce retry + mutex),
  `verifyAnchorOnChain`, `anchorSessionResult` orchestration (load → build
  → idempotency check → submit → wait → audit row + result mirror),
  `queueResearchAnchor` (`after()` wrapper).
- `src/app/api/agent/research/route.ts`: call `queueResearchAnchor(sessionId)`
  after the result is stored, in all three rails; add `verifyUrl` to the
  three success responses. No other behaviour change.
- `src/app/api/agent/research/verify/route.ts` (new): the public verify
  endpoint (Section 3, step 3).
- `supabase/migrations/20261205010000_concordium_anchor_guard.sql` (new):
  partial unique index on `audit_events` for anchor rows
  (`(details->>'sessionId')` where `event_type = 'agent_concordium_anchor'`).
- `package.json` + `package-lock.json`: add `@concordium/web-sdk@^12.1.0`
  and `@grpc/grpc-js@^1.9.16` as direct dependencies (both are transitive
  today; the code imports them directly).
- `test-concordium-anchoring-smoke.mjs` (new, repo root, manual-script
  pattern): boots `next start` and checks the verify endpoint (400/404
  paths, no crash without Supabase), the 402 challenge unchanged, and the
  pure functions (record determinism, payload round-trip, energy cost)
  by compiling `record.ts` with the repo's TypeScript to a temp dir and
  requiring it. No key, no funds, no live chain writes.
- `test-concordium-anchor-live.mjs` (new): gated live script — refuses
  without env (exit 2). Builds a canonical record for a synthetic session,
  submits a real registerData anchor on testnet, waits for finalization,
  reads it back, verifies the bytes, prints tx hash + explorer link + cost.
  Only runs once the user creates the anchor account and supplies its key.
- `docs/CONCORDIUM.md`: anchoring section (how it works, env vars, cost,
  how to verify, what is still manual).

## 7. Testing (no live anchor in this task)

Smoke test asserts, without an anchor key, without funds:
1. `GET /api/agent/research/verify` with no `session` → 400 JSON.
2. `verify?session=<random uuid>` → no crash; 404 if Supabase is reachable,
   5xx JSON if it is not (fail-visible either way).
3. Research 402 challenge unchanged (Arc entries; no Concordium entry
   without a facilitator key).
4. Pure functions: same input → same record hash; any field change → a
   different hash; anchor payload round-trips; payload is 105 bytes;
   `getEnergyCost` for the payload is 568 NRG.
5. `npm ci`, `npm run build`, TypeScript pass with exact counts reported.
The positive path (a real anchor lands, the verify endpoint returns
`matches: true`) can only run once the user creates the anchor account and
supplies `CONCORDIUM_ANCHOR_ACCOUNT` + `CONCORDIUM_ANCHOR_PRIVATE_KEY`.
That live test is a separate, user-gated step.

## 8. Open items / follow-ups (not in v1)

- Anchor account creation + key — user to create (Section 4). Blocks any
  live anchor.
- Re-anchor pass for `failed` rows (retry queue) — follow-up.
- Batched anchoring (hourly Merkle root, `CF2` format) — only if volume
  grows; per-call is correct at current volume and cost.
- Durable Supabase-backed anchor queue (cross-instance nonce safety) —
  follow-up if volume grows.
- A human-readable verify page (the JSON endpoint + explorer link cover v1).
- Card `services` update: the Agent Card currently lists only the Arc x402
  endpoint. Once the Concordium rail is live-tested AND anchoring is live,
  add both to the card and re-anchor (new hash).

## 9. Implementation results (2026-12-05, verified in scratch copy)

- `npm ci`: exit 0, 616 packages (unchanged count — web-sdk + grpc-js were
  already transitive).
- `npx tsc --noEmit`: exit 0, zero errors.
- `npm run build`: exit 0, **30/30 pages** (29 before + the new verify
  route).
- `npx eslint` on the four changed/new TS files + the live script: exit 0.
- Smoke test `test-concordium-anchoring-smoke.mjs`: **20 passed, 0 failed**
  (record determinism, payload round-trip, 568 NRG cost, verify 400/404
  paths, 402 unchanged). Regression: the x402 smoke test still passes
  **10/10** after the route.ts change.
- Live script `test-concordium-anchor-live.ts` (tsx) refuses without env
  (exit 2) — no anchor was submitted anywhere in this task.
- Read path proven live: `verifyAnchorOnChain` against the user's real
  setAgentURI tx `e52694ef…` returned found + finalized, correctly
  identified as NOT a registerData tx.
- Two bugs found and fixed during testing: (1) Turbopack cannot bundle the
  web-sdk Node gRPC client — fixed with `serverExternalPackages` in
  `next.config.ts`; (2) the live script's standalone tsc-compile approach
  failed three ways (extends/include paths resolve relative to the temp
  config; moduleResolution 'bundler' rejects module 'commonjs'; node16
  output cannot require the SDK's ESM entry) — replaced with tsx, which
  runs the TS modules directly.
- Files changed vs main d635b69e (+ the unpushed x402 rail): modified
  `package.json`, `package-lock.json`, `next.config.ts`,
  `src/app/api/agent/research/route.ts`, `docs/CONCORDIUM.md`; new
  `src/lib/concordium/record.ts`, `src/lib/concordium/anchoring.ts`,
  `src/app/api/agent/research/verify/route.ts`,
  `supabase/migrations/20261205010000_concordium_anchor_guard.sql`,
  `docs/CONCORDIUM-ANCHORING-DESIGN.md`,
  `test-concordium-anchoring-smoke.mjs`,
  `test-concordium-anchor-live.ts`. Nothing pushed; change set lives in the
  scratch copy only.
