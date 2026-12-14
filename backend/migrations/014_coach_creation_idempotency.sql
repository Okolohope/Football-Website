BEGIN;

CREATE TABLE IF NOT EXISTS coach_squad_creation_requests (
  coach_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key UUID NOT NULL,
  request_fingerprint TEXT NOT NULL
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  squad_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (coach_user_id, idempotency_key),
  UNIQUE (squad_id),
  CONSTRAINT coach_squad_creation_requests_squad_fk
    FOREIGN KEY (squad_id) REFERENCES squads(id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS coach_player_preregistration_requests (
  coach_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key UUID NOT NULL,
  request_fingerprint TEXT NOT NULL
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  player_user_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (coach_user_id, idempotency_key),
  UNIQUE (player_user_id),
  CONSTRAINT coach_player_preregistration_requests_player_fk
    FOREIGN KEY (player_user_id) REFERENCES users(id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);

COMMIT;
