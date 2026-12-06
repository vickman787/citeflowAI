// Hosted MCP server — CiteFlow research over Streamable HTTP.
//
// The same `citeflow_research` tool as the stdio server, but hosted: any
// MCP client (Claude Code, Cursor, …) connects to POST /api/mcp instead of
// spawning a local process. Stateless by design — a fresh server +
// transport per request, durable state only in Supabase — so it runs on
// Vercel serverless (MCP spec 2025-03-26; @modelcontextprotocol/sdk
// 1.29.0, WebStandardStreamableHTTPServerTransport with
// sessionIdGenerator: undefined).
//
// Payment: the hosted server holds NO wallet and pays for nobody. The
// agent pays, in two steps (see the citeflow_research tool description):
// call without `payment` -> the x402 challenge comes back; pay with any
// x402 client; call again with the payment payload. The research itself
// runs async (the route's ?async=1 mode) because a research call outlives
// a serverless function budget — the tool returns a working session
// immediately and citeflow_research_status polls it.
//
// No auth in v1 (public, like /api/agent/research and the verify
// endpoint). No CORS: MCP clients are server-side.

import { NextRequest, NextResponse } from 'next/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import {
  getResearchSessionStatus,
  isSessionId,
} from '@/lib/agent/research-status';
import {
  fetchResearchChallenge,
  startAsyncResearch,
} from '@/lib/agent/research-client';

export const runtime = 'nodejs';

