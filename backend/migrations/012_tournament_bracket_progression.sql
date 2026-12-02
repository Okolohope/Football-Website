BEGIN;

ALTER TABLE tournaments
    ADD COLUMN IF NOT EXISTS knockout_rule TEXT NOT NULL DEFAULT 'TOP_TWO'
        CHECK (knockout_rule IN ('TOP_TWO', 'TOP_TWO_PLUS_THIRDS'));

ALTER TABLE tournament_fixtures
    ALTER COLUMN home_team_id DROP NOT NULL,
    ALTER COLUMN away_team_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS home_placeholder TEXT,
    ADD COLUMN IF NOT EXISTS away_placeholder TEXT,
    ADD COLUMN IF NOT EXISTS next_match_id UUID REFERENCES tournament_fixtures(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS next_match_slot TEXT
        CHECK (next_match_slot IN ('HOME', 'AWAY')),
    ADD COLUMN IF NOT EXISTS home_penalties INTEGER CHECK (home_penalties IS NULL OR home_penalties >= 0),
    ADD COLUMN IF NOT EXISTS away_penalties INTEGER CHECK (away_penalties IS NULL OR away_penalties >= 0),
    ADD COLUMN IF NOT EXISTS winner_team_id UUID REFERENCES tournament_teams(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS extra_time BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS motm_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    DROP CONSTRAINT IF EXISTS tournament_fixtures_penalties_pair_check,
    ADD CONSTRAINT tournament_fixtures_penalties_pair_check
        CHECK ((home_penalties IS NULL) = (away_penalties IS NULL));

UPDATE tournament_fixtures
SET is_locked = TRUE
WHERE status = 'COMPLETED';

ALTER TABLE tournament_match_events
    ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES tournament_teams(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS tournament_fixtures_next_match_idx
    ON tournament_fixtures(next_match_id)
    WHERE next_match_id IS NOT NULL;

COMMIT;
