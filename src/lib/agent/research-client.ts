// Same-origin client for the research endpoint, shared by the hosted MCP
// and A2A transports.
//
// The research endpoint is the single source of truth for the 402
// challenge, rail detection, payment verification and settlement. The
// transports never re-implement any of it — they fetch the endpoint the
// way any agent would, and translate its answers into their own protocol
// shapes. `origin` comes from the incoming transport request, so this
// works on Vercel and on localhost with no extra config.

export interface ResearchChallengeResult {
  ok: boolean;
  accepts?: unknown;
  error?: string;
  status?: number;
}

export async function fetchResearchChallenge(
  origin: string,
  query: string
): Promise<ResearchChallengeResult> {
  try {
    const res = await fetch(
      `${origin}/api/agent/research?q=${encodeURIComponent(query)}`
    );
    if (res.status === 402) {
      const body = (await res.json().catch(() => null)) as {
        accepts?: unknown;
      } | null;
      return { ok: true, accepts: body?.accepts ?? null };
    }
    return {
      ok: false,
      status: res.status,
      error: `Unexpected status ${res.status} while fetching the payment requirement`,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Could not reach the research endpoint (${(err as Error)?.message || err})`,
    };
  }
}

export interface AsyncResearchStarted {
  sessionId: string;
  verifyUrl: string;
  transaction?: string;
  explorer?: string;
}

/** Pay for one research call and start it in async mode. The route
 *  verifies + settles the payment, then runs the research after its
 *  response; the caller polls the session for the completed answer. */
export async function startAsyncResearch(
  origin: string,
  query: string,
  payment: string
): Promise<
  | { ok: true; started: AsyncResearchStarted }
  | { ok: false; status: number; error: unknown }
> {
  try {
    const res = await fetch(
      `${origin}/api/agent/research?q=${encodeURIComponent(query)}&async=1`,
      { headers: { 'PAYMENT-SIGNATURE': payment } }
    );
    const body = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (res.status === 202 && body && typeof body.sessionId === 'string') {
      return {
        ok: true,
        started: {
          sessionId: body.sessionId,
          verifyUrl:
            typeof body.verifyUrl === 'string' ? body.verifyUrl : '',
          transaction:
            typeof body.transaction === 'string' ? body.transaction : undefined,
          explorer:
            typeof body.explorer === 'string' ? body.explorer : undefined,
        },
      };
    }
    return { ok: false, status: res.status, error: body };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      error: `Could not reach the research endpoint (${(err as Error)?.message || err})`,
    };
  }
}
