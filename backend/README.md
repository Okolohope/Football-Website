# ELEVN player and community API

This service stores player profiles in Neon Postgres and authenticates requests with Clerk JWTs.

## Run locally

1. Copy `onboarding/.env.example` to `onboarding/.env` and set `DATABASE_URL`, `CLERK_ISSUER_URL`, `CLERK_SECRET_KEY`, and `FRONTEND_ORIGIN`. The local `.env` is ignored by Git. The service loads `backend/onboarding/.env` whether started from the repository root or `backend`, and falls back to `.env` in the current directory. Never commit secrets or add the Clerk secret key to `frontend/.env`.
2. Apply [`schema.sql`](./schema.sql) to the Neon branch.
3. Apply [`migrations/002_auth_role_state.sql`](./migrations/002_auth_role_state.sql) to add immutable account roles and shared onboarding state.
4. Apply migrations 003–008 in the order documented in [`coach/README.md`](./coach/README.md), then apply migrations [`009_roster_player_identities.sql`](./migrations/009_roster_player_identities.sql), [`010_career_history.sql`](./migrations/010_career_history.sql), and [`011_squad_transfer_offers.sql`](./migrations/011_squad_transfer_offers.sql). Coaches can then pre-register a player with a permanent ELE UUID and active squad membership; the player enters that UUID during onboarding to connect their squad membership and existing stats.
5. Configure the Neon Object Storage variables in `.env` to enable player avatar uploads. Without them, the rest of the profile API still works, but avatar upload returns `503`.
6. Run `go mod tidy`, then `go run ./onboarding`.
7. Set `VITE_API_URL=http://localhost:8080` in `frontend/.env`.

The API uses the authenticated Clerk token subject as `user_id`; it never accepts an owner ID from the browser. Queries use pgx parameters (`$1`, `$2`, etc.), and request bodies reject unknown JSON fields, oversized payloads, invalid enum values, and overlong text.

Avatar files are stored in Neon Object Storage and only their object keys are stored in PostgreSQL. The backend returns short-lived signed URLs; storage credentials never reach the browser.

## Neon setup

1. Create a Neon project and copy the pooled connection string into `DATABASE_URL`.
2. Open the Neon SQL editor and run [`schema.sql`](./schema.sql).
3. Create a Neon Object Storage bucket and set `NEON_STORAGE_BUCKET`.
4. Set `AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_REGION`.
5. Create a Clerk application and set `CLERK_ISSUER_URL` to its issuer URL.
6. Set `CLERK_SECRET_KEY` in both backend `.env` files; use the secret key for the same Clerk application, never the publishable key.
7. Set `FRONTEND_ORIGIN` to the deployed frontend URL.
8. Set `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_API_URL` in `frontend/.env`.
9. In Clerk, create a webhook endpoint pointing to `<API_URL>/api/webhooks/clerk` and add `CLERK_WEBHOOK_SIGNING_SECRET`.
10. Subscribe the webhook to `user.created`, `user.updated`, and `user.deleted`.

The Go API exposes authenticated `POST /api/auth/sync` and
`GET /api/auth/session-state` endpoints. They synchronize the Clerk user with
the shared `users` row and return its immutable role and onboarding destination.
Configure Clerk Device Trust/email-code verification in the Clerk Dashboard for
new-device verification to be available.

Never commit real database, Clerk, or object-storage credentials.

## Community behavior and limits

- Posts are public or followers-only and are limited to three per account per UTC day.
- Images and MP4/WebM videos are uploaded to Neon Object Storage.
- Video uploads must be five minutes or shorter.
- Likes, comments, follows, and search use authenticated Clerk users.
- Users under 18 require guardian name, guardian phone, and guardian consent.
- Player profiles and guardian details are stored in Neon, never in browser local storage.
- Player statistics remain associated with the player after a squad membership ends.
