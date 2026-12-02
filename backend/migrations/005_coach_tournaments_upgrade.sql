BEGIN;

-- 1. Add ELV-xxxx unique tournament code & organizer user link to existing tournaments table
ALTER TABLE tournaments
    ADD COLUMN IF NOT EXISTS tournament_code TEXT UNIQUE,
    ADD COLUMN IF NOT EXISTS organiser_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;

-- Backfill organiser_user_id from coaches -> users
UPDATE tournaments t
SET organiser_user_id = u.id
FROM coaches c
JOIN users u ON u.clerk_id = c.clerk_user_id
WHERE t.organiser_user_id IS NULL
  AND t.organiser_coach_id = c.id;

-- Backfill unique ELV-xxxx codes for existing tournaments
WITH missing_codes AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS seq
    FROM tournaments
    WHERE tournament_code IS NULL
)
UPDATE tournaments t
SET tournament_code = 'ELV-' || LPAD((4000 + m.seq)::TEXT, 4, '0')
FROM missing_codes m
WHERE t.id = m.id;

CREATE INDEX IF NOT EXISTS tournaments_code_idx
    ON tournaments(LOWER(tournament_code));
CREATE INDEX IF NOT EXISTS tournaments_status_age_created_idx
    ON tournaments(status, age_category, created_at DESC, id DESC);

-- 2. Registered & Manually Added Tournament Teams
CREATE TABLE IF NOT EXISTS tournament_teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tournament_id UUID NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    squad_id UUID REFERENCES squads(id) ON DELETE SET NULL,
    manual_team_name TEXT,
    group_name TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    requested_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT tournament_teams_source_check
        CHECK (squad_id IS NOT NULL OR (manual_team_name IS NOT NULL AND char_length(btrim(manual_team_name)) >= 2))
);

CREATE UNIQUE INDEX IF NOT EXISTS tournament_teams_unique_squad
    ON tournament_teams(tournament_id, squad_id)
    WHERE squad_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tournament_teams_tournament_status_idx
    ON tournament_teams(tournament_id, status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS tournament_teams_squad_status_idx
    ON tournament_teams(squad_id, status)
    WHERE squad_id IS NOT NULL;

-- 3. Tournament Fixtures (League, Knockout, Groups + Knockout)
CREATE TABLE IF NOT EXISTS tournament_fixtures (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tournament_id UUID NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK (stage IN ('LEAGUE', 'GROUP', 'KNOCKOUT')),
    group_name TEXT,
    round_number INTEGER NOT NULL DEFAULT 1,
    home_team_id UUID NOT NULL REFERENCES tournament_teams(id) ON DELETE CASCADE,
    away_team_id UUID NOT NULL REFERENCES tournament_teams(id) ON DELETE CASCADE,
    kickoff_at TIMESTAMPTZ,
    venue TEXT,
    home_score INTEGER CHECK (home_score IS NULL OR home_score >= 0),
    away_score INTEGER CHECK (away_score IS NULL OR away_score >= 0),
    status TEXT NOT NULL DEFAULT 'SCHEDULED'
        CHECK (status IN ('SCHEDULED', 'COMPLETED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT tournament_fixtures_distinct_teams CHECK (home_team_id <> away_team_id)
);

CREATE INDEX IF NOT EXISTS tournament_fixtures_tournament_idx
    ON tournament_fixtures(tournament_id, stage, round_number, created_at DESC, id DESC);

-- 4. Match Goal / Assist Events (Powers Top Scorers & Assists)
CREATE TABLE IF NOT EXISTS tournament_match_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fixture_id UUID NOT NULL REFERENCES tournament_fixtures(id) ON DELETE CASCADE,
    player_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN ('GOAL', 'ASSIST')),
    minute INTEGER CHECK (minute IS NULL OR (minute BETWEEN 1 AND 130)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS tournament_match_events_fixture_idx
    ON tournament_match_events(fixture_id, event_type);
CREATE INDEX IF NOT EXISTS tournament_match_events_player_idx
    ON tournament_match_events(player_user_id, event_type);

COMMIT;