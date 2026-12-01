BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS role TEXT,
  ADD COLUMN IF NOT EXISTS onboarded BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'squad_memberships'
      AND column_name = 'user_id'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'squad_memberships'
      AND column_name = 'role'
  ) THEN
    EXECUTE '
      UPDATE users u
      SET role = ''COACH''
      WHERE u.role IS NULL
        AND EXISTS (
          SELECT 1
          FROM squad_memberships sm
          WHERE sm.user_id = u.id
            AND sm.role IN (''COACH'', ''ASSISTANT_COACH'')
        )
    ';
  END IF;

  IF to_regclass('public.coaches') IS NOT NULL THEN
    EXECUTE '
      UPDATE users u
      SET role = ''COACH''
      FROM coaches c
      WHERE u.role IS NULL
        AND c.clerk_user_id = u.clerk_id
    ';
  END IF;

  IF to_regclass('public.player_profiles') IS NOT NULL THEN
    EXECUTE '
      UPDATE users u
      SET onboarded = TRUE
      WHERE EXISTS (
        SELECT 1
        FROM player_profiles p
        WHERE p.user_id = u.clerk_id
      )
    ';
  END IF;

  IF to_regclass('public.coaches') IS NOT NULL THEN
    EXECUTE '
      UPDATE users u
      SET onboarded = TRUE
      FROM coaches c
      WHERE c.clerk_user_id = u.clerk_id
    ';
  END IF;
END;
$$;

UPDATE users SET role = 'PLAYER' WHERE role IS NULL;
UPDATE users SET player_uuid = NULL WHERE role = 'COACH';

ALTER TABLE users
  ALTER COLUMN role SET DEFAULT 'PLAYER',
  ALTER COLUMN role SET NOT NULL,
  ALTER COLUMN player_uuid DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.users'::regclass
      AND conname = 'users_role_check'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_role_check
      CHECK (role IN ('PLAYER', 'COACH'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.users'::regclass
      AND conname = 'users_role_player_uuid_check'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_role_player_uuid_check
      CHECK (
        (role = 'PLAYER' AND player_uuid IS NOT NULL)
        OR (role = 'COACH' AND player_uuid IS NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.users'::regclass
      AND conname = 'users_email_unique'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_email_unique UNIQUE (email);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION prevent_users_role_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'user role is immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_role_immutable ON users;
CREATE TRIGGER users_role_immutable
BEFORE UPDATE OF role ON users
FOR EACH ROW
EXECUTE FUNCTION prevent_users_role_change();

COMMIT;
