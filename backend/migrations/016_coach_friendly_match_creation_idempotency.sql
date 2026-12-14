BEGIN;

CREATE TABLE IF NOT EXISTS coach_friendly_match_creation_requests (
  coach_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key UUID NOT NULL,
  request_fingerprint TEXT NOT NULL
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  friendly_match_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (coach_user_id, idempotency_key),
  UNIQUE (friendly_match_id),
  CONSTRAINT coach_friendly_match_creation_requests_match_fk
    FOREIGN KEY (friendly_match_id) REFERENCES friendly_matches(id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);

COMMIT;
