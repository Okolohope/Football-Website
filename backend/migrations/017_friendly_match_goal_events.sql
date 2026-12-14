BEGIN;

ALTER TABLE friendly_matches
  ADD COLUMN goal_events_status TEXT NOT NULL DEFAULT 'NOT_ENTERED'
    CHECK (goal_events_status IN ('NOT_ENTERED', 'COMPLETE'));

CREATE TABLE friendly_match_goal_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  friendly_match_id UUID NOT NULL
    REFERENCES friendly_matches(id) ON DELETE CASCADE,
  team_side TEXT NOT NULL
    CHECK (team_side IN ('HOME', 'AWAY')),
  scorer_name TEXT NOT NULL
    CHECK (char_length(btrim(scorer_name)) BETWEEN 1 AND 120),
  assist_name TEXT
    CHECK (
      assist_name IS NULL
      OR char_length(btrim(assist_name)) BETWEEN 1 AND 120
    ),
  event_order INTEGER NOT NULL CHECK (event_order >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT friendly_match_goal_events_match_order_key
    UNIQUE (friendly_match_id, event_order)
);

CREATE INDEX friendly_match_goal_events_match_side_idx
  ON friendly_match_goal_events(friendly_match_id, team_side);

COMMIT;
