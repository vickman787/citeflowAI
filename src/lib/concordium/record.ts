// Canonical research record + anchor payload (pure — no @/ imports, no I/O).
//
// The record is what gets hashed and anchored on Concordium. The full answer
// text and source chunk content are deliberately NOT in it (only the answer
// hash) — privacy + the 256-byte registerData limit. Anyone holding the record
// (from the verify endpoint) can recompute the hash offline; anyone holding
// only the chain bytes can confirm the fingerprint matches.
//
// Hash input: SHA-256 over the UTF-8 bytes of the stable-stringified record
// (recursive key sort, fixed field set).

import { createHash } from 'node:crypto';

export const ANCHOR_PAYLOAD_VERSION = 'CF1';
export const ANCHOR_PAYLOAD_MAX_BYTES = 256;

export interface CanonicalCitation {
  sourceId: string;
  url: string;
  title: string;
  priceUsdc: string;
  payoutTxHash: string | null;
  payoutStatus: string;
  groundingScore: number | null;
}

export interface CanonicalRecord {
  v: number;
  kind: string;
  sessionId: string;
  query: string;
  createdAt: string;
  network: string;
  payment: {
    rail: string;
    payer: string;
    amount: string;
    currency: string;
    txHash: string | null;
  };
  citations: CanonicalCitation[];
  answerSha256: string;
  status: string;
  refunded: boolean;
  refundReason: string | null;
  // Refund evidence, present only when a refund was confirmed paid.
  // Omitted entirely otherwise, so records without a refund hash exactly
  // as before (including already-anchored ones).
  refundTxHash?: string;
  settlementCheckedAt?: string;
}

// JSON with recursively sorted keys, so the same record always serializes to
// the same bytes. Numbers stay numbers; undefined fields are dropped.
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

