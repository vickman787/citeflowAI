-- Revoked-source state for the payout-time ownership re-check (tester fix 1).
--
-- Until now a source was either 'extracted' or something else, and nothing
-- ever flipped a live source back out of 'extracted' when its ownership
-- proof was removed. The claim RPC already excludes any non-'extracted'
-- source, so adding the state is enough to block future claims; the
-- application code also re-checks the live proof at payout time and calls
-- revoke_source() when the proof is gone.
--
-- Additive only: two nullable columns + one service_role RPC. Safe to run
-- on a populated table, no data migration required. Apply before deploying
-- the tester-fixes code that writes revoked_at / revoked_reason (the code
-- falls back to a status-only flip until this lands, but the audit columns
-- are lost without it).

ALTER TABLE public.sources
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_reason TEXT;

CREATE OR REPLACE FUNCTION public.revoke_source(p_source_id UUID, p_reason TEXT DEFAULT 'ownership proof removed')
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.sources
     SET status = 'revoked',
         revoked_at = now(),
         revoked_reason = p_reason
   WHERE id = p_source_id;
END $$;

REVOKE ALL ON FUNCTION public.revoke_source(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_source(UUID, TEXT) TO service_role;
