// Shared research-session status reader for the hosted transports.
//
// The hosted MCP status tool and the A2A GetTask handler both need the same
// answer to "what happened to this research session?" — one shape, one
// place. Pure read via the Supabase admin client; no rail logic, no
// payment, no anchoring here.

import { createAdminClient } from '@/utils/supabase/admin';

export type ResearchSessionStatus =
  | 'working'
  | 'completed'
  | 'refund_pending'
  | 'failed'
  | 'cancelled'
  | 'funding_pending'
  | 'not_found';

export interface ResearchSessionStatusResult {
  status: ResearchSessionStatus;
  sessionId: string;
  answer?: string;
  citationsUsed?: unknown;
  purchasedSources?: unknown;
  refunded?: boolean;
  verifyUrl?: string;
  explorerUrl?: string;
  transaction?: string;
  reason?: string;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Read a research session and normalise it to the status shape the
 *  transports return. Returns `not_found` (never throws) when the id is
 *  malformed or the row does not exist. Throws only when Supabase itself
 *  is unreachable/misconfigured, so callers can surface that distinctly. */
export async function getResearchSessionStatus(
  sessionId: string
): Promise<ResearchSessionStatusResult> {
  if (!isSessionId(sessionId)) {
    return { status: 'not_found', sessionId, reason: 'Invalid session id (UUID expected)' };
  }

  const supabase = createAdminClient();
  const { data: session, error } = await supabase
    .from('research_sessions')
    .select('id, status, funding_transaction_id, result')
    .eq('id', sessionId)
    .single();

  if (error || !session) {
    // A missing row is a normal "not found", not an error. Any other
    // Supabase failure surfaces as an exception for the caller to report
    // as fail-visible (the session may exist; the store is down).
    if ((error as { code?: string } | null)?.code === 'PGRST116') {
      return { status: 'not_found', sessionId, reason: 'Session not found' };
    }
    if (error) throw new Error(`Session store unavailable: ${error.message}`);
    return { status: 'not_found', sessionId, reason: 'Session not found' };
  }

  const rawStatus = String(session.status || 'active');
  const result = (session.result || {}) as Record<string, unknown>;
  const verifyUrl = `/api/agent/research/verify?session=${session.id}`;
  const transaction =
    typeof session.funding_transaction_id === 'string'
      ? session.funding_transaction_id
      : undefined;

  const base: ResearchSessionStatusResult = {
    status: 'working',
    sessionId: session.id,
    verifyUrl,
    transaction,
    explorerUrl: transaction
      ? `https://ccdexplorer.io/testnet/transaction/${transaction}`
      : undefined,
  };

  if (rawStatus === 'active' || rawStatus === 'funding_pending') {
    return { ...base, status: rawStatus === 'funding_pending' ? 'funding_pending' : 'working' };
  }
  if (rawStatus === 'cancelled') {
    return { ...base, status: 'cancelled', reason: 'Research was cancelled before it completed.' };
  }
  if (rawStatus === 'failed') {
    return { ...base, status: 'failed', reason: 'Research failed. See the session record for details.' };
  }
  if (rawStatus === 'completed' || rawStatus === 'refund_pending') {
    return {
      ...base,
      status: rawStatus,
      answer: typeof result.answer === 'string' ? result.answer : undefined,
      citationsUsed: result.citationsUsed,
      purchasedSources: result.purchasedSources,
      refunded: result.refunded === true,
    };
  }
  // Any other stored status: report it as working (in progress) rather
  // than inventing a state the transports do not know.
  return base;
}
