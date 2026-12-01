BEGIN;

WITH missing_profiles AS (
  SELECT u.id AS user_id,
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
INSERT INTO coach_profiles (user_id, coach_uuid, coach_type, created_at)
SELECT missing_profiles.user_id,
       'ELC-' || LPAD((last_code.value + missing_profiles.sequence)::TEXT, 4, '0'),
       'HEAD_COACH',
       missing_profiles.created_at
FROM missing_profiles
CROSS JOIN last_code
ON CONFLICT (user_id) DO NOTHING;

COMMIT;
