BEGIN;

ALTER TABLE tournament_fixtures
    ADD COLUMN IF NOT EXISTS match_label TEXT,
    ADD COLUMN IF NOT EXISTS loser_next_match_id UUID
        REFERENCES tournament_fixtures(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS loser_next_match_slot TEXT
        CHECK (loser_next_match_slot IN ('HOME', 'AWAY'));

ALTER TABLE tournament_fixtures
    DROP CONSTRAINT IF EXISTS tournament_fixtures_stage_check,
    ADD CONSTRAINT tournament_fixtures_stage_check
        CHECK (stage IN ('LEAGUE', 'GROUP', 'KNOCKOUT', 'THIRD_PLACE'));

ALTER TABLE tournament_fixtures
    DROP CONSTRAINT IF EXISTS tournament_fixtures_status_check,
    ADD CONSTRAINT tournament_fixtures_status_check
        CHECK (status IN ('SCHEDULED', 'LIVE', 'COMPLETED'));

COMMIT;
