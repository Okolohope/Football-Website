# ELEVN Coach API

This is the Python/FastAPI service for coach profiles and squads. It is separate
from the Go player API, which remains in `backend/` and listens on port 8080.
The coach API listens on port 8000 and does not apply database migrations
automatically. Install the approved schema before database endpoints can return
records.

## Configuration

Coach settings are read only from `backend/coach/.env`; the Go service continues
to use its own `backend/.env`. The settings loader is `config.py`. Do not put
private values in `frontend/.env`, because Vite exposes `VITE_` variables to the
browser. Never commit either real `.env` file.

If `backend/coach/.env` does not exist, copy `.env.example` to `.env`. If it
already exists, edit it carefully rather than overwriting it. Set these values:

| Variable                | Obtain it from                                                    | Used by                                           |
| ----------------------- | ----------------------------------------------------------------- | ------------------------------------------------- |
| `DATABASE_URL`          | Neon Console, the intended project/database connection details    | `config.py`, then `database.py`                   |
| `CLERK_ISSUER_URL`      | The same Clerk instance configured by the frontend and player API | `config.py`, then `auth.py` to build the JWKS URL |
| `CLERK_SECRET_KEY`      | Clerk Dashboard, API keys (server-side secret key)               | `routes.py` to update coach onboarding metadata   |
| `FRONTEND_ORIGIN`       | The exact browser origin, such as `http://localhost:5173`         | `config.py`, then `main.py` CORS                  |
| `COACH_PORT`            | Use `8000` locally                                                | `config.py`, then `run.py`                        |
| `ELEVN_ADMIN_CLERK_IDS` | Comma-separated Clerk user IDs for trusted administrators        | `admin_routes.py` admin allowlist                |
| `AWS_ENDPOINT_URL_S3`   | Neon Console, Object Storage endpoint                             | `config.py`, then `storage.py`                    |
| `COACH_STORAGE_BUCKET`  | The exact separate coach-logo bucket name in Neon                 | `config.py`, then `storage.py`                    |
| `COACH_TOURNAMENT_STORAGE_BUCKET` | The separate private tournament-banner bucket in Neon     | `config.py`, then `storage.py`                    |
| `AWS_REGION`            | The Object Storage bucket/credential configuration                | `config.py`, then `storage.py`                    |
| `AWS_ACCESS_KEY_ID`     | Neon Object Storage access credentials                            | `config.py`, then `storage.py`                    |
| `AWS_SECRET_ACCESS_KEY` | Neon Object Storage access credentials                            | `config.py`, then `storage.py`                    |

Use the same Clerk issuer as the existing application; the backend fetches
`<issuer>/.well-known/jwks.json` to verify session-token signatures. The
server-only Clerk secret key updates `publicMetadata.onboarded` after coach
onboarding. Never put it in `frontend/.env` or expose it to Vite. Go's player
API and this service must use the same Clerk application and Neon database.
The database URL, Clerk secret key, and storage keys are secrets.

The repository currently identifies a `player-avatars` bucket for the Go
service. Do not put that bucket name in `COACH_STORAGE_BUCKET`; choose the actual
coach bucket in Neon and enter its exact name. Logo upload remains unavailable
until all five storage settings are configured together.
Tournament banner uploads also require `COACH_TOURNAMENT_STORAGE_BUCKET`; they
reuse the same server-side endpoint, region, and credentials as coach logos.
Keep both buckets private and grant the configured credentials access to each.

Use an exact origin in `FRONTEND_ORIGIN`: `http://localhost:5173` and
`http://127.0.0.1:5173` are different browser origins. CORS does not allow
wildcard origins.

## Run locally

From the repository's `backend` directory, create the isolated environment and
install coach-only dependencies:

```powershell
python -m venv coach/.venv
coach/.venv/Scripts/python.exe -m pip install -r coach/requirements.txt
```

After configuring `coach/.env`, start the service from the same `backend`
directory:

```powershell
coach/.venv/Scripts/python.exe -m coach.run
```

The health endpoint is `http://127.0.0.1:8000/healthz`; interactive API docs
are at `http://127.0.0.1:8000/docs`. Health confirms that the API process is
running, not that Neon or its tables are ready.

## API

