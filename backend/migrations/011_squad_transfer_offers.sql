BEGIN;

CREATE TABLE IF NOT EXISTS squad_transfer_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_squad_id UUID REFERENCES squads(id) ON DELETE SET NULL,
  to_squad_id UUID NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
  offer_type TEXT NOT NULL
    CHECK (offer_type IN ('INVITE', 'LOAN', 'PERMANENT_TRANSFER', 'UNIVERSITY_INVITE')),
  loan_end_date DATE,
  player_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (player_status IN ('PENDING', 'ACCEPTED', 'DECLINED')),
  parent_coach_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (parent_coach_status IN ('PENDING', 'APPROVED', 'DECLINED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
