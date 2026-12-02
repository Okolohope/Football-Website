BEGIN;

CREATE TABLE IF NOT EXISTS coach_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  coach_uuid TEXT NOT NULL UNIQUE,
  coach_type TEXT NOT NULL,
  region_state TEXT,
  bio TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT coach_profiles_uuid_format_check
    CHECK (coach_uuid ~ '^ELC-[0-9]{4}$'),
  CONSTRAINT coach_profiles_type_check
    CHECK (coach_type IN ('HEAD_COACH', 'ASSISTANT_COACH'))
);

WITH missing_profiles AS (
  SELECT c.id AS profile_id,
         u.id AS user_id,
         c.created_at,
         ROW_NUMBER() OVER (ORDER BY c.created_at, c.id) AS sequence
  FROM coaches c
  JOIN users u ON u.clerk_id = c.clerk_user_id
  WHERE u.role = 'COACH'
    AND NOT EXISTS (
      SELECT 1 FROM coach_profiles cp WHERE cp.user_id = u.id
    )
), last_code AS (
  SELECT COALESCE(MAX(SUBSTRING(coach_uuid FROM 5)::INTEGER), 999)::INTEGER AS value
  FROM coach_profiles
)
INSERT INTO coach_profiles (id, user_id, coach_uuid, coach_type, created_at)
SELECT missing_profiles.profile_id,
       missing_profiles.user_id,
       'ELC-' || LPAD((last_code.value + missing_profiles.sequence)::TEXT, 4, '0'),
       'HEAD_COACH',
       missing_profiles.created_at
FROM missing_profiles
CROSS JOIN last_code
ON CONFLICT (user_id) DO NOTHING;

ALTER TABLE users ADD COLUMN IF NOT EXISTS region_state TEXT;

ALTER TABLE squads
  ADD COLUMN IF NOT EXISTS age_category TEXT,
  ADD COLUMN IF NOT EXISTS logo_url TEXT,
  ADD COLUMN IF NOT EXISTS head_coach_id UUID REFERENCES users(id) ON DELETE RESTRICT;
UPDATE squads s
SET head_coach_id = u.id
FROM coaches c
JOIN users u ON u.clerk_id = c.clerk_user_id
WHERE s.head_coach_id IS NULL
  AND s.coach_id = c.id
  AND u.role = 'COACH';

UPDATE squads s
SET head_coach_id = s.coach_id
WHERE s.head_coach_id IS NULL
  AND EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = s.coach_id AND u.role = 'COACH'
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.squads'::regclass
      AND conname = 'squads_age_category_check'
  ) THEN
    ALTER TABLE squads ADD CONSTRAINT squads_age_category_check
      CHECK (
        age_category IS NULL OR age_category IN (
          'U9', 'U10', 'U11', 'U12', 'U13', 'U14', 'U15', 'U16',
          'U17', 'U18', 'U19', 'U20', 'U21', 'OPEN_SENIOR'
        )
      );
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS coach_profiles_uuid_prefix_created_idx
  ON coach_profiles(LOWER(coach_uuid), created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS users_username_prefix_created_idx
  ON users(LOWER(username), created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS users_player_uuid_prefix_idx
  ON users(player_uuid text_pattern_ops);
CREATE INDEX IF NOT EXISTS users_role_region_created_idx
  ON users(role, region_state, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS users_role_region_lower_created_idx
  ON users(role, LOWER(region_state), created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS squads_head_coach_created_idx
  ON squads(head_coach_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS squads_category_region_created_idx
  ON squads(age_category, region_state, created_at DESC, id DESC);

ALTER TABLE squad_memberships
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS squad_id UUID REFERENCES squads(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS membership_type TEXT DEFAULT 'PRIMARY',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS is_top_eleven BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS loan_end_date DATE,
  ADD COLUMN IF NOT EXISTS parent_squad_id UUID REFERENCES squads(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS squad_membership_one_active_captain
  ON squad_memberships(squad_id)
  WHERE role = 'CAPTAIN' AND status = 'ACTIVE' AND squad_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS squad_memberships_squad_status_created_idx
  ON squad_memberships(squad_id, status, joined_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS squad_memberships_user_status_created_idx
  ON squad_memberships(user_id, status, joined_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS squad_memberships_one_active_primary
  ON squad_memberships(user_id)
  WHERE membership_type = 'PRIMARY' AND status = 'ACTIVE' AND user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS squad_memberships_one_active_loan
  ON squad_memberships(user_id)
  WHERE membership_type = 'LOAN' AND status = 'ACTIVE' AND user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS squad_memberships_one_active_university
  ON squad_memberships(user_id)
  WHERE membership_type = 'UNIVERSITY' AND status = 'ACTIVE' AND user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS squad_staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  squad_id UUID NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
  coach_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('HEAD_COACH', 'ASSISTANT_COACH')),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'ACTIVE', 'DECLINED')),
  invited_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (squad_id, coach_user_id)
);
INSERT INTO squad_staff (squad_id, coach_user_id, role, status, invited_by, created_at)
SELECT id, head_coach_id, 'HEAD_COACH', 'ACTIVE', head_coach_id, created_at
FROM squads
WHERE head_coach_id IS NOT NULL
ON CONFLICT (squad_id, coach_user_id) DO NOTHING;
CREATE INDEX IF NOT EXISTS squad_staff_coach_role_status_created_idx
  ON squad_staff(coach_user_id, role, status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS squad_staff_squad_status_created_idx
  ON squad_staff(squad_id, status, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS squad_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  squad_id UUID NOT NULL REFERENCES squads(id) ON DELETE CASCADE,
  player_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by_coach_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  membership_type TEXT NOT NULL
    CHECK (membership_type IN ('PRIMARY', 'LOAN', 'UNIVERSITY')),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS squad_invites_player_status_created_idx
  ON squad_invites(player_user_id, status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS squad_invites_squad_status_created_idx
  ON squad_invites(squad_id, status, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS squad_invites_one_pending_player
  ON squad_invites(squad_id, player_user_id)
  WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS squad_lineups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  squad_id UUID NOT NULL UNIQUE REFERENCES squads(id) ON DELETE CASCADE,
  formation TEXT NOT NULL,
  positions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE player_match_ratings
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS match_rating NUMERIC(3,1),
  ADD COLUMN IF NOT EXISTS recorded_by UUID REFERENCES users(id) ON DELETE RESTRICT;
UPDATE player_match_ratings
SET user_id = player_id,
    match_rating = ROUND(rating::NUMERIC, 1)
WHERE user_id IS NULL AND player_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS player_match_ratings_user_squad_created_idx
  ON player_match_ratings(user_id, squad_id, created_at DESC, id DESC);

COMMIT;
