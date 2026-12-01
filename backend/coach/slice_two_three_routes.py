import itertools
import math
import secrets
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from psycopg_pool import ConnectionPool, PoolTimeout
from pydantic import BaseModel, Field

from .auth import AuthenticatedUser, get_current_user
from .database import transaction
from .platform_routes import (
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    _camelize,
    _coach_identity,
    _generate_code,
    _http_database_error,
    _page,
    _page_response,
    _require_squad_staff,
)
from .routes import get_pool

router = APIRouter(prefix="/api/coach", tags=["coach-slices-2-3"])


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------
class LineupSlot(BaseModel):
    slot: str
    user_id: UUID = Field(alias="userId")

    model_config = {"populate_by_name": True}


class LineupSaveInput(BaseModel):
    formation: str = Field(min_length=3, max_length=20)
    positions: list[LineupSlot] = Field(default_factory=list)


class TrainingCreateInput(BaseModel):
    squad_id: UUID = Field(alias="squadId")
    title: str = Field(min_length=2, max_length=120)
    drills_description: str | None = Field(default=None, alias="drillsDescription", max_length=2000)
    scheduled_at: datetime = Field(alias="scheduledAt")
    location: str | None = Field(default=None, max_length=160)

    model_config = {"populate_by_name": True}


class AttendanceVerifyInput(BaseModel):
    coach_status: Literal["VERIFIED_PRESENT", "VERIFIED_LATE", "VERIFIED_ABSENT"] = Field(
        alias="coachStatus"
    )

    model_config = {"populate_by_name": True}


class FriendlyCreateInput(BaseModel):
    home_squad_id: UUID = Field(alias="homeSquadId")
    away_squad_code: str | None = Field(default=None, alias="awaySquadCode")
    opponent_name: str | None = Field(default=None, alias="opponentName", max_length=120)
    kickoff_at: datetime = Field(alias="kickoffAt")
    venue: str = Field(min_length=2, max_length=160)

    model_config = {"populate_by_name": True}


class ScoreInput(BaseModel):
    home_score: int = Field(ge=0, alias="homeScore")
    away_score: int = Field(ge=0, alias="awayScore")

    model_config = {"populate_by_name": True}


class MatchEventInput(BaseModel):
    player_user_id: UUID = Field(alias="playerUserId")
    event_type: Literal["GOAL", "ASSIST"] = Field(alias="eventType")
    minute: int | None = Field(default=None, ge=1, le=130)

    model_config = {"populate_by_name": True}


class FixtureResultInput(ScoreInput):
    events: list[MatchEventInput] = Field(default_factory=list)


class TournamentJoinInput(BaseModel):
    squad_id: UUID = Field(alias="squadId")

    model_config = {"populate_by_name": True}


class ManualTeamInput(BaseModel):
    squad_code: str | None = Field(default=None, alias="squadCode")
    manual_team_name: str | None = Field(default=None, alias="manualTeamName", max_length=120)
    group_name: str | None = Field(default=None, alias="groupName", max_length=40)

    model_config = {"populate_by_name": True}


class TeamDecisionInput(BaseModel):
    status: Literal["APPROVED", "REJECTED"]
    group_name: str | None = Field(default=None, alias="groupName", max_length=40)

    model_config = {"populate_by_name": True}


class FixtureUpdateInput(BaseModel):
    home_team_id: UUID | None = Field(default=None, alias="homeTeamId")
    away_team_id: UUID | None = Field(default=None, alias="awayTeamId")
    group_name: str | None = Field(default=None, alias="groupName", max_length=40)
    kickoff_at: datetime | None = Field(default=None, alias="kickoffAt")
    venue: str | None = Field(default=None, max_length=160)

    model_config = {"populate_by_name": True}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _require_tournament_organiser(connection, tournament_id: UUID, coach_user_id: UUID) -> dict:
    row = connection.execute(
        """
        SELECT t.*
        FROM tournaments t
        LEFT JOIN coaches c ON c.id = t.organiser_coach_id
        LEFT JOIN users u ON u.clerk_id = c.clerk_user_id
        WHERE t.id = %s
          AND (t.organiser_user_id = %s OR u.id = %s)
        """,
        (tournament_id, coach_user_id, coach_user_id),
    ).fetchone()
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Tournament not found or you are not the organizer",
        )
    return row


