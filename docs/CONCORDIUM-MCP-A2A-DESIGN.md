# Hosted MCP + A2A for CiteFlow — Design

Date: 2026-12-05. Status: implemented 2026-12-05 in the scratch repo
(see §6). TypeScript, ESLint and `npm run build` pass (32/32 pages).
The smoke test is written; its re-run and the regression runs are
pending approval (see §7).
Scope: host the MCP server inside the Next.js app (Streamable HTTP) and add a
JSON-RPC A2A endpoint, so other agents can call CiteFlow over the standard
protocols with the Agent Card. Both transports call the SAME research path —
same grounding gate, same payment rails, same anchoring — via the research
route's new async mode. No parallel re-implementation of research.

## 1. Research findings (verified 2026-12-05)

### 1.1 MCP — Streamable HTTP, stateless (SDK 1.29.0)

- Package: `@modelcontextprotocol/sdk` **1.29.0** — verified already a
  declared dependency in the ROOT `package.json` of main (d635b69e, line
  16) and in `mcp-server/package.json`, present in `package-lock.json`
  and installed (1.29.0). No `package.json` change was needed. (An
  earlier draft of this doc wrongly said it was not a declared root
  dependency — corrected 2026-12-05 after checking the pristine main
  tarball.)
- Transport: `WebStandardStreamableHTTPServerTransport` (SDK 1.29.0,
  `server/webStandardStreamableHttp.js`) — `handleRequest(req: Request):
  Promise<Response>`, exactly what a Next.js App Router route needs.
  Stateless mode: `sessionIdGenerator: undefined` — no session tracking, a
  fresh server + transport per request, which is the property that lets any
  serverless instance answer any request. (Docs: MCP spec 2025-03-26;
  `@modelcontextprotocol/sdk` 1.29.0 type definitions, read locally.)
- The SDK 2.0 line (split into `@modelcontextprotocol/server` etc.,
  2026-07-28 spec) exists, but essentially every MCP client in the wild
  still speaks `2025-11-25` or earlier, and a server on 2.0 alone cannot
  talk to them. Stay on 1.x, the same line the stdio server already uses.
- Serverless fit: Vercel functions are per-request; the MCP spec (2026-07-28
  revision) is stateless by definition — each request carries everything the
  server needs. Durable state lives in Supabase, never in memory.
- The one hard limit is the function timeout. A research call (settle +
  LLM + payouts) takes well over a Vercel function's budget, so the hosted
  MCP tool MUST NOT run research inline. It starts research and returns
  immediately; the caller polls a status tool. See §3.3.

### 1.2 A2A v1.0 (a2a-protocol.org, spec 1.0.0, read 2026-12-05)

- Binding: JSON-RPC 2.0 over HTTPS. Methods (v1.0 names, v0.3 aliases in
  brackets): `SendMessage` (`message/send`), `SendStreamingMessage`
  (`message/stream`), `GetTask` (`tasks/get`), `ListTasks` (`tasks/list`),
  `CancelTask` (`tasks/cancel`), `GetExtendedAgentCard`
  (`agent/getAuthenticatedExtendedCard`). v1.0 and v0.3 method names are NOT
  wire-compatible — this server accepts both spellings on one endpoint.
- `SendMessageRequest`: `{ message (required), configuration?,
  metadata?, tenant? }`. `Message`: `{ messageId, role: ROLE_USER |
  ROLE_AGENT, parts: [{kind:'text', text} | {kind:'data', data} |
  {kind:'file', ...}], contextId?, taskId? }`.
- `SendMessageConfiguration`: `{ acceptedOutputModes?,
  taskPushNotificationConfig?, historyLength?, returnImmediately? }`.
  Blocking is the default: the operation MUST wait until the task reaches a
  terminal (`COMPLETED`, `FAILED`, `CANCELED`, `REJECTED`) or interrupted
  (`INPUT_REQUIRED`, `AUTH_REQUIRED`) state. `returnImmediately: true`
  returns at once and the caller polls `GetTask`.
- `SendMessage` MUST return immediately with a `Task` or `Message`; when a
  Task is returned, processing MAY continue asynchronously.
- Task: `{ id, contextId, status: { state, message?, timestamp? },
  artifacts?, history?, metadata? }`. States (SCREAMING_SNAKE_CASE):
  `TASK_STATE_SUBMITTED`, `TASK_STATE_WORKING`,
  `TASK_STATE_INPUT_REQUIRED`, `TASK_STATE_COMPLETED`,
  `TASK_STATE_FAILED`, `TASK_STATE_CANCELED`, `TASK_STATE_REJECTED`
  (+ `TASK_STATE_AUTH_REQUIRED` as an interrupted state).
