BEGIN;

ALTER TABLE player_profiles
  ADD COLUMN IF NOT EXISTS position_detail TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS squad_roster_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  squad_id UUID NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claim_code_hash TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 80),
  primary_position TEXT NOT NULL
    CHECK (primary_position IN ('Forward', 'Midfielder', 'Defender', 'Goalkeeper')),
  position_detail TEXT NOT NULL
    CHECK (position_detail IN (
      'GK', 'LB', 'CB', 'RB', 'LWB', 'RWB', 'CDM', 'CM', 'CAM',
      'LM', 'RM', 'LW', 'RW', 'SS', 'CF', 'ST'
    )),
  membership_type TEXT NOT NULL DEFAULT 'PRIMARY'
    CHECK (membership_type IN ('PRIMARY', 'LOAN', 'UNIVERSITY')),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'CLAIMED', 'REVOKED')),
  claimed_by_user_id UUID UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '30 days',
  claimed_at TIMESTAMPTZ,
  CHECK (
    (status = 'CLAIMED' AND claimed_by_user_id IS NOT NULL AND claimed_at IS NOT NULL)
    OR status <> 'CLAIMED'
  )
);

CREATE INDEX IF NOT EXISTS squad_roster_claims_squad_status_idx
  ON squad_roster_claims(squad_id, status, created_at DESC);

COMMIT;
