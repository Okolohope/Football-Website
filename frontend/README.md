# ELEVEN Frontend

## Recent updates

- Added the supplied wordmark and emblem; the wordmark is used in the homepage and app headers, and the emblem is the favicon.
- Wired coach squad, attendance, matches, lineup, settings, and messaging screens into coach routes; added player matches/tournaments navigation and conversation links.
- Corrected coach invitation and captain request payloads to match the backend API.
- Added editable custom/preset training drills with durations, session end times, and mobile-friendly attendance verification cards.
- Added the admin splash-screen and ad manager, with player/coach banner slots and adult-only ad filtering based on the player's profile date of birth.
- Added the public tournament browse route and wired host/view tournament navigation to it.

## Checks run

For production builds, set `VITE_API_URL` to the publicly reachable Go API origin before building; do not use `localhost`. Set the Go service's `FRONTEND_ORIGIN` to the exact deployed frontend origin so browser requests pass CORS.

From `frontend`:

```powershell
npm run lint
npm run build
```

From `backend`:

```powershell
go test ./...
.\coach\.venv\Scripts\python.exe -m pytest .\coach\tests -q
```

All commands passed; the Python suite reported 66 passing tests.

## Warnings and errors

- **Vite build warning:** the minified JavaScript bundle is about 642 KB, above the 500 KB warning threshold. The build still succeeds.
- **Python test warnings:** 5 dependency/API deprecation warnings, including `HTTP_422_UNPROCESSABLE_ENTITY` (use `HTTP_422_UNPROCESSABLE_CONTENT`) and Starlette's recommendation to use `httpx2`.
- **Database setup:** apply `backend/migrations/006_admin_ads.sql` after migrations 002–005, then apply `backend/migrations/007_coach_profile_backfill.sql`. Configure `ELEVN_ADMIN_CLERK_IDS` and private object storage before enabling admin ads.
- **Errors fixed:** coach workspace screens were unreachable, coach invite/captain payload fields did not match the API, and player tournament messaging linked to an unregistered route.
- No outstanding lint, build, or test errors were found. Live Clerk and database integrations were not exercised by these checks.