// The grounding-audit row's reasoning starts with "[Grounding Verified: X.XX]"
// or "[Grounding Rejected: X.XX]". Extract the score; null when the row is a
// relevance-evaluation row or the format is unexpected.
export function parseGroundingScore(reasoning: string | null | undefined): number | null {
  if (!reasoning) return null;
  const m = reasoning.match(/^\[Grounding (?:Verified|Rejected): ([0-9]*\.?[0-9]+)\]/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

export interface SessionRow {
  id: string;
  query: string;
  created_at: string;
  network: string | null;
  budget_usdc?: number | string | null;
  payer_address: string | null;
  funding_transaction_id: string | null;
  status: string;
}

export interface StoredResult {
  answer?: string;
  citationsUsed?: Array<{ id: string; title?: string; url?: string }>;
  purchasedSources?: Array<{
    id: string;
    title?: string;
    url?: string;
    paymentStatus?: string;
    receipt?: { txHash?: string | null } | null;
  }>;
  refunded?: boolean;
  refundReason?: string | null;
}

export interface DecisionRow {
  source_id: string;
  reasoning: string | null;
}

export interface SourceRow {
  id: string;
  url: string;
  title: string | null;
  price_usdc: number | string | null;
}

export interface BuildRecordInput {
  session: SessionRow;
  result: StoredResult;
  decisions: DecisionRow[];
  sources: SourceRow[];
  // Refund evidence from the authoritative pending_refunds row, when a
  // refund was confirmed paid. Absent otherwise.
  refundTxHash?: string;
  settlementCheckedAt?: string;
}

export function buildCanonicalRecord(input: BuildRecordInput): CanonicalRecord {
  const { session, result, decisions, sources } = input;
  const isConcordium = session.network === 'concordium-testnet';
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const payoutById = new Map(
    (result.purchasedSources || []).map((p) => [p.id, p])
  );

  const citations: CanonicalCitation[] = (result.citationsUsed || []).map((c) => {
    const source = sourceById.get(c.id);
    const payout = payoutById.get(c.id);
    // The grounding-audit row for this source (there are two decision rows
    // per source: relevance evaluation, then the grounding audit).
    let groundingScore: number | null = null;
    for (const d of decisions) {
      if (d.source_id !== c.id) continue;
      const s = parseGroundingScore(d.reasoning);
      if (s !== null) groundingScore = s;
    }
    return {
      sourceId: c.id,
      url: source?.url ?? c.url ?? '',
      title: source?.title ?? c.title ?? '',
      priceUsdc:
        source?.price_usdc === null || source?.price_usdc === undefined
          ? '0'
          : String(source.price_usdc),
      payoutTxHash: payout?.receipt?.txHash ?? null,
      payoutStatus: payout?.paymentStatus ?? 'unknown',
      groundingScore,
    };
  });

  return {
    v: 1,
    kind: 'citeflow-research-record',
    sessionId: session.id,
    query: session.query,
    createdAt: session.created_at,
    network: session.network || 'arc-testnet',
    payment: {
      // The two Arc rails (EIP-3009 and Gateway) are not distinguishable from
      // the stored data, and the distinction does not change the
      // accountability story: both are x402/USDC. Concordium is distinct.
      rail: isConcordium ? 'concordium-x402' : 'arc-x402',
      payer: session.payer_address ?? '',
      amount: isConcordium ? '1' : String(session.budget_usdc ?? '1'),
      currency: isConcordium ? 'CCD' : 'USDC',
      txHash: session.funding_transaction_id ?? null,
    },
    citations,
    answerSha256: sha256Hex(result.answer ?? ''),
    status: session.status,
    refunded: result.refunded === true,
    refundReason: result.refundReason ?? null,
    // Refund evidence only when a refund was confirmed paid. Spread
    // conditionally (rather than assigning undefined) so the keys are
    // absent from the record — and therefore from the hash — otherwise.
    ...(input.refundTxHash ? { refundTxHash: input.refundTxHash } : {}),
    ...(input.settlementCheckedAt
      ? { settlementCheckedAt: input.settlementCheckedAt }
      : {}),
  };
}

export function hashCanonicalRecord(record: CanonicalRecord): string {
  return sha256Hex(stableStringify(record));
}

// A record is only anchorable once every payment in it is confirmed
// on-chain. A paid citation whose payout hash is still null, or a researcher
// payment with no tx hash while citations were paid, means the money is
// still in flight — anchoring now would freeze an empty hash into the record
// forever. 'failed' citations are excluded: their payment definitively
// failed, so no hash will ever arrive and the record is honest as-is.
export function recordHasUnconfirmedPayments(record: CanonicalRecord): boolean {
  if (
    record.citations.some(
      (c) =>
        Number(c.priceUsdc) > 0 &&
        c.payoutTxHash === null &&
        c.payoutStatus !== 'failed'
    )
  ) {
    return true;
  }
  if (record.citations.length > 0 && record.payment.txHash === null) {
    return true;
  }
  return false;
}

// Anchor payload: `CF1:<session-uuid>:<64-hex sha256>` — 105 bytes, well
// under the 256-byte registerData limit. The UUID is the locator (from the
// chain bytes alone a verifier knows which record to fetch); the hash is
// the fingerprint.
export function buildAnchorPayload(sessionId: string, recordHash: string): Buffer {
  const text = `${ANCHOR_PAYLOAD_VERSION}:${sessionId}:${recordHash}`;
  const buf = Buffer.from(text, 'utf-8');
  if (buf.length > ANCHOR_PAYLOAD_MAX_BYTES) {
    throw new Error(`Anchor payload too large: ${buf.length} bytes (max ${ANCHOR_PAYLOAD_MAX_BYTES})`);
  }
  return buf;
}

export function parseAnchorPayload(
  bytes: Buffer
): { version: string; sessionId: string; recordHash: string } | null {
  const text = bytes.toString('utf-8');
  const m = text.match(/^([A-Za-z0-9]+):([0-9a-f-]{36}):([0-9a-f]{64})$/);
  if (!m) return null;
  return { version: m[1], sessionId: m[2], recordHash: m[3] };
}
