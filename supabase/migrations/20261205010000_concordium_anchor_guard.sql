-- Atomic idempotency for Concordium accountability anchors (testnet).
--
-- Each completed research session gets exactly one registerData anchor.
-- The route checks for an existing anchor row before anchoring, but
-- check-then-insert is not race-free; this partial unique index is the
-- atomic backstop. When the anchor insert hits it, the session is already
-- anchored and the attempt is skipped.
--
-- Safe to run on a populated table: partial index over a new event type with
-- no existing rows, no data migration required.
CREATE UNIQUE INDEX IF NOT EXISTS audit_events_agent_concordium_anchor_session_key
  ON public.audit_events ((details->>'sessionId'))
  WHERE event_type = 'agent_concordium_anchor';
