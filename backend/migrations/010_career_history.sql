BEGIN;

CREATE TABLE IF NOT EXISTS career_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  squad_id UUID REFERENCES squads(id) ON DELETE SET NULL,
  membership_type TEXT NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  matches INTEGER NOT NULL DEFAULT 0,
  goals INTEGER NOT NULL DEFAULT 0,
  assists INTEGER NOT NULL DEFAULT 0,
  average_rating NUMERIC(4,2)
);

CREATE INDEX IF NOT EXISTS career_history_player_joined_idx
  ON career_history(player_id, joined_at DESC);

COMMIT;
