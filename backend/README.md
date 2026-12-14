# ELEVN player and community API

This service stores player profiles in Neon Postgres and authenticates requests with Clerk JWTs.

## Run locally

1. Copy `onboarding/.env.example` to `onboarding/.env` and set `DATABASE_URL`, `CLERK_ISSUER_URL`, `CLERK_SECRET_KEY`, and `FRONTEND_ORIGIN`. The local `.env` is ignored by Git. The service loads `backend/onboarding/.env` whether started from the repository root or `backend`, and falls back to `.env` in the current directory. Never commit secrets or add the Clerk secret key to `frontend/.env`.
2. Apply [`schema.sql`](./schema.sql) to the Neon branch.
3. Apply [`migrations/002_auth_role_state.sql`](./migrations/002_auth_role_state.sql) to add immutable account roles and shared onboarding state.
4. Apply migrations 003–008 in the order documented in [`coach/README.md`](./coach/README.md), then apply migrations 009–013 in order and [`014_media_storage_and_quotas.sql`](./migrations/014_media_storage_and_quotas.sql).
5. Configure `B2_ENDPOINT`, `B2_REGION`, `B2_BUCKET`, `B2_KEY_ID`, and `B2_APPLICATION_KEY` for private Backblaze B2 storage. Without them, media endpoints return `503`.
6. Run `go mod tidy`, then `go run ./onboarding`.
7. Set `VITE_API_URL=http://localhost:8080` in `frontend/.env`.

The API uses the authenticated Clerk token subject as `user_id`; it never accepts an owner ID from the browser. Queries use pgx parameters (`$1`, `$2`, etc.), and request bodies reject unknown JSON fields, oversized payloads, invalid enum values, and overlong text.

Media files are stored in a private Backblaze B2 bucket; PostgreSQL stores only object keys. The backend returns short-lived signed URLs, and storage credentials never reach the browser. Configure the bucket CORS policy to allow `PUT` from `FRONTEND_ORIGIN` with the `Content-Type` header.

## Neon setup

1. Create a Neon project and copy the pooled connection string into `DATABASE_URL`.
2. Open the Neon SQL editor and run [`schema.sql`](./schema.sql).
3. Create a private Backblaze B2 bucket and set the five `B2_*` variables in `.env`.
4. Configure bucket CORS to permit browser `PUT` requests from the frontend origin with `Content-Type`.
5. Keep `AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, and `COACH_STORAGE_BUCKET` configured for the existing Python coach API.
6. Create a Clerk application and set `CLERK_ISSUER_URL` to its issuer URL.
7. Set `CLERK_SECRET_KEY` in both backend `.env` files; use the secret key for the same Clerk application, never the publishable key.
8. Set `FRONTEND_ORIGIN` to the deployed frontend URL.
9. Set `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_API_URL` in `frontend/.env`.
10. In Clerk, create a webhook endpoint pointing to `<API_URL>/api/webhooks/clerk` and add `CLERK_WEBHOOK_SIGNING_SECRET`.
11. Subscribe the webhook to `user.created`, `user.updated`, and `user.deleted`.

The Go API exposes authenticated `POST /api/auth/sync` and
`GET /api/auth/session-state` endpoints. They synchronize the Clerk user with
the shared `users` row and return its immutable role and onboarding destination.
Configure Clerk Device Trust/email-code verification in the Clerk Dashboard for
new-device verification to be available.

Never commit real database, Clerk, or object-storage credentials.

## Community behavior and limits

- Feed posts (including feed clips) are public or followers-only, limited to three per account in any 24-hour window, and expire after 24 hours.
- Permanent profile clips are separate from feed posts and limited to five per account.
- Images and MP4/WebM videos are uploaded directly to private Backblaze B2 using short-lived presigned URLs.
- Video uploads must be five minutes or shorter.
- Likes, comments, follows, and search use authenticated Clerk users.
- Users under 18 require guardian name, guardian phone, and guardian consent.
- Player profiles and guardian details are stored in Neon, never in browser local storage.
- Player statistics remain associated with the player after a squad membership ends.
