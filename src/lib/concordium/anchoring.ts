// Concordium accountability anchoring — registerData anchors for research
// records (testnet).
//
// Flow: a research session completes and its result is stored -> after() the
// response, anchorSessionResult() builds the canonical record (record.ts),
// hashes it, and submits ONE registerData transaction carrying
// `CF1:<session-uuid>:<sha256hex>` (105 bytes, under the 256-byte DataBlob
// limit) from a dedicated anchor account. The anchor tx hash + record hash
// are written to audit_events (event_type 'agent_concordium_anchor') and
// mirrored into research_sessions.result.anchor.
//
// Fail-open answer, fail-visible anchor: anchoring never blocks or fails the
// research response (it runs in after()); every failure is recorded in
// audit_events with status 'failed' and surfaced by the verify endpoint.
// No facilitator key is involved — anchoring is independent of the x402 rail.

import { after } from 'next/server';
import {
  AccountAddress,
  buildBasicAccountSigner,
  Transaction,
  TransactionHash,
  DataBlob,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import type { ChannelCredentials } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { createAdminClient } from '@/utils/supabase/admin';
import {
  buildAnchorPayload,
  buildCanonicalRecord,
  hashCanonicalRecord,
  parseAnchorPayload,
  type BuildRecordInput,
} from './record';

export const ANCHOR_EVENT_TYPE = 'agent_concordium_anchor';
export const CONCORDIUM_TESTNET_GRPC_DEFAULT = 'grpc.testnet.concordium.com:20000';
export const ANCHOR_EXPLORER_BASE = 'https://testnet.ccdexplorer.io/transaction/';
export const ANCHOR_FINALIZE_TIMEOUT_MS = 60_000;
const ANCHOR_NONCE_RETRIES = 3;

// Concordium account addresses are 50-char base58.
const CONCORDIUM_ACCOUNT_RE = /^[1-9A-HJ-NP-Za-km-z]{50}$/;

export interface AnchorGrpcEndpoint {
  host: string;
  port: number;
}

export interface AnchorConfig extends AnchorGrpcEndpoint {
  account: string;
  privateKey: string;
  enabled: boolean;
}

// Host/port for node reads. Never requires a key — verification is public.
export function getAnchorGrpcEndpoint(): AnchorGrpcEndpoint {
  const raw = process.env.CONCORDIUM_GRPC_URL || CONCORDIUM_TESTNET_GRPC_DEFAULT;
  const [host, portStr] = raw.split(':');
  const port = Number(portStr || '20000');
  return {
    host: host || 'grpc.testnet.concordium.com',
    port: Number.isFinite(port) && port > 0 ? port : 20000,
  };
}

// Full anchor config, or null when anchoring cannot run: disabled, or the
// anchor account / private key is missing or malformed. Fail-closed: a
// half-configured anchorer must never sign with a wrong key or address.
export function getAnchorConfig(): AnchorConfig | null {
  if (process.env.CONCORDIUM_ANCHOR_ENABLED === 'false') return null;
  const account = process.env.CONCORDIUM_ANCHOR_ACCOUNT;
  const privateKey = process.env.CONCORDIUM_ANCHOR_PRIVATE_KEY;
  if (!account || !CONCORDIUM_ACCOUNT_RE.test(account)) return null;
  if (!privateKey || !/^[0-9a-fA-F]{64}$/.test(privateKey)) return null;
  return { ...getAnchorGrpcEndpoint(), account, privateKey, enabled: true };
}

let grpcClient: ConcordiumGRPCNodeClient | null = null;

export function getAnchorClient(endpoint: AnchorGrpcEndpoint): ConcordiumGRPCNodeClient {
  if (!grpcClient) {
    // NOTE: `credentials` must come from the top-level @grpc/grpc-js. The
    // copy re-exported from @concordium/web-sdk/nodejs fails the transport's
    // instanceof check ("Channel credentials must be a ChannelCredentials
    // object") — two copies of @grpc/grpc-js in the tree. The cast is safe:
    // the top-level copy is the one the transport resolves, proven live by
    // the cost probe (node reachable, account read back).
    grpcClient = new ConcordiumGRPCNodeClient(
      endpoint.host,
      endpoint.port,
      credentials.createSsl() as unknown as ChannelCredentials
    );
  }
  return grpcClient;
}

// Serialize anchor submissions inside one server process: two concurrent
// anchors would otherwise fetch the same next-nonce and one would fail.
// Cross-instance races are still possible on serverless; the nonce retry in
// submitAnchor handles those.
let anchorChain: Promise<void> = Promise.resolve();

export interface AnchorSubmission {
  transactionHash: string;
  blockHash: string;
  energyCost: string;
}

function isNonceError(e: unknown): boolean {
  const msg = (e as Error)?.message || String(e);
  return /nonce|sequence|duplicate|already used/i.test(msg);
}

// Build, sign and submit ONE registerData anchor, waiting for finalization.
// Retries on nonce errors with a freshly fetched nonce (up to 3 attempts).
export async function submitAnchor(
  config: AnchorConfig,
  payload: Buffer
): Promise<AnchorSubmission> {
  const client = getAnchorClient(config);
  const sender = AccountAddress.fromBase58(config.account);
  const signer = buildBasicAccountSigner(config.privateKey);
  let lastError: unknown = null;

  for (let attempt = 0; attempt < ANCHOR_NONCE_RETRIES; attempt++) {
    try {
      const nonce = (await client.getNextAccountNonce(sender)).nonce;
      const tx = Transaction.registerData({
        // DataBlob takes an ArrayBuffer; slice the Buffer's exact byte range
        // (Buffer pooling means .buffer may be larger than the payload).
        data: new DataBlob(
          payload.buffer.slice(
            payload.byteOffset,
            payload.byteOffset + payload.byteLength
          ) as ArrayBuffer
        ),
      })
        .addMetadata({ sender, nonce })
        .build();
      const energyCost = Transaction.getEnergyCost(tx).value.toString();
      const signed = await Transaction.signAndFinalize(tx, signer);
      const txHash = await client.sendTransaction(signed);
      const finalized = await client.waitForTransactionFinalization(
        txHash,
        ANCHOR_FINALIZE_TIMEOUT_MS
      );
      return {
        transactionHash: txHash.toString(),
        blockHash: finalized.blockHash.toString(),
        energyCost,
      };
    } catch (e) {
      lastError = e;
      if (!isNonceError(e) || attempt === ANCHOR_NONCE_RETRIES - 1) throw e;
      // Stale nonce (a concurrent anchor landed first): retry with a fresh one.
    }
  }
  throw lastError;
}

export interface AnchorChainCheck {
  found: boolean;
  finalized: boolean;
  isRegisterData: boolean;
  chainDataHex: string | null;
  matches: boolean;
  blockHash: string | null;
  blockHeight: string | null;
  error?: string;
}

// Read the anchor transaction back from the node and compare its registered
// data with the expected anchor bytes. Read-only; needs no key.
export async function verifyAnchorOnChain(
  endpoint: AnchorGrpcEndpoint,
  txHashHex: string,
  expectedPayload: Buffer
): Promise<AnchorChainCheck> {
  const empty: AnchorChainCheck = {
    found: false,
    finalized: false,
    isRegisterData: false,
    chainDataHex: null,
    matches: false,
    blockHash: null,
    blockHeight: null,
  };
  let client: ConcordiumGRPCNodeClient;
  try {
    client = getAnchorClient(endpoint);
  } catch (e: unknown) {
    return { ...empty, error: (e as Error)?.message || String(e) };
  }
  let status: Awaited<ReturnType<ConcordiumGRPCNodeClient['getBlockItemStatus']>>;
  try {
    status = await client.getBlockItemStatus(TransactionHash.fromHexString(txHashHex));
  } catch (e: unknown) {
    return { ...empty, error: (e as Error)?.message || String(e) };
  }
  if (!status || status.status === 'received') {
    return { ...empty, error: 'Transaction not found or not yet in a block' };
  }
  const outcomes =
    status.status === 'finalized'
      ? [status.outcome]
      : status.outcomes;
  const summary = outcomes.find(
    (o) => o.summary && 'transactionType' in o.summary && o.summary.transactionType === 'registerData'
  );
  if (!summary || !summary.summary) {
    return { ...empty, found: true, finalized: status.status === 'finalized', blockHash: outcomes[0]?.blockHash?.toString() ?? null };
  }
  const chainDataHex = (summary.summary as unknown as { dataRegistered?: { data?: string } })
    .dataRegistered?.data;
  if (typeof chainDataHex !== 'string') {
    return { ...empty, found: true, finalized: status.status === 'finalized', blockHash: summary.blockHash.toString() };
  }
  const matches =
    chainDataHex.toLowerCase() === Buffer.from(expectedPayload).toString('hex').toLowerCase();
  let blockHeight: string | null = null;
  try {
    const info = await client.getBlockInfo(summary.blockHash);
    blockHeight = info.blockHeight.toString();
  } catch {
    // Height is nice-to-have; the hash + data match are the verdict.
  }
  return {
    found: true,
    finalized: status.status === 'finalized',
    isRegisterData: true,
    chainDataHex,
    matches,
    blockHash: summary.blockHash.toString(),
    blockHeight,
  };
}

export interface AnchorAttempt {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  transactionHash?: string;
  recordHash?: string;
  energyCost?: string;
}

// Anchor one stored research result. Idempotent: a session with an existing
// anchor audit row is skipped. Returns ok:false with a reason instead of
// throwing, so the caller can record the failure visibly.
export async function anchorSessionResult(sessionId: string): Promise<AnchorAttempt> {
  const supabase = createAdminClient();

  const { data: session, error: sessionError } = await supabase
    .from('research_sessions')
    .select('id, query, created_at, network, budget_usdc, payer_address, funding_transaction_id, status, result')
    .eq('id', sessionId)
    .single();
  if (sessionError || !session) {
    return { ok: false, reason: `session not found: ${sessionError?.message || sessionId}` };
  }
  if (!session.result || typeof session.result !== 'object') {
    return { ok: false, reason: 'session has no stored result to anchor' };
  }

  // Idempotency: one anchor per session. The partial unique index on
  // (details->>'sessionId') is the atomic backstop for this check.
  const { data: existing } = await supabase
    .from('audit_events')
    .select('id, details')
    .eq('event_type', ANCHOR_EVENT_TYPE)
    .eq('details->>sessionId', sessionId)
    .limit(1);
  if (existing && existing.length > 0) {
    const details = (existing[0] as { details?: Record<string, unknown> }).details || {};
    return {
      ok: true,
      skipped: true,
      transactionHash: typeof details.transaction === 'string' ? details.transaction : undefined,
      recordHash: typeof details.recordHash === 'string' ? details.recordHash : undefined,
    };
  }

  const [{ data: decisions }, { data: sources }] = await Promise.all([
    supabase
      .from('citation_decisions')
      .select('source_id, reasoning')
      .eq('session_id', sessionId),
    (async () => {
      const citedIds = [
        ...new Set(((session.result as { citationsUsed?: Array<{ id: string }> }).citationsUsed || []).map((c) => c.id)),
      ];
      if (citedIds.length === 0) return { data: [] as never[] };
      return supabase.from('sources').select('id, url, title, price_usdc').in('id', citedIds);
    })(),
  ]);

  const input: BuildRecordInput = {
    session: session as BuildRecordInput['session'],
    result: session.result as BuildRecordInput['result'],
    decisions: (decisions || []) as BuildRecordInput['decisions'],
    sources: (sources || []) as BuildRecordInput['sources'],
  };
  const record = buildCanonicalRecord(input);
  const recordHash = hashCanonicalRecord(record);
  const payload = buildAnchorPayload(sessionId, recordHash);

  const config = getAnchorConfig();
  if (!config) {
    await supabase.from('audit_events').insert({
      event_type: ANCHOR_EVENT_TYPE,
      details: { sessionId, recordHash, status: 'failed', reason: 'anchor_not_configured' },
    });
    return { ok: false, reason: 'anchor_not_configured' };
  }

  // Serialize submissions in-process (nonce safety) and await the chain, so
  // the audit row is only written once the anchor is final.
  const run = anchorChain.then(async (): Promise<AnchorAttempt> => {
    let submission: AnchorSubmission;
    try {
      submission = await submitAnchor(config, payload);
    } catch (e: unknown) {
      const reason = (e as Error)?.message || String(e);
      await supabase.from('audit_events').insert({
        event_type: ANCHOR_EVENT_TYPE,
        details: { sessionId, recordHash, status: 'failed', reason },
      });
      console.error(`Anchor failed for session ${sessionId}:`, reason);
      return { ok: false, reason, recordHash };
    }
    await supabase.from('audit_events').insert({
      event_type: ANCHOR_EVENT_TYPE,
      details: {
        sessionId,
        recordHash,
        status: 'confirmed',
        transaction: submission.transactionHash,
        blockHash: submission.blockHash,
        energyCost: submission.energyCost,
      },
    });
    // Mirror the anchor reference onto the stored result so the verify
    // endpoint (and any reader of the session) finds it without a second
    // table lookup.
    const mirrored = {
      ...(session.result as Record<string, unknown>),
      anchor: {
        transaction: submission.transactionHash,
        recordHash,
        blockHash: submission.blockHash,
        energyCost: submission.energyCost,
        explorer: `${ANCHOR_EXPLORER_BASE}${submission.transactionHash}`,
      },
    };
    await supabase
      .from('research_sessions')
      .update({ result: mirrored })
      .eq('id', sessionId);
    return {
      ok: true,
      transactionHash: submission.transactionHash,
      recordHash,
      energyCost: submission.energyCost,
    };
  });
  // Keep the chain alive after failures: a rejected link would serialize
  // every later anchor behind a rejection.
  anchorChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

// Queue anchoring to run after the research response is sent. The answer is
// never delayed or blocked by anchoring; a failure is recorded in
// audit_events (fail-visible) and never thrown to the caller.
export function queueResearchAnchor(sessionId: string): void {
  try {
    after(async () => {
      try {
        await anchorSessionResult(sessionId);
      } catch (e) {
        console.error(`Anchor failed for session ${sessionId}:`, e);
      }
    });
  } catch {
    // after() is only available inside request handling (e.g. not in unit
    // tests): fall back to fire-and-forget so anchoring still happens.
    anchorSessionResult(sessionId).catch((e) => {
      console.error(`Anchor failed for session ${sessionId}:`, e);
    });
  }
}

// Rebuild the expected anchor payload for a session (used by the verify
// endpoint). Returns null when the session has no stored result.
export async function expectedAnchorForSession(
  sessionId: string
): Promise<{ record: ReturnType<typeof buildCanonicalRecord>; recordHash: string; payload: Buffer } | null> {
  const supabase = createAdminClient();
  const { data: session, error } = await supabase
    .from('research_sessions')
    .select('id, query, created_at, network, budget_usdc, payer_address, funding_transaction_id, status, result')
    .eq('id', sessionId)
    .single();
  if (error || !session || !session.result || typeof session.result !== 'object') {
    return null;
  }
  const [{ data: decisions }, { data: sources }] = await Promise.all([
    supabase
      .from('citation_decisions')
      .select('source_id, reasoning')
      .eq('session_id', sessionId),
    (async () => {
      const citedIds = [
        ...new Set(((session.result as { citationsUsed?: Array<{ id: string }> }).citationsUsed || []).map((c) => c.id)),
      ];
      if (citedIds.length === 0) return { data: [] as never[] };
      return supabase.from('sources').select('id, url, title, price_usdc').in('id', citedIds);
    })(),
  ]);
  const record = buildCanonicalRecord({
    session: session as BuildRecordInput['session'],
    result: session.result as BuildRecordInput['result'],
    decisions: (decisions || []) as BuildRecordInput['decisions'],
    sources: (sources || []) as BuildRecordInput['sources'],
  });
  const recordHash = hashCanonicalRecord(record);
  return { record, recordHash, payload: buildAnchorPayload(sessionId, recordHash) };
}

export { parseAnchorPayload };