- JSON-RPC error codes (spec §5.4): `TaskNotFoundError` -32001,
  `TaskNotCancelableError` -32002, `PushNotificationNotSupportedError`
  -32003, `UnsupportedOperationError` -32004,
  `ContentTypeNotSupportedError` -32005, `InvalidAgentResponseError`
  -32006, `ExtendedAgentCardNotConfiguredError` -32007,
  `ExtensionSupportRequiredError` -32008, `VersionNotSupportedError`
  -32009. Standard JSON-RPC: -32700 parse, -32600 invalid request,
  -32601 method not found, -32602 invalid params, -32603 internal.
- JSON uses camelCase fields; timestamps are ISO 8601 UTC.
- Agent Card v1.0: `supportedInterfaces` (REQUIRED) — ordered list of
  `{ url, protocolBinding, protocolVersion }`, first entry preferred.
  `protocolBinding` is `"JSONRPC"` / `"GRPC"` / `"REST"`.
  `capabilities`: `{ streaming, pushNotifications, extendedAgentCard }`.
- Concordium's own docs confirm the card format is A2A-compatible and that
  `services` is the place for named endpoint URLs (e.g. "a tipping MCP
  endpoint"). (docs.concordium.com, Agent Registry guide, read 2026-12-05.)
- In-hackathon reference: PayOnce (another Trusted Agents entrant) exposes
  hosted MCP at `/mcp` and A2A `message/send` at `/a2a`. CiteFlow uses the
  Next.js-natural `/api/mcp` and `/api/a2a`.

### 1.3 The serverless timeout, and what it forces

- There is no `maxDuration` anywhere in the repo and no plan info exposed
  by the Vercel API for this project, so the exact function budget is
  unverified. What IS verified: the production `/api/agent/research` route
  already runs settle + research inline and real $1 jobs complete through
  it — so the workload fits the project's function limit when run in one
  invocation. The MCP/A2A paths run the SAME workload in the research
  route's `after()` (see §3.3), so they fit too. Nothing here needs a
  longer budget than production already uses.
- Consequence 1: research NEVER runs inline in an MCP tool call or an A2A
  send. Both return a working handle immediately and the caller polls.
- Consequence 2: A2A's blocking default cannot be honoured literally for
  long research (holding the connection for minutes would hit the function
  budget). The server does a BOUNDED WAIT: a blocking `SendMessage` polls
  the session for up to ~45s; if the task finishes inside the wait, the
  completed task is returned; otherwise the working task is returned and
  the caller polls `GetTask`. This is documented in the card-adjacent docs
  and in the design, not hidden.

## 2. Where it plugs in (current code, scratch = main d635b69e + 4ac582ab)

- `src/app/api/agent/research/route.ts` — three rails (Arc EIP-3009, Arc
  Gateway, Concordium x402), each: verify → replay guard → session create
  → settle BEFORE research → `runResearchAgent(...)` inline → store
  `{status, result}` → `queueResearchAnchor(sessionId)` → 200 + answer.
  The ONLY change here is an `async` mode (§3.3).
- `src/lib/concordium/anchoring.ts` — `anchorSessionResult(sessionId)` is
  exported (the direct orchestration; `queueResearchAnchor` is its
  `after()` wrapper). The async path calls `anchorSessionResult` directly
  — calling `after()` from inside an `after()` callback is not reliable.
- `src/app/api/agent/research/verify/route.ts` — the public verify
  endpoint; the MCP/A2A result surfaces its `verifyUrl`, same as the
  research responses already do.
- `research_sessions.status` is plain `TEXT NOT NULL DEFAULT 'active'` —
  NO CHECK constraint (initial schema migration). A `'cancelled'` status
  needs no migration.
- `mcp-server/index.mjs` — the stdio server (78 lines): the caller
  configures `CITEFLOW_PRIVATE_KEY`, the server pays via Circle Gateway
  automatically. That model STAYS for stdio. The hosted server uses a
  different payment model (§3.1) because a public server cannot pay for
  strangers out of its own wallet.
- `public/.well-known/agent-card.json` — `services` lists ONLY the x402
  research endpoint; MCP and A2A are NOT claimed. The card is NOT changed
  in this task (§5).

## 3. The design

### 3.1 Payment: the agent pays, over the transport (two-step)

Neither MCP nor A2A has a native 402. Both transports carry the x402
challenge as data and the caller pays with its own wallet, exactly like
the direct HTTP endpoint — no server wallet, no free rides.

- Step 1 (no payment): the call returns the payment requirement — the
  full `accepts` array from the research endpoint's 402 challenge (Arc
  entries + Concordium entry when configured), plus plain-language
  instructions. MCP: a structured (non-error) tool result.
  A2A: a Task in state `TASK_STATE_INPUT_REQUIRED` whose status message
  carries the challenge as text + a DataPart.
