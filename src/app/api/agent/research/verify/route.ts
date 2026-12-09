// Public anchor verification: GET /api/agent/research/verify?session=<uuid>
//
// Rebuilds the canonical record for a research session from Supabase,
// recomputes its hash, and checks the registerData anchor transaction on
// Concordium testnet. No key is needed — verification is public by design.
// Response shape mirrors the badge check: named checks + a verdict, always
// JSON, never a crash.

import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/utils/supabase/admin';
import {
  ANCHOR_EVENT_TYPE,
  ANCHOR_EXPLORER_BASE,
  expectedAnchorForSession,
  getAnchorGrpcEndpoint,
  verifyAnchorOnChain,
} from '@/lib/concordium/anchoring';
import { checkOwnershipForCitations, OWNERSHIP_REASONS, type OwnershipStatus } from '@/lib/registration/ownership';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get('session')?.trim() || '';
  if (!UUID_RE.test(sessionId)) {
    return NextResponse.json(
      {
        error: 'Missing or invalid "session" query parameter (UUID expected)',
        usage: '/api/agent/research/verify?session=<research-session-uuid>',
      },
      { status: 400 }
    );
  }

  const supabase = createAdminClient();
  const { data: session, error: sessionError } = await supabase
    .from('research_sessions')
    .select('id, status')
    .eq('id', sessionId)
    .single();
  if (sessionError || !session) {
    return NextResponse.json(
      { error: 'Session not found', sessionId },
      { status: 404 }
    );
  }

  let expected: Awaited<ReturnType<typeof expectedAnchorForSession>>;
  try {
    expected = await expectedAnchorForSession(sessionId);
  } catch (e: unknown) {
    return NextResponse.json(
      {
        sessionId,
        anchored: false,
        status: 'verification_unavailable',
        checks: { session_found: true, record_built: false, anchor_recorded: false, tx_finalized: false, data_matches: false },
        error: (e as Error)?.message || String(e),
      },
      { status: 502 }
    );
  }
  if (!expected) {
    return NextResponse.json(
      {
        sessionId,
        anchored: false,
        status: 'not_anchored',
        checks: { session_found: true, record_built: false, anchor_recorded: false, tx_finalized: false, data_matches: false },
        reason: 'Session has no stored result to anchor (research did not complete).',
      },
      { status: 200 }
    );
  }

  const { record, recordHash, payload } = expected;

  // Current ownership status, re-read live at check time — not from the
  // anchored snapshot. A record anchored before a revocation would otherwise
  // still read all-pass. The explicit tri-state is reported top-level as
  // ownership_status ('current' | 'revoked' | 'unknown') with
  // ownership_reason; checks.ownership_status_current keeps the same
  // information as a boolean-or-null for backward compatibility (true =
  // current, false = revoked, null = unknown). Revoked and unknown both
  // fail closed for payment, but they are different states: revoked means
  // the proof is gone, unknown means the proof could not be read at check
  // time. Never fails the verification response: an error here reports
  // unknown.
  let ownershipStatusCurrent: boolean | null = null;
  let ownershipStatus: OwnershipStatus = 'unknown';
  let ownershipReason = OWNERSHIP_REASONS.unknown;
  let ownershipCheckedAt = new Date().toISOString();
  try {
    const ownership = await checkOwnershipForCitations(
      record.citations.map((c) => c.sourceId),
      record.network
    );
    ownershipStatusCurrent = ownership.current;
    ownershipStatus = ownership.status;
    ownershipReason = ownership.reason;
    ownershipCheckedAt = ownership.checkedAt;
  } catch {
    ownershipStatusCurrent = null;
  }

  const { data: anchorRows } = await supabase
    .from('audit_events')
    .select('details, created_at')
    .eq('event_type', ANCHOR_EVENT_TYPE)
    .eq('details->>sessionId', sessionId)
    .order('created_at', { ascending: false })
    .limit(1);
  const anchorDetails = (anchorRows?.[0] as { details?: Record<string, unknown>; created_at?: string } | undefined)?.details;
  const anchorTx =
    typeof anchorDetails?.transaction === 'string' ? anchorDetails.transaction : null;
  const anchorStatus = typeof anchorDetails?.status === 'string' ? anchorDetails.status : null;

  if (!anchorTx) {
    return NextResponse.json(
      {
        sessionId,
        anchored: false,
        status: anchorStatus === 'failed' ? 'anchor_failed' : 'not_anchored',
        anchorFailureReason:
          typeof anchorDetails?.reason === 'string' ? anchorDetails.reason : undefined,
        recordHash,
        record,
        checks: { session_found: true, record_built: true, anchor_recorded: false, tx_finalized: false, data_matches: false, ownership_status_current: ownershipStatusCurrent },
        ownership_status: ownershipStatus,
        ownership_reason: ownershipReason,
        ownershipCheckedAt,
        verifyUrl: `/api/agent/research/verify?session=${sessionId}`,
      },
      { status: 200 }
    );
  }

  // The anchor is recorded: check the chain.
  let chain: Awaited<ReturnType<typeof verifyAnchorOnChain>>;
  try {
    chain = await verifyAnchorOnChain(getAnchorGrpcEndpoint(), anchorTx, payload);
  } catch (e: unknown) {
    return NextResponse.json(
      {
        sessionId,
        anchored: false,
        status: 'verification_unavailable',
        recordHash,
        anchorTransaction: anchorTx,
        explorerUrl: `${ANCHOR_EXPLORER_BASE}${anchorTx}`,
        record,
        checks: { session_found: true, record_built: true, anchor_recorded: true, tx_finalized: false, data_matches: false, ownership_status_current: ownershipStatusCurrent },
        ownership_status: ownershipStatus,
        ownership_reason: ownershipReason,
        ownershipCheckedAt,
        error: (e as Error)?.message || String(e),
        verifyUrl: `/api/agent/research/verify?session=${sessionId}`,
      },
      { status: 200 }
    );
  }

  const anchored = chain.finalized && chain.isRegisterData && chain.matches;
  return NextResponse.json(
    {
      sessionId,
      anchored,
      status: anchored ? 'anchored' : chain.found ? 'mismatch' : 'verification_unavailable',
      recordHash,
      anchorTransaction: anchorTx,
      anchorBlockHash: chain.blockHash,
      anchorBlockHeight: chain.blockHeight,
      chainData: chain.chainDataHex,
      chainError: chain.error,
      explorerUrl: `${ANCHOR_EXPLORER_BASE}${anchorTx}`,
      record,
      checks: {
        session_found: true,
        record_built: true,
        anchor_recorded: true,
        tx_finalized: chain.finalized,
        data_matches: chain.matches,
        ownership_status_current: ownershipStatusCurrent,
      },
      ownership_status: ownershipStatus,
      ownership_reason: ownershipReason,
      ownershipCheckedAt,
      verifyUrl: `/api/agent/research/verify?session=${sessionId}`,
    },
    { status: 200 }
  );
}
