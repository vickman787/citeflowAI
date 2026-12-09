// Live ownership re-check for payout time + the verify endpoint.
//
// Registration proves ownership once (resolveOwningIdentity). That proof can
// go stale: a creator can delete the verification post, or the identity row
// can be removed. Paying from the stored source status alone would pay a
// source whose proof is gone. These checks re-read the live state right
// before the money moves (and right before a third party is told the record
// is valid) — the same reconcile-before-retry pattern the refund path uses.
//
// Tri-state on purpose: 'current' (proof still live), 'revoked' (proof gone
// or source no longer extracted), 'unknown' (could not determine — platform
// unreachable, unresolvable URL, DB error). Callers must never treat
// 'unknown' as 'revoked': unknown blocks the payout and leaves state alone
// so the retry job can try again later.

import { createAdminClient } from '@/utils/supabase/admin';
import {
  isArcUrl,
  isLensUrl,
  isXUrl,
  isYouTubeUrl,
  resolveArcPost,
  resolveByStructure,
  resolveLensPost,
  resolveXPost,
  resolveYouTubeVideo,
  type ResolvedIdentity,
} from '@/lib/verification/resolve';

export type OwnershipStatus = 'current' | 'revoked' | 'unknown';

// Aggregate human-readable reason for each aggregate status, for the public
// verify response. Revoked and unknown both fail closed for payment, but
// they mean different things: revoked = the proof is gone (the source
// stops being paid until it re-registers); unknown = the proof could not
// be read at check time (the payout is held for retry, the source is not
// marked revoked).
export const OWNERSHIP_REASONS: Record<OwnershipStatus, string> = {
  current: "All cited sources' ownership proofs are live.",
  revoked: "At least one cited source's ownership proof is no longer live.",
  unknown: 'Ownership of at least one cited source could not be determined.',
};

export interface SourceOwnershipRow {
  id: string;
  url: string;
  creator_id: string | null;
  status: string;
  network: string;
}

// Resolve the (platform, identifier) that owns a source URL, live. Pure
// structure resolution first; X / Arc / YouTube / Lens post URLs need a
// network fetch for the true author. Any fetch failure returns null — the
// caller reports 'unknown', never 'revoked'.
async function resolveIdentityLive(targetUrl: string): Promise<ResolvedIdentity | null> {
  const byStructure = resolveByStructure(targetUrl);
  if (byStructure) return byStructure;
  try {
    if (isXUrl(targetUrl)) {
      const { authorHandle } = await resolveXPost(targetUrl);
      return { platform: 'x', identifier: authorHandle };
    }
    if (isArcUrl(targetUrl)) {
      const { authorId } = await resolveArcPost(targetUrl);
      return { platform: 'arc', identifier: authorId };
    }
    if (isYouTubeUrl(targetUrl)) {
      const { channelHandle } = await resolveYouTubeVideo(targetUrl);
      return { platform: 'youtube', identifier: channelHandle };
    }
    if (isLensUrl(targetUrl)) {
      const { authorHandle } = await resolveLensPost(targetUrl);
      return { platform: 'lens', identifier: authorHandle };
    }
  } catch {
    return null;
  }
  return null;
}

export async function checkSourceOwnershipRow(
  row: SourceOwnershipRow,
  network: string
): Promise<OwnershipStatus> {
  // Anything that is not a live, extracted source is revoked for payout
  // purposes. The claim RPC already excludes non-'extracted' sources; this
  // also catches 'deleted' and any future non-live status.
  if (row.status !== 'extracted') return 'revoked';
  if (!row.creator_id) return 'unknown';
  const resolved = await resolveIdentityLive(row.url);
  if (!resolved) return 'unknown';
  let identity: { creator_id: string } | null;
  try {
    const db = createAdminClient();
    const { data, error } = await db
      .from('platform_identities')
      .select('creator_id')
      .eq('platform', resolved.platform)
      .eq('identifier', resolved.identifier)
      // Identity rows are keyed by the SOURCE's Arc network (arc-testnet /
      // arc-mainnet) — never by the payment rail. Callers may pass a payment
      // network such as 'concordium-testnet', which no identity row has, so
      // look up by the source row's own network instead.
      .eq('network', row.network)
      .maybeSingle();
    if (error) return 'unknown';
    identity = data;
  } catch {
    return 'unknown';
  }
  if (!identity) return 'revoked';
  return identity.creator_id === row.creator_id ? 'current' : 'revoked';
}

