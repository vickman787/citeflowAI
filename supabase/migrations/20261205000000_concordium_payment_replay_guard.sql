-- Atomic replay protection for the Concordium x402 agent payment rail
-- (testnet, sponsored CCD payments to /api/agent/research).
--
-- Each signed V1 sponsored transaction carries a sender account + account nonce
-- and may only ever fund one research session. The route checks for prior use
-- before serving, but check-then-insert is not race-free; these partial unique
-- indexes are the atomic backstops. When the route's insert hits one it
-- returns HTTP 409 instead of paying creators twice.
--
-- Two indexes: one on (sender, nonce) for the claim recorded after verify,
-- one on the settlement transaction hash recorded after settle. Rows without a
-- transaction hash yet (NULL) never conflict with each other.
--
-- Safe to run on a populated table: partial indexes over new event types with
-- no existing rows, no data migration required.
CREATE UNIQUE INDEX IF NOT EXISTS audit_events_agent_concordium_sender_nonce_key
  ON public.audit_events ((details->>'sender'), (details->>'nonce'))
  WHERE event_type = 'agent_concordium_payment_used';

CREATE UNIQUE INDEX IF NOT EXISTS audit_events_agent_concordium_transaction_key
  ON public.audit_events ((details->>'transaction'))
  WHERE event_type = 'agent_concordium_payment_used';
