-- Concordium-paid sessions can reserve + claim Arc creator payouts.
--
-- Why: a Concordium-paid research session is stored with
-- research_sessions.network = 'concordium-testnet' (the payment rail), but
-- the corpus and the creator payouts live on Arc, so the app reserves and
-- claims with p_network = 'arc-testnet'. Both RPCs below required the
-- session row's network to equal p_network, so every grounded
-- Concordium-paid answer failed at the payout reservation with
-- 'Session/source unavailable' and the answer was withheld (live-proven
-- 2026-12-06: 2 creator payouts failed on a Concordium-paid call).
--
-- Fix: the session-network check accepts a 'concordium-testnet' session
-- only when the payout network is 'arc-testnet'. A mainnet Arc payout
-- still requires an 'arc-mainnet' session, and a testnet Arc payout still
-- requires an 'arc-testnet' session — the Concordium allowance is scoped
-- to the testnet Arc payout rail, which is the only one the Concordium
-- port uses. The payout rail itself (payment_authorizations.network,
-- treasury_limits, the recipient wallet) stays 'arc-testnet'; only the
-- session lookup is relaxed.
--
-- Apply in the Supabase SQL editor for project citeflow. Idempotent:
-- CREATE OR REPLACE FUNCTION, safe to re-run.

CREATE OR REPLACE FUNCTION public.reserve_license_authorization(
  p_session_id UUID, p_source_id UUID, p_network TEXT,
  p_authorization_id TEXT, p_daily_limit NUMERIC)
RETURNS NUMERIC LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_price NUMERIC; v_budget NUMERIC; v_spent NUMERIC; v_daily_spent NUMERIC; v_limit NUMERIC;
BEGIN
  IF p_network NOT IN ('arc-testnet','arc-mainnet') OR p_daily_limit <= 0 THEN
    RAISE EXCEPTION 'Invalid network or treasury limit';
  END IF;
  SELECT budget_usdc INTO v_budget FROM public.research_sessions
   WHERE id = p_session_id
     AND (network = p_network OR (p_network = 'arc-testnet' AND network = 'concordium-testnet'))
     AND status = 'active' FOR UPDATE;
  SELECT price_usdc INTO v_price FROM public.sources
   WHERE id = p_source_id AND network = p_network AND status = 'extracted';
  IF v_budget IS NULL OR v_price IS NULL OR v_price <= 0 THEN RAISE EXCEPTION 'Session/source unavailable'; END IF;

  INSERT INTO public.treasury_limits(date, network, daily_limit_usdc)
    VALUES (CURRENT_DATE, p_network, p_daily_limit)
    ON CONFLICT (date, network) DO NOTHING;
  SELECT spent_today_usdc, daily_limit_usdc INTO v_daily_spent, v_limit
    FROM public.treasury_limits WHERE date = CURRENT_DATE AND network = p_network FOR UPDATE;
  SELECT COALESCE(SUM(amount_usdc), 0) INTO v_spent FROM public.payment_authorizations
   WHERE session_id = p_session_id AND status <> 'failed';
  IF v_spent + v_price > v_budget THEN RAISE EXCEPTION 'Research session budget exceeded'; END IF;
  IF v_daily_spent + v_price > v_limit THEN RAISE EXCEPTION 'Treasury daily spending limit reached'; END IF;
  IF EXISTS (SELECT 1 FROM public.payment_authorizations WHERE session_id = p_session_id AND source_id = p_source_id) THEN
    RAISE EXCEPTION 'Source already authorized in this session';
  END IF;
  INSERT INTO public.payment_authorizations(session_id, source_id, authorization_id, amount_usdc, network, status)
    VALUES (p_session_id, p_source_id, p_authorization_id, v_price, p_network, 'pending');
  UPDATE public.treasury_limits SET spent_today_usdc = v_daily_spent + v_price
   WHERE date = CURRENT_DATE AND network = p_network;
  RETURN v_price;
END $$;

CREATE OR REPLACE FUNCTION public.claim_license_authorization(
  p_authorization_id TEXT, p_source_id UUID, p_network TEXT)
RETURNS TABLE(amount_usdc NUMERIC, recipient_wallet TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_amount NUMERIC; v_wallet TEXT;
BEGIN
  SELECT pa.amount_usdc, p.wallet_address INTO v_amount, v_wallet
    FROM public.payment_authorizations pa
    JOIN public.research_sessions rs ON rs.id = pa.session_id
    JOIN public.sources s ON s.id = pa.source_id
    JOIN public.creator_profiles cp ON cp.id = s.creator_id
    JOIN public.profiles p ON p.id = cp.user_id
   WHERE pa.authorization_id = p_authorization_id AND pa.source_id = p_source_id
     AND pa.network = p_network
     AND (rs.network = p_network OR (p_network = 'arc-testnet' AND rs.network = 'concordium-testnet'))
     AND rs.status = 'active' AND s.network = p_network
     AND s.status = 'extracted' AND pa.status = 'pending'
     AND pa.amount_usdc = s.price_usdc AND pa.amount_usdc > 0
   FOR UPDATE OF pa;
  IF v_amount IS NULL OR v_wallet IS NULL OR v_wallet !~* '^0x[0-9a-f]{40}$' THEN
    RAISE EXCEPTION 'Authorization is used, mismatched, or has no recipient';
  END IF;
  UPDATE public.payment_authorizations SET status = 'processing'
   WHERE authorization_id = p_authorization_id AND status = 'pending';
  RETURN QUERY SELECT v_amount, v_wallet;
END $$;