- Step 2 (payment supplied): the caller repeats the call with the payment
  payload — MCP as a `payment` tool argument (base64 JSON, the same bytes
  as the `PAYMENT-SIGNATURE` header); A2A as a DataPart
  `{ x402Payment: "<base64>" }` (or `{ payment: ... }`) in the follow-up
  message, tied to the task by `taskId`/`contextId`. The server sends the
  payload to the research endpoint, which verifies + settles on the
  correct rail (rail detection is the route's, unchanged). A bad payment
  returns 402 from the route and is surfaced as an error, never retried.
- Any of the three rails may pay (Arc EIP-3009, Arc Gateway, Concordium
  x402). The rail is the route's decision, from the payload's network —
  the MCP/A2A layer never re-implements rail detection.

### 3.2 The async research engine (shared, one place)

New query flag on the research route: `?async=1`.

- After payment settles and the session is created, each rail checks the
  flag. When set, instead of awaiting `runResearchAgent` inline, the rail
  wraps its existing run + store + finalize block in `after()` and
  returns **202** `{ status: 'working', sessionId, verifyUrl }` with the
  `PAYMENT-RESPONSE` header (settlement proof, built from data known
  before research — the header construction moves up, before the
  research branch, so both modes share it).
- Inside `after()`: run the research with the rail's exact arguments,
  apply the rail's exact finalize (finalStatus, the Concordium refund
  rewrite, the stored result shape), then call `anchorSessionResult`
  directly. On error: mark the session `failed` (never silent).
- Cancellation guard: before storing a background result, the session
  row is re-read; if its status is `'cancelled'`, the result is NOT
  stored (an A2A `CancelTask` sets it). A run already in flight may still
  finish its LLM work, but its output is discarded, never served.
- Sync mode (`async` unset) is byte-for-byte the current behaviour: the
  HTTP contract (200 + answer) does not change.

### 3.3 Hosted MCP — `POST /api/mcp`

- `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator:
  undefined })`, fresh `McpServer` per request
  (`{ name: 'citeflow-research', version: '1.0.0' }`, same identity as
  the stdio server). `GET` → 405 JSON ("POST only; this is a Streamable
  HTTP MCP endpoint"). No auth in v1 (public, like the research and
  verify endpoints); no CORS handling (MCP clients are server-side).
