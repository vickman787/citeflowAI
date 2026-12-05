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
