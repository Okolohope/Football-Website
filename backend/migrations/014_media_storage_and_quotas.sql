BEGIN;

ALTER TABLE posts
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

UPDATE posts
SET expires_at = created_at + INTERVAL '24 hours'
WHERE expires_at IS NULL;

ALTER TABLE posts
    ALTER COLUMN expires_at SET NOT NULL,
    ALTER COLUMN expires_at SET DEFAULT (NOW() + INTERVAL '24 hours');

CREATE INDEX IF NOT EXISTS posts_author_expires_idx
    ON posts(author_id, expires_at);

CREATE TABLE IF NOT EXISTS profile_clips (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL REFERENCES users(clerk_id) ON DELETE CASCADE,
    object_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    caption TEXT NOT NULL DEFAULT '',
    media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS profile_clips_user_created_idx
    ON profile_clips(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS media_upload_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL REFERENCES users(clerk_id) ON DELETE CASCADE,
    upload_type TEXT NOT NULL CHECK (upload_type IN ('clip', 'post')),
    object_key TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS media_upload_reservations_quota_idx
    ON media_upload_reservations(user_id, upload_type, expires_at);

COMMIT;