# ---------------------------------------------------------------------------
# 1. LINEUP BUILDER
# ---------------------------------------------------------------------------
@router.get("/squads/{squad_id}/lineup")
def get_squad_lineup(
    squad_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_squad_staff(conn, squad_id, coach["user_id"])
            row = conn.execute(
                """
                SELECT squad_id, formation, positions_json, updated_at
                FROM squad_lineups
                WHERE squad_id = %s
                """,
                (squad_id,),
            ).fetchone()
            if not row:
                return {"squadId": str(squad_id), "formation": "4-3-3", "positions": []}
            return {
                "squadId": str(row["squad_id"]),
                "formation": row["formation"],
                "positions": row["positions_json"] or [],
                "updatedAt": row["updated_at"],
            }
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.put("/squads/{squad_id}/lineup")
def save_squad_lineup(
    squad_id: UUID,
    payload: LineupSaveInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_squad_staff(conn, squad_id, coach["user_id"])
            positions_data = [
                {"slot": p.slot, "userId": str(p.user_id)} for p in payload.positions
            ]
            row = conn.execute(
                """
                INSERT INTO squad_lineups (squad_id, formation, positions_json, updated_by, updated_at)
                VALUES (%s, %s, %s::jsonb, %s, NOW())
                ON CONFLICT (squad_id) DO UPDATE
                SET formation = EXCLUDED.formation,
                    positions_json = EXCLUDED.positions_json,
                    updated_by = EXCLUDED.updated_by,
                    updated_at = NOW()
                RETURNING squad_id, formation, positions_json, updated_at
                """,
                (
                    squad_id,
                    payload.formation.strip(),
                    psycopg.types.json.Jsonb(positions_data),
                    coach["user_id"],
                ),
            ).fetchone()
            return {
                "squadId": str(row["squad_id"]),
                "formation": row["formation"],
                "positions": row["positions_json"],
                "updatedAt": row["updated_at"],
            }
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


# ---------------------------------------------------------------------------
# 2. TRAINING & TWO-STAGE ATTENDANCE VERIFICATION
# ---------------------------------------------------------------------------
@router.post("/trainings", status_code=status.HTTP_201_CREATED)
def create_training_session(
    payload: TrainingCreateInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_squad_staff(conn, payload.squad_id, coach["user_id"])
            session = conn.execute(
                """
                INSERT INTO training_sessions (
                    squad_id, created_by_coach_id, title, drills_description, scheduled_at, location
                )
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING id, squad_id, title, drills_description, scheduled_at, location, created_at
                """,
                (
                    payload.squad_id,
                    coach["user_id"],
                    payload.title.strip(),
                    payload.drills_description,
                    payload.scheduled_at,
                    payload.location,
                ),
            ).fetchone()

            # Seed attendance rows for all active squad players
            conn.execute(
                """
                INSERT INTO training_attendance (session_id, user_id, player_rsvp, coach_status)
                SELECT %s, sm.user_id, 'NO_RESPONSE', 'UNVERIFIED'
                FROM squad_memberships sm
                WHERE sm.squad_id = %s
                  AND sm.status = 'ACTIVE'
                  AND sm.role IN ('PLAYER', 'CAPTAIN')
                ON CONFLICT (session_id, user_id) DO NOTHING
                """,
                (session["id"], payload.squad_id),
            )
            return _camelize(session)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/trainings")
def list_squad_trainings(
    squad_id: UUID = Query(alias="squadId"),
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)] = None,
    pool: Annotated[ConnectionPool, Depends(get_pool)] = None,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_squad_staff(conn, squad_id, coach["user_id"])
            page = _page(
                conn,
                """
                SELECT page_row.id, page_row.squad_id AS "squadId",
                       page_row.title, page_row.drills_description AS "drillsDescription",
                       page_row.scheduled_at AS "scheduledAt", page_row.location,
                       page_row.created_at
                FROM (
                    SELECT ts.id, ts.squad_id, ts.title, ts.drills_description,
                           ts.scheduled_at, ts.location, ts.created_at
                    FROM training_sessions ts
                    WHERE ts.squad_id = %s
                ) AS page_row
                WHERE TRUE
                """,
                (squad_id,),
                cursor,
                limit,
            )
            return _page_response(page)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/trainings/{session_id}/attendance")
def get_training_attendance(
    session_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            session = conn.execute(
                "SELECT id, squad_id, title, scheduled_at, location FROM training_sessions WHERE id = %s",
                (session_id,),
            ).fetchone()
            if not session:
                raise HTTPException(status_code=404, detail="Training session not found")
            _require_squad_staff(conn, session["squad_id"], coach["user_id"])

            rows = conn.execute(
                """
                SELECT u.id AS user_id,
                       u.player_uuid,
                       u.display_name,
                       u.username,
                       sm.role AS squad_role,
                       COALESCE(ta.player_rsvp, 'NO_RESPONSE') AS player_rsvp,
                       ta.player_reason,
                       ta.rsvp_updated_at,
                       COALESCE(ta.coach_status, 'UNVERIFIED') AS coach_status,
                       ta.verified_at
                FROM squad_memberships sm
                JOIN users u ON u.id = sm.user_id
                LEFT JOIN training_attendance ta
                       ON ta.session_id = %s AND ta.user_id = sm.user_id
                WHERE sm.squad_id = %s
                  AND sm.status = 'ACTIVE'
                  AND sm.role IN ('PLAYER', 'CAPTAIN')
                ORDER BY u.display_name ASC NULLS LAST
                """,
                (session_id, session["squad_id"]),
            ).fetchall()

            summary = {
                "attending": sum(1 for r in rows if r["player_rsvp"] == "ATTENDING"),
                "late": sum(1 for r in rows if r["player_rsvp"] == "LATE"),
                "notAttending": sum(1 for r in rows if r["player_rsvp"] == "NOT_ATTENDING"),
                "noResponse": sum(1 for r in rows if r["player_rsvp"] == "NO_RESPONSE"),
                "verified": sum(1 for r in rows if r["coach_status"] != "UNVERIFIED"),
                "total": len(rows),
            }
            return {
                "session": _camelize(session),
                "summary": summary,
                "roster": [_camelize(r) for r in rows],
            }
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/trainings/{session_id}/attendance/{user_id}")
def verify_player_attendance(
    session_id: UUID,
    user_id: UUID,
    payload: AttendanceVerifyInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            session = conn.execute(
                "SELECT id, squad_id FROM training_sessions WHERE id = %s",
                (session_id,),
            ).fetchone()
            if not session:
                raise HTTPException(status_code=404, detail="Training session not found")
            _require_squad_staff(conn, session["squad_id"], coach["user_id"])

            row = conn.execute(
                """
                INSERT INTO training_attendance (
                    session_id, user_id, coach_status, verified_by_coach_id, verified_at
                )
                VALUES (%s, %s, %s, %s, NOW())
                ON CONFLICT (session_id, user_id) DO UPDATE
                SET coach_status = EXCLUDED.coach_status,
                    verified_by_coach_id = EXCLUDED.verified_by_coach_id,
                    verified_at = NOW()
                RETURNING session_id, user_id, player_rsvp, player_reason, coach_status, verified_at
                """,
                (session_id, user_id, payload.coach_status, coach["user_id"]),
            ).fetchone()
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


# ---------------------------------------------------------------------------
# 3. FRIENDLY MATCHES
# ---------------------------------------------------------------------------
@router.post("/matches/friendly", status_code=status.HTTP_201_CREATED)
def create_friendly_match(
    payload: FriendlyCreateInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_squad_staff(conn, payload.home_squad_id, coach["user_id"])

            away_squad_id = None
            opponent_name = payload.opponent_name.strip() if payload.opponent_name else None

            if payload.away_squad_code and payload.away_squad_code.strip():
                away_squad = conn.execute(
                    "SELECT id, name FROM squads WHERE LOWER(squad_code) = LOWER(%s)",
                    (payload.away_squad_code.strip(),),
                ).fetchone()
                if not away_squad:
                    raise HTTPException(status_code=404, detail="Opponent Squad ID not found")
                if away_squad["id"] == payload.home_squad_id:
                    raise HTTPException(status_code=422, detail="A squad cannot play a friendly against itself")
                away_squad_id = away_squad["id"]
                opponent_name = away_squad["name"]
            elif not opponent_name:
                raise HTTPException(
                    status_code=422,
                    detail="Provide either an opponent Squad ID (SE-xxxx) or an external opponent name",
                )

            row = conn.execute(
                """
                INSERT INTO friendly_matches (
                    home_squad_id, away_squad_id, opponent_name, kickoff_at, venue, created_by_coach_id
                )
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING id, home_squad_id, away_squad_id, opponent_name,
                          kickoff_at, venue, home_score, away_score, status, created_at
                """,
                (
                    payload.home_squad_id,
                    away_squad_id,
                    opponent_name,
                    payload.kickoff_at,
                    payload.venue.strip(),
                    coach["user_id"],
                ),
            ).fetchone()
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/matches/friendly")
def list_friendly_matches(
    squad_id: UUID | None = Query(default=None, alias="squadId"),
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)] = None,
    pool: Annotated[ConnectionPool, Depends(get_pool)] = None,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            if squad_id:
                _require_squad_staff(conn, squad_id, coach["user_id"])
                query = """
                    SELECT page_row.id, page_row.home_squad_id AS "homeSquadId",
                           page_row.home_squad_name AS "homeSquadName",
                           page_row.home_squad_code AS "homeSquadCode",
                           page_row.away_squad_id AS "awaySquadId",
                           page_row.opponent_name AS "opponentName",
                           page_row.kickoff_at AS "kickoffAt", page_row.venue,
                           page_row.home_score AS "homeScore", page_row.away_score AS "awayScore",
                           page_row.status, page_row.created_at
                    FROM (
                        SELECT fm.id, fm.home_squad_id, hs.name AS home_squad_name,
                               hs.squad_code AS home_squad_code, fm.away_squad_id,
                               COALESCE(aws.name, fm.opponent_name) AS opponent_name,
                               fm.kickoff_at, fm.venue, fm.home_score, fm.away_score,
                               fm.status, fm.created_at
                        FROM friendly_matches fm
                        JOIN squads hs ON hs.id = fm.home_squad_id
                        LEFT JOIN squads aws ON aws.id = fm.away_squad_id
                        WHERE fm.home_squad_id = %s OR fm.away_squad_id = %s
                    ) AS page_row
                    WHERE TRUE
                """
                params = (squad_id, squad_id)
            else:
                query = """
                    SELECT page_row.id, page_row.home_squad_id AS "homeSquadId",
                           page_row.home_squad_name AS "homeSquadName",
                           page_row.home_squad_code AS "homeSquadCode",
                           page_row.away_squad_id AS "awaySquadId",
                           page_row.opponent_name AS "opponentName",
                           page_row.kickoff_at AS "kickoffAt", page_row.venue,
                           page_row.home_score AS "homeScore", page_row.away_score AS "awayScore",
                           page_row.status, page_row.created_at
                    FROM (
                        SELECT DISTINCT fm.id, fm.home_squad_id, hs.name AS home_squad_name,
                               hs.squad_code AS home_squad_code, fm.away_squad_id,
                               COALESCE(aws.name, fm.opponent_name) AS opponent_name,
                               fm.kickoff_at, fm.venue, fm.home_score, fm.away_score,
                               fm.status, fm.created_at
                        FROM friendly_matches fm
                        JOIN squads hs ON hs.id = fm.home_squad_id
                        LEFT JOIN squads aws ON aws.id = fm.away_squad_id
                        JOIN squad_staff sf
                          ON (sf.squad_id = fm.home_squad_id OR sf.squad_id = fm.away_squad_id)
                         AND sf.coach_user_id = %s AND sf.status = 'ACTIVE'
                    ) AS page_row
                    WHERE TRUE
                """
                params = (coach["user_id"],)
            return _page_response(_page(conn, query, params, cursor, limit))
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/matches/friendly/{match_id}/result")
def record_friendly_result(
    match_id: UUID,
    payload: ScoreInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            match = conn.execute(
                "SELECT id, home_squad_id FROM friendly_matches WHERE id = %s",
                (match_id,),
            ).fetchone()
            if not match:
                raise HTTPException(status_code=404, detail="Friendly match not found")
            _require_squad_staff(conn, match["home_squad_id"], coach["user_id"])

            row = conn.execute(
                """
                UPDATE friendly_matches
                SET home_score = %s, away_score = %s, status = 'COMPLETED'
                WHERE id = %s
                RETURNING id, home_squad_id, away_squad_id, opponent_name,
                          kickoff_at, venue, home_score, away_score, status
                """,
                (payload.home_score, payload.away_score, match_id),
            ).fetchone()
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


# ---------------------------------------------------------------------------
# 4. TOURNAMENTS (ELV-xxxx, Available, Teams, Auto/Manual Fixtures, Results, Standings)
# ---------------------------------------------------------------------------
@router.get("/tournaments/available")
def list_available_tournaments(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
    age_category: str | None = Query(default=None, alias="ageCategory"),
    location: str | None = None,
    q: str | None = None,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as conn:
            _coach_identity(conn, current_user.clerk_user_id)
            conds = ["t.status IN ('published', 'in_progress')"]
            params: list[object] = []
            if age_category and age_category.strip():
                conds.append("t.age_category = %s")
                params.append(age_category.strip())
            if location and location.strip():
                conds.append("LOWER(t.location) LIKE LOWER(%s)")
                params.append(f"%{location.strip()}%")
            if q and q.strip():
                conds.append("(LOWER(t.tournament_code) LIKE LOWER(%s) OR LOWER(t.name) LIKE LOWER(%s))")
                needle = f"%{q.strip()}%"
                params.extend([needle, needle])

            page = _page(
                conn,
                f"""
                SELECT page_row.id, page_row.tournament_code AS "tournamentCode",
                       page_row.name, page_row.location, page_row.age_category AS "ageCategory",
                       page_row.format, page_row.start_date AS "startDate",
                       page_row.end_date AS "endDate",
                       page_row.registration_deadline AS "registrationDeadline",
                       page_row.max_teams AS "maxTeams", page_row.status,
                       page_row.approved_teams AS "approvedTeams",
                       page_row.created_at
                FROM (
                    SELECT t.id, t.tournament_code, t.name, t.location, t.age_category,
                           t.format, t.start_date, t.end_date, t.registration_deadline,
                           t.max_teams, t.status, t.created_at,
                           (SELECT COUNT(*) FROM tournament_teams tt
                            WHERE tt.tournament_id = t.id AND tt.status = 'APPROVED') AS approved_teams
                    FROM tournaments t
                    WHERE {' AND '.join(conds)}
                ) AS page_row
                WHERE TRUE
                """,
                tuple(params),
                cursor,
                limit,
            )
            return _page_response(page)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/tournaments/{tournament_id}/publish")
def publish_tournament(
    tournament_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            t = _require_tournament_organiser(conn, tournament_id, coach["user_id"])
            code = t["tournament_code"] or _generate_code("ELV")
            row = conn.execute(
                """
                UPDATE tournaments
                SET status = 'published',
                    tournament_code = COALESCE(tournament_code, %s),
                    organiser_user_id = COALESCE(organiser_user_id, %s)
                WHERE id = %s
                RETURNING id, tournament_code, name, status, published_at
                """,
                (code, coach["user_id"], tournament_id),
            ).fetchone()
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.post("/tournaments/{tournament_id}/join", status_code=status.HTTP_201_CREATED)
def request_join_tournament(
    tournament_id: UUID,
    payload: TournamentJoinInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_squad_staff(conn, payload.squad_id, coach["user_id"])
            t = conn.execute(
                "SELECT id, status, max_teams FROM tournaments WHERE id = %s",
                (tournament_id,),
            ).fetchone()
            if not t or t["status"] not in ("published", "in_progress"):
                raise HTTPException(status_code=404, detail="Published tournament not found")

            row = conn.execute(
                """
                INSERT INTO tournament_teams (
                    tournament_id, squad_id, status, requested_by_user_id
                )
                VALUES (%s, %s, 'PENDING', %s)
                ON CONFLICT (tournament_id, squad_id) WHERE squad_id IS NOT NULL DO NOTHING
                RETURNING id, tournament_id, squad_id, status, created_at
                """,
                (tournament_id, payload.squad_id, coach["user_id"]),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=409, detail="This squad has already applied to this tournament")
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.post("/tournaments/{tournament_id}/teams/manual", status_code=status.HTTP_201_CREATED)
def add_tournament_team_manually(
    tournament_id: UUID,
    payload: ManualTeamInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_tournament_organiser(conn, tournament_id, coach["user_id"])

            squad_id = None
            team_name = payload.manual_team_name.strip() if payload.manual_team_name else None
            if payload.squad_code and payload.squad_code.strip():
                sq = conn.execute(
                    "SELECT id, name FROM squads WHERE LOWER(squad_code) = LOWER(%s)",
                    (payload.squad_code.strip(),),
                ).fetchone()
                if not sq:
                    raise HTTPException(status_code=404, detail="Squad ID not found")
                squad_id = sq["id"]
                team_name = sq["name"]
            elif not team_name:
                raise HTTPException(status_code=422, detail="Provide a Squad ID (SE-xxxx) or manual team name")

            row = conn.execute(
                """
                INSERT INTO tournament_teams (
                    tournament_id, squad_id, manual_team_name, group_name, status, requested_by_user_id
                )
                VALUES (%s, %s, %s, %s, 'APPROVED', %s)
                RETURNING id, tournament_id, squad_id, manual_team_name, group_name, status, created_at
                """,
                (tournament_id, squad_id, team_name, payload.group_name, coach["user_id"]),
            ).fetchone()
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/tournaments/{tournament_id}/teams")
def list_tournament_teams(
    tournament_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            _coach_identity(conn, current_user.clerk_user_id)
            rows = conn.execute(
                """
                SELECT tt.id, tt.tournament_id, tt.squad_id,
                       COALESCE(s.name, tt.manual_team_name) AS team_name,
                       s.squad_code, s.logo_url, tt.group_name, tt.status, tt.created_at
                FROM tournament_teams tt
                LEFT JOIN squads s ON s.id = tt.squad_id
                WHERE tt.tournament_id = %s
                ORDER BY tt.group_name NULLS LAST, tt.created_at ASC
                """,
                (tournament_id,),
            ).fetchall()
            return {"items": [_camelize(r) for r in rows]}
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/tournaments/{tournament_id}/teams/{team_id}")
def decide_tournament_team(
    tournament_id: UUID,
    team_id: UUID,
    payload: TeamDecisionInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_tournament_organiser(conn, tournament_id, coach["user_id"])
            row = conn.execute(
                """
                UPDATE tournament_teams
                SET status = %s,
                    group_name = COALESCE(%s, group_name)
                WHERE id = %s AND tournament_id = %s
                RETURNING id, tournament_id, squad_id, manual_team_name, group_name, status
                """,
                (payload.status, payload.group_name, team_id, tournament_id),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Tournament team not found")
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.post("/tournaments/{tournament_id}/fixtures/generate", status_code=status.HTTP_201_CREATED)
def generate_tournament_fixtures(
    tournament_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            t = _require_tournament_organiser(conn, tournament_id, coach["user_id"])
            teams = conn.execute(
                """
                SELECT id, group_name
                FROM tournament_teams
                WHERE tournament_id = %s AND status = 'APPROVED'
                ORDER BY created_at ASC
                """,
                (tournament_id,),
            ).fetchall()
            if len(teams) < 2:
                raise HTTPException(status_code=422, detail="At least 2 approved teams are required")

            # Clear only unplayed scheduled fixtures before regenerating
            conn.execute(
                "DELETE FROM tournament_fixtures WHERE tournament_id = %s AND status = 'SCHEDULED'",
                (tournament_id,),
            )

            fmt = t["format"]
            created = []

            if fmt == "Knockout":
                shuffled = list(teams)
                secrets.SystemRandom().shuffle(shuffled)
                for idx in range(0, len(shuffled) - 1, 2):
                    f = conn.execute(
                        """
                        INSERT INTO tournament_fixtures (
                            tournament_id, stage, round_number, home_team_id, away_team_id
                        )
                        VALUES (%s, 'KNOCKOUT', 1, %s, %s)
                        RETURNING id, stage, group_name, round_number, home_team_id, away_team_id, status
                        """,
                        (tournament_id, shuffled[idx]["id"], shuffled[idx + 1]["id"]),
                    ).fetchone()
                    created.append(_camelize(f))

            elif fmt == "Groups + Knockout":
                # Auto-split into groups of 4 (minimum 2 groups if >= 4 teams)
                num_groups = max(1, math.ceil(len(teams) / 4))
                group_labels = [f"Group {chr(65 + i)}" for i in range(num_groups)]
                groups: dict[str, list[UUID]] = {g: [] for g in group_labels}
                for idx, tm in enumerate(teams):
                    g_name = tm["group_name"] if tm["group_name"] in groups else group_labels[idx % num_groups]
                    groups[g_name].append(tm["id"])
                    conn.execute(
                        "UPDATE tournament_teams SET group_name = %s WHERE id = %s",
                        (g_name, tm["id"]),
                    )
                for g_name, member_ids in groups.items():
                    for round_idx, (home_id, away_id) in enumerate(itertools.combinations(member_ids, 2), start=1):
                        f = conn.execute(
                            """
                            INSERT INTO tournament_fixtures (
                                tournament_id, stage, group_name, round_number, home_team_id, away_team_id
                            )
                            VALUES (%s, 'GROUP', %s, %s, %s, %s)
                            RETURNING id, stage, group_name, round_number, home_team_id, away_team_id, status
                            """,
                            (tournament_id, g_name, round_idx, home_id, away_id),
                        ).fetchone()
                        created.append(_camelize(f))
            else:
                # League (single round-robin)
                ids = [tm["id"] for tm in teams]
                for round_idx, (home_id, away_id) in enumerate(itertools.combinations(ids, 2), start=1):
                    f = conn.execute(
                        """
                        INSERT INTO tournament_fixtures (
                            tournament_id, stage, round_number, home_team_id, away_team_id
                        )
                        VALUES (%s, 'LEAGUE', %s, %s, %s)
                        RETURNING id, stage, group_name, round_number, home_team_id, away_team_id, status
                        """,
                        (tournament_id, round_idx, home_id, away_id),
                    ).fetchone()
                    created.append(_camelize(f))

            return {"generatedCount": len(created), "fixtures": created}
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/tournaments/{tournament_id}/fixtures")
def list_tournament_fixtures(
    tournament_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            _coach_identity(conn, current_user.clerk_user_id)
            rows = conn.execute(
                """
                SELECT f.id, f.tournament_id, f.stage, f.group_name, f.round_number,
                       f.home_team_id, COALESCE(hs.name, ht.manual_team_name) AS home_team_name,
                       f.away_team_id, COALESCE(aws.name, at.manual_team_name) AS away_team_name,
                       f.kickoff_at, f.venue, f.home_score, f.away_score, f.status
                FROM tournament_fixtures f
                JOIN tournament_teams ht ON ht.id = f.home_team_id
                LEFT JOIN squads hs ON hs.id = ht.squad_id
                JOIN tournament_teams at ON at.id = f.away_team_id
                LEFT JOIN squads aws ON aws.id = at.squad_id
                WHERE f.tournament_id = %s
                ORDER BY f.stage, f.group_name NULLS LAST, f.round_number ASC, f.kickoff_at ASC NULLS LAST
                """,
                (tournament_id,),
            ).fetchall()
            return {"items": [_camelize(r) for r in rows]}
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/tournaments/{tournament_id}/fixtures/{fixture_id}")
def update_tournament_fixture(
    tournament_id: UUID,
    fixture_id: UUID,
    payload: FixtureUpdateInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    """Allows manual swapping of matchups, group reassignments, kickoff time, and venue."""
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_tournament_organiser(conn, tournament_id, coach["user_id"])
            row = conn.execute(
                """
                UPDATE tournament_fixtures
                SET home_team_id = COALESCE(%s, home_team_id),
                    away_team_id = COALESCE(%s, away_team_id),
                    group_name = COALESCE(%s, group_name),
                    kickoff_at = COALESCE(%s, kickoff_at),
                    venue = COALESCE(%s, venue)
                WHERE id = %s AND tournament_id = %s
                RETURNING id, stage, group_name, round_number, home_team_id, away_team_id,
                          kickoff_at, venue, status
                """,
                (
                    payload.home_team_id,
                    payload.away_team_id,
                    payload.group_name,
                    payload.kickoff_at,
                    payload.venue,
                    fixture_id,
                    tournament_id,
                ),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Fixture not found")
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/tournaments/{tournament_id}/fixtures/{fixture_id}/result")
def record_fixture_result(
    tournament_id: UUID,
    fixture_id: UUID,
    payload: FixtureResultInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_tournament_organiser(conn, tournament_id, coach["user_id"])
            row = conn.execute(
                """
                UPDATE tournament_fixtures
                SET home_score = %s, away_score = %s, status = 'COMPLETED'
                WHERE id = %s AND tournament_id = %s
                RETURNING id, home_team_id, away_team_id, home_score, away_score, status
                """,
                (payload.home_score, payload.away_score, fixture_id, tournament_id),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Fixture not found")

            if payload.events:
                conn.execute("DELETE FROM tournament_match_events WHERE fixture_id = %s", (fixture_id,))
                for ev in payload.events:
                    conn.execute(
                        """
                        INSERT INTO tournament_match_events (fixture_id, player_user_id, event_type, minute)
                        VALUES (%s, %s, %s, %s)
                        """,
                        (fixture_id, ev.player_user_id, ev.event_type, ev.minute),
                    )
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/tournaments/{tournament_id}/standings")
def get_tournament_standings(
    tournament_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            _coach_identity(conn, current_user.clerk_user_id)
            rows = conn.execute(
                """
                WITH results AS (
                    SELECT home_team_id AS team_id, home_score AS gf, away_score AS ga,
                           CASE WHEN home_score > away_score THEN 1 ELSE 0 END AS w,
                           CASE WHEN home_score = away_score THEN 1 ELSE 0 END AS d,
                           CASE WHEN home_score < away_score THEN 1 ELSE 0 END AS l
                    FROM tournament_fixtures
                    WHERE tournament_id = %s AND status = 'COMPLETED'
                    UNION ALL
                    SELECT away_team_id AS team_id, away_score AS gf, home_score AS ga,
                           CASE WHEN away_score > home_score THEN 1 ELSE 0 END AS w,
                           CASE WHEN away_score = home_score THEN 1 ELSE 0 END AS d,
                           CASE WHEN away_score < home_score THEN 1 ELSE 0 END AS l
                    FROM tournament_fixtures
                    WHERE tournament_id = %s AND status = 'COMPLETED'
                )
                SELECT tt.id AS team_id,
                       COALESCE(s.name, tt.manual_team_name) AS team_name,
                       tt.group_name,
                       COUNT(r.team_id) AS played,
                       COALESCE(SUM(r.w), 0) AS won,
                       COALESCE(SUM(r.d), 0) AS drawn,
                       COALESCE(SUM(r.l), 0) AS lost,
                       COALESCE(SUM(r.gf), 0) AS goals_for,
                       COALESCE(SUM(r.ga), 0) AS goals_against,
                       COALESCE(SUM(r.gf - r.ga), 0) AS goal_diff,
                       COALESCE(SUM(r.w * 3 + r.d), 0) AS points
                FROM tournament_teams tt
                LEFT JOIN squads s ON s.id = tt.squad_id
                LEFT JOIN results r ON r.team_id = tt.id
                WHERE tt.tournament_id = %s AND tt.status = 'APPROVED'
                GROUP BY tt.id, s.name, tt.manual_team_name, tt.group_name
                ORDER BY tt.group_name NULLS LAST, points DESC, goal_diff DESC, goals_for DESC
                """,
                (tournament_id, tournament_id, tournament_id),
            ).fetchall()
            return {"items": [_camelize(r) for r in rows]}
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/tournaments/{tournament_id}/top-scorers")
def get_tournament_top_scorers(
    tournament_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            _coach_identity(conn, current_user.clerk_user_id)
            rows = conn.execute(
                """
                SELECT u.id AS user_id, u.player_uuid, u.display_name, u.username,
                       COUNT(*) FILTER (WHERE e.event_type = 'GOAL') AS goals,
                       COUNT(*) FILTER (WHERE e.event_type = 'ASSIST') AS assists
                FROM tournament_match_events e
                JOIN tournament_fixtures f ON f.id = e.fixture_id
                JOIN users u ON u.id = e.player_user_id
                WHERE f.tournament_id = %s
                GROUP BY u.id, u.player_uuid, u.display_name, u.username
                ORDER BY goals DESC, assists DESC, u.display_name ASC
                LIMIT 50
                """,
                (tournament_id,),
            ).fetchall()
            return {"items": [_camelize(r) for r in rows]}
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error
