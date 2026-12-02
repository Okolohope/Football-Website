BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_roster_placeholder BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pre_registered_name BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_player_uuid_check,
  DROP CONSTRAINT IF EXISTS users_player_uuid_format_check,
  ADD CONSTRAINT users_player_uuid_format_check
    CHECK (
      player_uuid IS NULL
      OR player_uuid ~ '^ELE[0-9]{4,5}$'
      OR player_uuid ~ '^ELE[A-F0-9]{32}$'
    );

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_roster_placeholder_check,
  ADD CONSTRAINT users_roster_placeholder_check
    CHECK (
      NOT is_roster_placeholder
      OR (role = 'PLAYER' AND player_uuid IS NOT NULL AND onboarded = FALSE)
    );

COMMIT;