- `POST /api/coaches/onboarding` creates a coach and first squad in one database
  transaction, marks the matching `users` row as onboarded only when its locked
  role is `COACH`, and syncs Clerk public metadata. It accepts the frontend's
  camelCase fields as multipart form values and an optional `teamLogo` file.
- `GET /api/coaches/me` returns the authenticated coach profile and squads.
- `POST /api/coaches/squads` creates another squad for the authenticated coach.
- `GET /api/coaches/squads` lists only the authenticated coach's squads and
  returns short-lived signed logo URLs when storage is configured.
- `POST /api/coaches/tournaments/{tournament_id}/banner` accepts a multipart
  field named `banner` for a draft owned by the authenticated coach. It accepts
  JPEG, PNG, and WebP files up to 5 MB and returns the saved tournament with a
  15-minute signed `bannerUrl`. Only the object key is stored in
  `tournaments.banner_key`.

Every protected route derives the Clerk user ID from the verified bearer token.
No request field selects the owner. The existing `/api/coaches` routes retain
their current coach ownership checks; the new `/api/coach` routes authorize
through the shared `users` identity, coach profile, and active squad staff
membership.

## Admin splash screen and ads

Set `ELEVN_ADMIN_CLERK_IDS` in `backend/coach/.env` to a comma-separated
allowlist of Clerk user IDs. Apply
`../migrations/006_admin_ads.sql` after migrations 002–005, followed by
`../migrations/007_coach_profile_backfill.sql` and
`../migrations/008_squad_roster_claims.sql`. These add the ad inventory and
audit table, backfill existing coach profiles, and add one-time player claim
slots. Admin routes require both a
valid Clerk session and an allowlisted ID. Ad uploads require the configured
private storage bucket and S3-compatible credentials above.

The admin portal manages splash-screen campaigns and player/coach banner ads.
Adult-only ads are shown only to signed-in players whose profile date of birth
indicates they are at least 18; logged-out users and other roles do not receive
adult-only campaigns. Player date of birth remains editable in their profile.

The additive Slice 1 schema is in
`../migrations/003_coach_slice_one.sql`. The service does not apply
migrations automatically; review and apply it through the database change
process before enabling the `/api/coach` platform routes. It backfills coach
profiles and squad staff from the existing coach records and adds the columns
and indexes those routes use.

After applying migrations through 008, apply
`../migrations/009_roster_player_identities.sql` before using player
pre-registration. The migration adds the placeholder marker and permits
high-entropy ELE UUIDs while retaining existing numeric IDs.

After migrations 001–011, apply
`../migrations/012_tournament_bracket_progression.sql` to enable tournament
qualification rules, locked results, penalty shootouts, and knockout progression.
Apply `../migrations/013_tournament_stage_management.sql` after 012 for stage
labels and automatic third-place playoff slots.

Apply `../migrations/015_squad_archiving.sql` after
`../migrations/014_coach_creation_idempotency.sql` to add reversible squad
archive state. The migration is additive; it leaves existing squads active and
does not modify squad history. Apply it through the database change process
before deploying the archive and restore API routes.

The `/api/coach` routes provide coach onboarding, assistant-coach invitations,
squad creation and listing, registered-player search and invitations, roster
and captain management, and player-stat updates. A coach creates an actual
player identity and active squad membership with
`POST /api/coach/squads/{squad_id}/players/pre-register`. The returned
high-entropy ELE UUID (`ELE` followed by 32 uppercase hexadecimal characters)
is entered during player signup. Clerk account sync
transactionally binds the new Clerk ID to that existing `users.id`, preserving
the roster membership and coach-entered match stats; player profile onboarding
prefills the coach-entered name and position, which the player can edit.
Pre-registered players are visible in the coach roster as awaiting signup and
are excluded from registered-player search. The prior one-time claim-code
endpoints remain available for compatibility but are no longer used by the
player signup flow. The routes use the existing synchronous psycopg pool and
verified Clerk bearer tokens. List responses use opaque `nextCursor` values;
the existing `/api/coaches` tournament and logo routes remain available and
unchanged.

## Tests

The tests use signed local test tokens and fake settings; they do not call Clerk,
Neon, or object storage and do not create tables. From `backend` run:

```powershell
coach/.venv/Scripts/python.exe -m pytest coach/tests -q
```
