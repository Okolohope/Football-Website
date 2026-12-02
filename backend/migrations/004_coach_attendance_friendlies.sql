BEGIN;

-- Ensure training_sessions supports squad_id + created_by_coach_id cleanly
CREATE TABLE IF NOT EXISTS training_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    squad_id UUID NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
    created_by_coach_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    drills_description TEXT,
    scheduled_at TIMESTAMPTZ NOT NULL,
    location TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE training_sessions
    ADD COLUMN IF NOT EXISTS created_by_coach_id UUID REFERENCES users(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS drills_description TEXT,
    ADD COLUMN IF NOT EXISTS location TEXT;

CREATE INDEX IF NOT EXISTS training_sessions_squad_scheduled_idx
    ON training_sessions(squad_id, scheduled_at DESC, id DESC);

-- Two-Stage Training Attendance (Player RSVP vs. Coach Verification)
CREATE TABLE IF NOT EXISTS training_attendance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    player_rsvp TEXT NOT NULL DEFAULT 'NO_RESPONSE'
        CHECK (player_rsvp IN ('NO_RESPONSE', 'ATTENDING', 'LATE', 'NOT_ATTENDING')),
    player_reason TEXT,
    rsvp_updated_at TIMESTAMPTZ,
    coach_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
        CHECK (coach_status IN ('UNVERIFIED', 'VERIFIED_PRESENT', 'VERIFIED_LATE', 'VERIFIED_ABSENT')),
    verified_by_coach_id UUID REFERENCES users(id) ON DELETE SET NULL,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, user_id)
);

CREATE INDEX IF NOT EXISTS training_attendance_session_idx
    ON training_attendance(session_id, coach_status, player_rsvp);
CREATE INDEX IF NOT EXISTS training_attendance_user_idx
    ON training_attendance(user_id, created_at DESC, id DESC);

-- Standalone Friendly Matches (separate from Tournaments)
CREATE TABLE IF NOT EXISTS friendly_matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    home_squad_id UUID NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
    away_squad_id UUID REFERENCES squads(id) ON DELETE SET NULL,
    opponent_name TEXT,
    kickoff_at TIMESTAMPTZ NOT NULL,
    venue TEXT NOT NULL,
    home_score INTEGER CHECK (home_score IS NULL OR home_score >= 0),
    away_score INTEGER CHECK (away_score IS NULL OR away_score >= 0),
    status TEXT NOT NULL DEFAULT 'SCHEDULED'
        CHECK (status IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')),
    created_by_coach_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT friendly_matches_opponent_check
        CHECK (away_squad_id IS NOT NULL OR (opponent_name IS NOT NULL AND char_length(btrim(opponent_name)) >= 2))
);

CREATE INDEX IF NOT EXISTS friendly_matches_home_squad_idx
    ON friendly_matches(home_squad_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS friendly_matches_away_squad_idx
    ON friendly_matches(away_squad_id, created_at DESC, id DESC)
    WHERE away_squad_id IS NOT NULL;

COMMIT;