function createCiteflowMcpServer(origin: string): McpServer {
  const server = new McpServer({ name: 'citeflow-research', version: '1.0.0' });

  server.registerTool(
    'citeflow_research',
    {
      title: 'CiteFlow Research',
      description:
        "Ask CiteFlow AI's research agent a question and get a grounded, cited answer sourced from its registered article corpus. " +
        'Paid per call over x402 ($1.00 USDC on Arc, or 1 CCD on Concordium testnet). ' +
        'HOW PAYMENT WORKS: this hosted server holds no wallet. First call the tool with just `query` and it returns the payment requirement (the x402 challenge). ' +
        'Pay it with any x402 client from your own wallet, then call the tool again with the same `query` and the `payment` payload (the base64-encoded JSON payment payload — the same bytes as the PAYMENT-SIGNATURE header). ' +
        'The research then starts and this tool returns a working session immediately; poll `citeflow_research_status` with the sessionId for the completed answer. ' +
        'Every completed answer is anchored on Concordium testnet; the result includes a verifyUrl.',
      inputSchema: {
        query: z.string().min(5).describe('The research question to ask'),
        payment: z
          .string()
          .optional()
          .describe(
            'Optional x402 payment payload (base64-encoded JSON, same bytes as the PAYMENT-SIGNATURE header). Omit on the first call to get the payment requirement, then supply it on the retry after paying.'
          ),
      },
    },
    async ({ query, payment }) => {
      // No payment yet: surface the 402 challenge so the caller can pay.
      if (!payment) {
        const challenge = await fetchResearchChallenge(origin, query);
        if (challenge.ok) {
          const text =
            'Payment required before research runs. Pay $1.00 USDC (Arc) or 1 CCD (Concordium testnet) with any x402 client, then call citeflow_research again with the same query and the payment payload in `payment`.\n\n' +
            `Payment requirement: ${JSON.stringify(challenge.accepts)}`;
          return {
            content: [{ type: 'text' as const, text }],
            structuredContent: { paymentRequired: true, accepts: challenge.accepts },
          };
        }
        return {
          content: [
            {
              type: 'text' as const,
              text: `CiteFlow research failed: ${challenge.error || 'could not fetch the payment requirement.'}`,
            },
          ],
          isError: true,
        };
      }

      // Payment supplied: the research endpoint verifies + settles it and
      // starts the research async. 202 = working; anything else is the
      // route's own error, surfaced verbatim.
      const paid = await startAsyncResearch(origin, query, payment);
      if (paid.ok) {
        const text =
          `Research started (session ${paid.started.sessionId}). It runs in the background — poll citeflow_research_status with that sessionId for the completed answer.\n\n` +
          `Verify the anchored record: ${paid.started.verifyUrl}`;
        return {
          content: [{ type: 'text' as const, text }],
          structuredContent: {
            status: 'working',
            sessionId: paid.started.sessionId,
            verifyUrl: paid.started.verifyUrl,
            transaction: paid.started.transaction,
            explorer: paid.started.explorer,
          },
        };
      }
      return {
        content: [
          {
            type: 'text' as const,
            text: `CiteFlow research failed: payment was not accepted (${paid.status}). ${JSON.stringify(paid.error)}`,
          },
        ],
        isError: true,
      };
    }
  );

  server.registerTool(
    'citeflow_research_status',
    {
      title: 'CiteFlow Research Status',
      description:
        'Check a research session started by citeflow_research. Returns the session status (working, completed, refund_pending, failed, cancelled) and, once complete, the grounded answer, the sources cited (paid automatically), and the verifyUrl for the Concordium anchor.',
      inputSchema: {
        sessionId: z.string().describe('The research session UUID returned by citeflow_research'),
      },
    },
    async ({ sessionId }) => {
      if (!isSessionId(sessionId)) {
        return {
          content: [{ type: 'text' as const, text: 'Invalid sessionId (UUID expected).' }],
          isError: true,
        };
      }
      try {
        const status = await getResearchSessionStatus(sessionId);
        if (status.status === 'not_found') {
          return {
            content: [{ type: 'text' as const, text: `Research session not found: ${sessionId}` }],
            isError: true,
          };
        }
        if (status.status === 'failed') {
          return {
            content: [
              {
                type: 'text' as const,
                text: `Research failed for session ${sessionId}. ${status.reason || ''}`,
              },
            ],
            isError: true,
          };
        }
        if (status.status === 'completed' || status.status === 'refund_pending') {
          const sources = (status.purchasedSources as { title?: string; url?: string }[] | undefined) || [];
          const citationSummary = sources.map((s) => `- ${s.title || ''} (${s.url || ''})`).join('\n');
          const text = citationSummary
            ? `${status.answer || ''}\n\nSources cited (paid automatically):\n${citationSummary}\n\nVerify the anchored record: ${status.verifyUrl}`
            : `${status.answer || ''}\n\nVerify the anchored record: ${status.verifyUrl}`;
          return {
            content: [{ type: 'text' as const, text }],
            structuredContent: {
              status: status.status,
              sessionId: status.sessionId,
              answer: status.answer,
              citationsUsed: status.citationsUsed,
              purchasedSources: status.purchasedSources,
              refunded: status.refunded,
              verifyUrl: status.verifyUrl,
            },
          };
        }
        return {
          content: [
            {
              type: 'text' as const,
              text: `Research is still ${status.status} for session ${sessionId}. Poll again in a few seconds.${status.verifyUrl ? ` Verify the anchored record once complete: ${status.verifyUrl}` : ''}`,
            },
          ],
          structuredContent: { status: status.status, sessionId: status.sessionId, verifyUrl: status.verifyUrl },
        };
      } catch (err: unknown) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Could not read the research session (${(err as Error)?.message || err}). The session store may be unavailable.`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  return server;
}

export async function POST(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const server = createCiteflowMcpServer(origin);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // Stateless mode for serverless.
  });
  await server.connect(transport);
  // The transport reads the request body itself; the route only passes the
  // web-standard Request through and returns the Response it builds.
  return transport.handleRequest(request);
}

export async function GET() {
  return NextResponse.json(
    {
      error: 'Method not allowed',
      message: 'This is a Streamable HTTP MCP endpoint. Send MCP requests as POST with Content-Type: application/json.',
    },
    { status: 405 }
  );
}
