-- Level 2: store the engine's payout breakdown for the customer and ops views.

ALTER TABLE claims ADD COLUMN payout_breakdown jsonb;

-- Concurrent-safe generated claim ids (CL-0200+) for customer filings.
-- The seed uses explicit ids (CL-01xx) and never touches this sequence.
CREATE SEQUENCE IF NOT EXISTS claim_claim_id_seq START 200;