- Tool 1 — `citeflow_research` `{ query: string (min 5), payment?:
  string }`:
  - No `payment` → fetch the research endpoint (same origin, from the
    incoming request's URL) with no payment header → 402 → return a
    structured non-error result: `{ paymentRequired: true, accepts: [...],
    instructions: "Pay with any x402 client, then call this tool again
    with the payment payload in 'payment'." }` as text + structured
    content. `isError: false` — a payment challenge is not a tool
    failure; returning it as an error would teach the calling agent the
    tool is broken.
  - With `payment` → fetch with `PAYMENT-SIGNATURE` + `async=1` → 202 →
    `{ status: 'working', sessionId, verifyUrl, message: "Research
    started; poll citeflow_research_status." }`. 402/409/400/500 from the
    route are returned as `isError: true` with the route's error body.
  - Transport note (learned from the first smoke run): a client that
    sends `Accept: application/json, text/event-stream` gets an SSE
    stream back; a client that sends `Accept: application/json` only
    gets a plain JSON response. The smoke test uses JSON only.
- Tool 2 — `citeflow_research_status` `{ sessionId: string (UUID) }`:
  reads `research_sessions` (admin client). `active` → `{ status:
  'working', sessionId, verifyUrl }`. `completed`/`refund_pending` →
  the full stored result (answer, citationsUsed, purchasedSources) +
  `verifyUrl`. `failed` → `isError: true` with the stored reason.
  Unknown id → `isError: true` ("session not found"). `cancelled` →
  `{ status: 'cancelled' }`.
- The hosted tools reuse the research endpoint over same-origin fetch
  (origin from the incoming request) — no rail logic is duplicated in
  the MCP layer, and the endpoint's 402/202/409 behaviour is the single
  source of truth.

### 3.4 A2A — `POST /api/a2a`

JSON-RPC 2.0, hand-rolled (three methods + aliases; no new dependency).
Every response is a valid JSON-RPC envelope (`{jsonrpc:'2.0', id,
result}` or `{jsonrpc:'2.0', id, error:{code, message, data}}`).
Method results follow the proto oneof JSON shape: `SendMessage`,
`GetTask` and `CancelTask` return `{ task: {...} }`; `ListTasks`
returns `{ tasks: [...], totalSize, pageSize }`.
Non-POST → 405 JSON. Malformed JSON → -32700. Unknown method →
-32601. Invalid params → -32602.

- `SendMessage` / `message/send`:
  - Parse `params.message`: text parts joined as the query; a DataPart
    `{ x402Payment | payment }` as the payment payload; `taskId` /
    `contextId` for continuations. Parts accept both the v1.0 `kind`
    and the v0.3 `type` spellings; responses always emit v1.0 `kind`.
  - Query too short (< 5 chars) → -32602.
  - No payment → create a Task `{ id: uuid, contextId, status: {
    state: TASK_STATE_INPUT_REQUIRED, message: { role: ROLE_AGENT,
    parts: [text: payment instructions, data: { x402: challenge }]
    } } }`, persist it (below), return it. The caller pays and sends a
    follow-up.
  - Payment present → resolve the query: the stored task's query wins
    when a `taskId`/`contextId` resolves; otherwise the follow-up
    message's own text. Fetch the research endpoint (`async=1`) with the
    payment → 202 → task `TASK_STATE_WORKING` with `metadata: {
    researchSessionId, verifyUrl }`. 402/409 from the route → the task
    STAYS `TASK_STATE_INPUT_REQUIRED` with the rejection in its status
    message, so the caller can retry with a fresh payment payload on the
    same task (a rejected payment is not terminal — the payment is
    single-use, the task is not). (An earlier draft said the task would
    be marked FAILED — corrected 2026-12-05; the retryable behaviour is
    what was implemented.)
  - Blocking callers (`returnImmediately` false/unset): after the task
    is working, poll the session for up to ~45s; if it completes, return
    the completed task with its artifact; otherwise return the working
    task. `returnImmediately: true` returns at once. (§1.3, consequence
    2 — the bounded wait is the documented serverless compromise.)
  - Push config present → -32003 `PushNotificationNotSupportedError`
    (the card declares `pushNotifications: false`).
- `GetTask` / `tasks/get` `{ id }`: resolve the task (below). Unknown id
  → -32001 `TaskNotFoundError`. A working task whose session completed
  resolves to `TASK_STATE_COMPLETED` with an artifact `{ artifactId,
  name: 'CiteFlow research answer', parts: [text: answer, data: {
  citationsUsed, purchasedSources, verifyUrl, anchorExplorer }] }`;
  a failed session resolves to `TASK_STATE_FAILED` with the reason in
  the status message.
- `CancelTask` / `tasks/cancel` `{ id }`: terminal task → -32002
  `TaskNotCancelableError` (this includes an already-canceled task — a
  terminal task cannot be canceled again). Otherwise mark the task
  `TASK_STATE_CANCELED` and the linked session `'cancelled'` (the
  background guard in §3.2 discards its output).
- `ListTasks` / `tasks/list` `{ contextId (required), pageSize? }`:
  tasks for the context, newest first, each resolved against its
  session, with `totalSize`. `contextId` missing → -32602;
  `pageToken` supplied → -32602 (no pagination in v1). Listing
  without a context is not allowed — tasks are only addressable by
  context; listing everything would leak other callers' work.
- `SendStreamingMessage` / `message/stream`, `SubscribeToTask` /
  `tasks/resubscribe` → -32004 `UnsupportedOperationError` (the card
  declares `streaming: false`). `GetExtendedAgentCard` /
  `agent/getAuthenticatedExtendedCard` → -32007 (no extended card
  configured). Unknown method → -32601.
- Task persistence: `audit_events`, `event_type = 'agent_a2a_task'`,
  one row per task, `details = { taskId, contextId, status, query,
  sessionId?, result? }`. Status transitions update the row's details.
  No new table, no new migration — the audit-events pattern is the
  codebase's established durable log (replay guards use it). A dedicated
  `a2a_tasks` table is the documented follow-up if volume grows.
  If Supabase is unreachable when a task must be persisted, the send
  still returns the input-required task (the caller can proceed with a
  fresh message carrying query + payment); a later `GetTask` for that
  id returns -32001. This is fail-visible, documented, and keeps the
  no-payment path testable without Supabase.
- Auth: none in v1 (public, like the research and verify endpoints).
  A bearer/API-key scheme (`securitySchemes` + `GetExtendedAgentCard`)
  is a follow-up, not in v1.

### 3.5 What the transports do NOT do

- No server wallet: the hosted MCP server never pays for a caller. The
  stdio server keeps its own model (the caller's key, pre-configured).
- No research re-implementation: both transports go through the research
  route (same grounding gate, same rails, same anchoring). The only new
  execution code is the async branch in the route.
- No streaming, no push notifications, no extended card in v1 (all return
  the spec's error, per §3.4).
- No `ListTasks`-without-context (privacy), no auth in v1.

## 4. Configuration (env vars)

**None new.** The MCP/A2A layer reuses the existing env (Supabase admin
credentials for session/task reads; the research endpoint origin comes
from the incoming request). No keys, no secrets in code or tests.

## 5. Agent Card diff — PREPARED, NOT APPLIED

Do NOT change `public/.well-known/agent-card.json` in this task. The card
only claims what is deployed and verified, and any card change needs a
re-anchor the user signs. The exact diff to apply once MCP + A2A are
live-tested on the preview deployment:

```diff
   "capabilities": {
     "extensions": [ ... badge ... (unchanged) ],
     "pushNotifications": false,
     "streaming": false
   },
+  "supportedInterfaces": [
+    {
+      "url": "https://citeflowai.xyz/api/a2a",
+      "protocolBinding": "JSONRPC",
+      "protocolVersion": "1.0"
+    }
+  ],
   "services": [
     {
       "endpoint": "https://citeflowai.xyz/api/agent/research",
       "name": "x402",
       "version": "1.0"
+    },
+    {
+      "endpoint": "https://citeflowai.xyz/api/mcp",
+      "name": "mcp",
+      "version": "1.0"
+    },
+    {
+      "endpoint": "https://citeflowai.xyz/api/a2a",
+      "name": "a2a",
+      "version": "1.0"
     }
   ],
   "skills": [
     {
       "description": "Ask a research question. CiteFlow answers only from registered, ownership-verified sources and pays every source it actually cites from your escrowed budget. Paid per call over x402; unspent budget is refunded.",
       "id": "citeflow-research",
       "name": "Research with paid citations",
       "tags": [
         "research",
         "citations",
         "x402",
-        "mcp"
+        "mcp",
+        "a2a"
       ]
     }
   ],
```

Notes: `supportedInterfaces` is REQUIRED by A2A v1.0 and is the field
A2A clients actually use for discovery; `services` is the Concordium
convention the badge tooling reads. The badge extension's `services`
map is left as-is (it names the research service only). The
`documentationUrl` still points at the `concordium` branch tree — it can
move to `main` when the port merges. After the card change, re-anchor
(new hash) — same flow as the 2026-12-05 re-anchor.

## 6. Files to change (implementation)

- `src/app/api/agent/research/route.ts`: `?async=1` branch in all three
  rails (wrap run + store + finalize in `after()`, return 202 working;
  move `PAYMENT-RESPONSE` construction before the research branch so
  both modes share it; cancellation guard before storing a background
  result; `anchorSessionResult` directly in the async path).
- `src/lib/agent/research-status.ts` (new, small): `getResearchSessionStatus(sessionId)` — reads `research_sessions`, returns
  `{ status, answer?, citationsUsed?, purchasedSources?, verifyUrl?,
  explorer? }` in one shape for the MCP status tool, A2A GetTask, and
  the A2A bounded wait. Pure read, no rail logic.
- `src/lib/agent/research-client.ts` (new, small): the same-origin
  client for the research endpoint shared by both transports —
  `fetchResearchChallenge(origin, query)` and `startAsyncResearch(origin,
  query, payment)`. The endpoint stays the single source of truth for
  the 402 challenge, rail detection, verification and settlement; the
  transports never re-implement any of it.
- `src/app/api/mcp/route.ts` (new): POST-only Streamable HTTP MCP
  server, tools `citeflow_research` + `citeflow_research_status` (§3.3).
- `src/lib/a2a/tasks.ts` (new, small): A2A task helpers — build/serialize
  a Task, persist + load task rows in `audit_events`
  (`agent_a2a_task`), resolve a working task against its research
  session (completed → artifact, failed → failed, else working).
- `src/app/api/a2a/route.ts` (new): JSON-RPC dispatcher (§3.4).
  `returnImmediately` is threaded through `handleSendMessage` as a
  parameter — the blocking handler polls up to ~45s, the
  `returnImmediately` path returns the working task at once.
- `test-concordium-mcp-a2a-smoke.mjs` (new, repo root, manual-script
  pattern): boots `next start`, drives the MCP endpoint with raw fetch
  (`Accept: application/json`, plain JSON responses) and the A2A
  endpoint with raw JSON-RPC. No payment, no live chain call. See §7.
- `docs/CONCORDIUM.md`: MCP + A2A section (endpoints, the two-step
  payment, how to call, what is still manual).
- `docs/CONCORDIUM-MCP-A2A-DESIGN.md`: this document.
- `package.json`: NO CHANGE — `@modelcontextprotocol/sdk@^1.29.0` was
  already a declared root dependency in main (verified 2026-12-05).

## 7. Testing (no live payment, no live chain call in this task)

Smoke test `test-concordium-mcp-a2a-smoke.mjs` asserts, without Supabase,
without a facilitator key, without funds (18 checks):
- MCP: `initialize` handshake succeeds (protocolVersion +
  serverInfo `citeflow-research`); `tools/list` shows
  `citeflow_research` + `citeflow_research_status`; `tools/call`
  `citeflow_research` with a query and no payment returns the
  payment-required shape (402 challenge surfaced, `paymentRequired:
  true`, Arc accepts present); `tools/call` with a garbage `payment`
  returns an error naming the 402; `tools/call`
  `citeflow_research_status` with a random UUID returns an error (no
  crash); `GET /api/mcp` returns 405.
- A2A: `SendMessage` with a text-only message returns a Task in
  `TASK_STATE_INPUT_REQUIRED` carrying the x402 challenge (task
  persistence degrades honestly to `taskPersisted: false` when
  Supabase is unreachable — the send still returns the task);
  `message/send` (v0.3 alias) returns the same; `SendMessage` with a
  garbage payment DataPart keeps the task INPUT_REQUIRED (retryable);
  too-short query → -32602; message without parts → -32602; `GetTask`
  with a random id → -32001; `CancelTask` with a random id → -32001;
  `ListTasks` for a fresh context → empty list; `SendStreamingMessage`
  → -32004; unknown method → -32601; malformed JSON → -32700;
  `GET /api/a2a` → 405.
- Regression: x402 smoke test 10/10, anchoring smoke test 20/20,
  `npm ci`, `npm run build` (32/32 pages: 30 + the two new routes),
  TypeScript, ESLint on the changed/new files.
- First run (2026-12-05): the MCP checks failed on a TEST-side bug —
  the test sent `Accept: application/json, text/event-stream`, so the
  transport answered with SSE and `res.json()` returned null; the run
  then stalled on the status call and the exec approval timed out
  before the A2A checks ran. Fixed in the test (JSON-only Accept,
  30s fetch timeouts). **Re-run pending: the smoke test and the two
  regression runs still need approval — they were not re-run in this
  session.**
- The positive path (a real paid call over MCP/A2A completing with an
  anchored answer) can only run once a facilitator key exists (live
  x402 test) and a funded payer exists. That live test is a separate,
  user-gated step — same gate as the x402 live test.

## 8. Open items / follow-ups (not in v1)

- Facilitator API key — user to obtain from Concordium. Blocks any live
  paid test over any transport.
- Card update + re-anchor (§5) — after MCP + A2A are live-tested on the
  preview deployment.
- Auth for the hosted MCP/A2A endpoints (bearer/API key,
  `securitySchemes`, `GetExtendedAgentCard`) — follow-up.
- A dedicated `a2a_tasks` table — follow-up if A2A volume grows; the
  audit-events store is the v1 compromise.
- `SendStreamingMessage` / SSE + push notifications — follow-ups;
  v1 returns the spec errors.
- The `@a2a-js/sdk` (official A2A TypeScript SDK) as a replacement for
  the hand-rolled JSON-RPC dispatcher — follow-up; the v1 surface is
  three methods and the hand-rolled dispatcher is less code than the
  SDK's server setup.
- Vercel function-budget verification: confirm the project's plan /
  `maxDuration` in the dashboard so the bounded-wait numbers in §1.3
  are grounded in the real limit, not the production endpoint's
  observed behaviour.