export async function checkSourceOwnership(
  sourceId: string,
  network: string
): Promise<OwnershipStatus> {
  const db = createAdminClient();
  const { data, error } = await db
    .from('sources')
    .select('id, url, creator_id, status, network')
    .eq('id', sourceId)
    .maybeSingle();
  if (error || !data) return 'unknown';
  return checkSourceOwnershipRow(data as SourceOwnershipRow, network);
}

// Batch check for a record's citations. current is true only when every
// cited source is still live, false when any is revoked, and null when the
// check itself was undeterminable (any 'unknown', none revoked). status
// says the same thing explicitly — 'current' | 'revoked' | 'unknown' —
// with a human-readable reason, so consumers of the public verify response
// do not have to infer that null means "could not determine". The payout
// path treats revoked and unknown differently (revoked marks the source
// revoked; unknown leaves state alone for retry), but both fail closed.
export async function checkOwnershipForCitations(
  sourceIds: string[],
  network: string
): Promise<{ current: boolean | null; status: OwnershipStatus; reason: string; checkedAt: string }> {
  const checkedAt = new Date().toISOString();
  const uniqueIds = [...new Set(sourceIds.filter(Boolean))];
  if (uniqueIds.length === 0) {
    return { current: true, status: 'current', reason: OWNERSHIP_REASONS.current, checkedAt };
  }
  const db = createAdminClient();
  const { data, error } = await db
    .from('sources')
    .select('id, url, creator_id, status, network')
    .in('id', uniqueIds);
  if (error || !data) {
    return { current: null, status: 'unknown', reason: OWNERSHIP_REASONS.unknown, checkedAt };
  }
  const byId = new Map((data as SourceOwnershipRow[]).map((s) => [s.id, s]));
  let sawUnknown = false;
  for (const id of uniqueIds) {
    const row = byId.get(id);
    if (!row) {
      sawUnknown = true;
      continue;
    }
    const status = await checkSourceOwnershipRow(row, network);
    if (status === 'revoked') {
      return { current: false, status: 'revoked', reason: OWNERSHIP_REASONS.revoked, checkedAt };
    }
    if (status === 'unknown') sawUnknown = true;
  }
  if (sawUnknown) {
    return { current: null, status: 'unknown', reason: OWNERSHIP_REASONS.unknown, checkedAt };
  }
  return { current: true, status: 'current', reason: OWNERSHIP_REASONS.current, checkedAt };
}

// Flip a source to the revoked state. Requires migration
// 20261209000100 (revoked_at / revoked_reason columns); until it is applied
// the update falls back to flipping the status alone — the claim RPC already
// excludes any non-'extracted' source, so the payout block still holds.
export async function revokeSource(sourceId: string, reason: string): Promise<void> {
  const db = createAdminClient();
  const { error } = await db
    .from('sources')
    .update({
      status: 'revoked',
      revoked_at: new Date().toISOString(),
      revoked_reason: reason,
    })
    .eq('id', sourceId);
  if (!error) return;
  if (/column .* does not exist/i.test(error.message)) {
    const { error: fallbackError } = await db
      .from('sources')
      .update({ status: 'revoked' })
      .eq('id', sourceId);
    if (fallbackError) throw new Error(`Could not revoke source: ${fallbackError.message}`);
    return;
  }
  throw new Error(`Could not revoke source: ${error.message}`);
}
