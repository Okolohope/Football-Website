import itertools
import math
from collections import defaultdict
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from psycopg_pool import ConnectionPool, PoolTimeout
from pydantic import BaseModel, Field, field_validator

from .auth import AuthenticatedUser, get_current_user
from .database import transaction
from .platform_routes import (
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    _camelize,
    _coach_identity,
    _generate_code,
    _http_database_error,
    _idempotency_fingerprint,
    _page,
    _page_response,
    _require_squad_active,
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


class FriendlyGoalEventInput(BaseModel):
    team_side: Literal["HOME", "AWAY"] = Field(alias="teamSide")
    scorer_name: str = Field(min_length=1, max_length=120, alias="scorerName")
    assist_name: str | None = Field(default=None, max_length=120, alias="assistName")

    @field_validator("scorer_name", "assist_name", mode="before")
    @classmethod
    def trim_names(cls, value):
        if isinstance(value, str):
            trimmed = value.strip()
            return trimmed or None
        return value

    model_config = {"populate_by_name": True}


class FriendlyResultInput(ScoreInput):
    goal_events: list[FriendlyGoalEventInput] | None = Field(
        default=None,
        alias="goalEvents",
    )


class MatchEventInput(BaseModel):
    player_user_id: UUID = Field(alias="playerUserId")
    event_type: Literal["GOAL", "ASSIST"] = Field(alias="eventType")
    minute: int | None = Field(default=None, ge=1, le=130)
    team_id: UUID | None = Field(default=None, alias="teamId")

    model_config = {"populate_by_name": True}


class FixtureResultInput(ScoreInput):
    home_penalties: int | None = Field(default=None, ge=0, alias="homePenalties")
    away_penalties: int | None = Field(default=None, ge=0, alias="awayPenalties")
    extra_time: bool = Field(default=False, alias="extraTime")
    motm_user_id: UUID | None = Field(default=None, alias="motmUserId")
    events: list[MatchEventInput] = Field(default_factory=list)


def _group_label(index: int) -> str:
    label = ""
    while index >= 0:
        label = chr(index % 26 + 65) + label
        index = index // 26 - 1
    return f"Group {label}"


def _round_robin_rounds(team_ids: list[UUID]) -> list[list[tuple[UUID, UUID]]]:
    rotation: list[UUID | None] = list(team_ids)
    if len(rotation) % 2:
        rotation.append(None)
    rounds = []
    for _ in range(len(rotation) - 1):
        matches = [
            (rotation[index], rotation[-index - 1])
            for index in range(len(rotation) // 2)
            if rotation[index] is not None and rotation[-index - 1] is not None
        ]
        rounds.append(matches)
        rotation = [rotation[0], rotation[-1], *rotation[1:-1]]
    return rounds


def _rank_group_qualifiers(teams: list[dict], fixtures: list[dict], rule: str) -> list[dict]:
    grouped = defaultdict(list)
    stats = {
        team["id"]: {"points": 0, "goals_for": 0, "goals_against": 0}
        for team in teams
    }
    for team in teams:
        grouped[team["group_name"]].append(team)

    for fixture in fixtures:
        home, away = fixture["home_team_id"], fixture["away_team_id"]
        home_score, away_score = fixture["home_score"], fixture["away_score"]
        stats[home]["goals_for"] += home_score
        stats[home]["goals_against"] += away_score
        stats[away]["goals_for"] += away_score
        stats[away]["goals_against"] += home_score
        if home_score > away_score:
            stats[home]["points"] += 3
        elif away_score > home_score:
            stats[away]["points"] += 3
        else:
            stats[home]["points"] += 1
            stats[away]["points"] += 1

    def base_key(team: dict) -> tuple:
        team_stats = stats[team["id"]]
        return (
            -team_stats["points"],
            -(team_stats["goals_for"] - team_stats["goals_against"]),
            -team_stats["goals_for"],
        )

    group_rankings = {}
    for group_name, members in grouped.items():
        ordered = sorted(members, key=lambda team: (*base_key(team), team["team_name"], str(team["id"])))
        start = 0
        while start < len(ordered):
            end = start + 1
            while end < len(ordered) and base_key(ordered[start]) == base_key(ordered[end]):
                end += 1
            tied = ordered[start:end]
            if len(tied) == 2:
                first, second = tied

                def head_to_head_key(team: dict, opponent: dict) -> tuple:
                    points = goals_for = goals_against = 0
                    for match in fixtures:
                        if {match["home_team_id"], match["away_team_id"]} != {team["id"], opponent["id"]}:
                            continue
                        is_home = match["home_team_id"] == team["id"]
                        scored = match["home_score"] if is_home else match["away_score"]
                        conceded = match["away_score"] if is_home else match["home_score"]
                        goals_for += scored
                        goals_against += conceded
                        points += 3 if scored > conceded else 1 if scored == conceded else 0
                    return points, goals_for - goals_against, goals_for

                if head_to_head_key(second, first) > head_to_head_key(first, second):
                    ordered[start:end] = [second, first]
            start = end
        group_rankings[group_name] = ordered

    winners = sorted(
        (ranking[0] for ranking in group_rankings.values()),
        key=lambda team: (*base_key(team), team["team_name"], str(team["id"])),
    )
    runners_up = sorted(
        (ranking[1] for ranking in group_rankings.values() if len(ranking) > 1),
        key=lambda team: (*base_key(team), team["team_name"], str(team["id"])),
    )
    qualifiers = winners + runners_up
    if rule == "TOP_TWO_PLUS_THIRDS":
        target = 1 << (len(qualifiers) - 1).bit_length()
        third_places = sorted(
            (ranking[2] for ranking in group_rankings.values() if len(ranking) > 2),
            key=lambda team: (*base_key(team), team["team_name"], str(team["id"])),
        )
        qualifiers.extend(third_places[: max(0, target - len(qualifiers))])
    return qualifiers


def _cross_group_pairs(seeds: list[dict]) -> tuple[list[dict], list[tuple[dict, dict]]]:
    slot_count = 1 << (len(seeds) - 1).bit_length()
    byes = seeds[: slot_count - len(seeds)]
    remaining = list(seeds[len(byes):])
    pairs = []
    while remaining:
        home = remaining.pop(0)
        opponent_index = None
        for index in range(len(remaining) - 1, -1, -1):
            if remaining[index]["group_name"] == home["group_name"]:
                continue
            groups = defaultdict(int)
            for team in remaining[:index] + remaining[index + 1:]:
                groups[team["group_name"]] += 1
            if not groups or max(groups.values()) * 2 <= len(remaining) - 1:
                opponent_index = index
                break
        if opponent_index is None:
            opponent_index = next(
                (index for index in range(len(remaining) - 1, -1, -1)
                 if remaining[index]["group_name"] != home["group_name"]),
                len(remaining) - 1,
            )
        pairs.append((home, remaining.pop(opponent_index)))
    return byes, pairs


def _knockout_winner(
    home_team_id: UUID,
    away_team_id: UUID,
    home_score: int,
    away_score: int,
    home_penalties: int | None,
    away_penalties: int | None,
) -> UUID:
    if (home_penalties is None) != (away_penalties is None):
        raise HTTPException(status_code=422, detail="Enter penalty scores for both teams")
    if home_score == away_score:
        if home_penalties is None or home_penalties == away_penalties:
            raise HTTPException(
                status_code=422,
                detail="A tied knockout match requires different penalty scores",
            )
        return home_team_id if home_penalties > away_penalties else away_team_id
    if home_penalties is not None:
        raise HTTPException(
            status_code=422,
            detail="Penalty scores are only valid when the match score is tied",
        )
    return home_team_id if home_score > away_score else away_team_id


def _knockout_round_label(round_number: int, round_count: int) -> str:
    teams_in_round = 1 << (round_count - round_number + 1)
    if teams_in_round == 2:
        return "Final"
    if teams_in_round == 4:
        return "Semi-Finals"
    if teams_in_round == 8:
        return "Quarter-Finals"
    return f"Round of {teams_in_round}"


def _create_knockout_bracket(conn, tournament_id: UUID, qualifiers: list[dict]) -> int:
    byes, pairings = _cross_group_pairs(qualifiers)
    slot_count = 1 << (len(qualifiers) - 1).bit_length()
    round_count = slot_count.bit_length() - 1
    round_one = []
    for team in byes:
        row = conn.execute(
            """
            INSERT INTO tournament_fixtures (
                tournament_id, stage, round_number, home_team_id, away_placeholder,
                winner_team_id, match_label, status, is_locked
            )
            VALUES (%s, 'KNOCKOUT', 1, %s, 'BYE', %s, %s, 'COMPLETED', TRUE)
            RETURNING id
            """,
            (tournament_id, team["id"], team["id"], _knockout_round_label(1, round_count)),
        ).fetchone()
        round_one.append(row["id"])
    for home, away in pairings:
        row = conn.execute(
            """
            INSERT INTO tournament_fixtures (
                tournament_id, stage, round_number, home_team_id, away_team_id, match_label
            )
            VALUES (%s, 'KNOCKOUT', 1, %s, %s, %s)
            RETURNING id
            """,
            (
                tournament_id,
                home["id"],
                away["id"],
                _knockout_round_label(1, round_count),
            ),
        ).fetchone()
        round_one.append(row["id"])

    all_fixture_ids = list(round_one)
    rounds = [round_one]
    previous_round = round_one
    for round_number in range(2, round_count + 1):
        next_round = []
        for index in range(0, len(previous_round), 2):
            home_match_id, away_match_id = previous_round[index:index + 2]
            row = conn.execute(
                """
                INSERT INTO tournament_fixtures (
                    tournament_id, stage, round_number, home_placeholder, away_placeholder,
                    match_label
                )
                VALUES (%s, 'KNOCKOUT', %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    tournament_id,
                    round_number,
                    f"Winner of match {index + 1}",
                    f"Winner of match {index + 2}",
                    _knockout_round_label(round_number, round_count),
                ),
            ).fetchone()
            next_round.append(row["id"])
            conn.execute(
                """
                UPDATE tournament_fixtures
                SET next_match_id = %s, next_match_slot = 'HOME'
                WHERE id = %s
                """,
                (row["id"], home_match_id),
            )
            conn.execute(
                """
                UPDATE tournament_fixtures
                SET next_match_id = %s, next_match_slot = 'AWAY'
                WHERE id = %s
                """,
                (row["id"], away_match_id),
            )
        all_fixture_ids.extend(next_round)
        rounds.append(next_round)
        previous_round = next_round

    for index, team in enumerate(byes):
        next_match_id = conn.execute(
            "SELECT next_match_id, next_match_slot FROM tournament_fixtures WHERE id = %s",
            (round_one[index],),
        ).fetchone()
        if next_match_id["next_match_id"]:
            column = "home_team_id" if next_match_id["next_match_slot"] == "HOME" else "away_team_id"
            placeholder = "home_placeholder" if next_match_id["next_match_slot"] == "HOME" else "away_placeholder"
            conn.execute(
                f"""
                UPDATE tournament_fixtures
                SET {column} = %s, {placeholder} = NULL
                WHERE id = %s
                """,
                (team["id"], next_match_id["next_match_id"]),
            )

    if len(qualifiers) >= 4:
        semifinal_matches = rounds[-2]
        bronze = conn.execute(
            """
            INSERT INTO tournament_fixtures (
                tournament_id, stage, round_number, home_placeholder, away_placeholder,
                match_label
            )
            VALUES (%s, 'THIRD_PLACE', %s, 'Loser of Semi-Final 1',
                    'Loser of Semi-Final 2', 'Third Place Playoff')
            RETURNING id
            """,
            (tournament_id, round_count - 1),
        ).fetchone()
        for index, fixture_id in enumerate(semifinal_matches):
            conn.execute(
                """
                UPDATE tournament_fixtures
                SET loser_next_match_id = %s, loser_next_match_slot = %s
                WHERE id = %s
                """,
                (bronze["id"], "HOME" if index == 0 else "AWAY", fixture_id),
            )
        all_fixture_ids.append(bronze["id"])
    return len(all_fixture_ids)


def _create_group_knockout_if_ready(conn, tournament_id: UUID, rule: str) -> int:
    pending = conn.execute(
        """
        SELECT COUNT(*) AS pending_count FROM tournament_fixtures
        WHERE tournament_id = %s AND stage = 'GROUP' AND status <> 'COMPLETED'
        """,
        (tournament_id,),
    ).fetchone()["pending_count"]
    bracket_exists = conn.execute(
        """
        SELECT 1 FROM tournament_fixtures
        WHERE tournament_id = %s AND stage = 'KNOCKOUT' LIMIT 1
        """,
        (tournament_id,),
    ).fetchone()
    if pending or bracket_exists:
        return 0

    teams = conn.execute(
        """
        SELECT tt.id, tt.group_name,
               COALESCE(s.name, tt.manual_team_name) AS team_name
        FROM tournament_teams tt
        LEFT JOIN squads s ON s.id = tt.squad_id
        WHERE tt.tournament_id = %s AND tt.status = 'APPROVED'
        ORDER BY tt.group_name, tt.created_at, tt.id
        """,
        (tournament_id,),
    ).fetchall()
    results = conn.execute(
        """
        SELECT home_team_id, away_team_id, home_score, away_score
        FROM tournament_fixtures
        WHERE tournament_id = %s AND stage = 'GROUP' AND status = 'COMPLETED'
        """,
        (tournament_id,),
    ).fetchall()
    qualifiers = _rank_group_qualifiers(list(teams), list(results), rule)
    if len(qualifiers) < 2:
        return 0
    return _create_knockout_bracket(conn, tournament_id, qualifiers)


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
    status: Literal["SCHEDULED", "LIVE"] | None = None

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
            _require_squad_active(conn, squad_id)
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
            _require_squad_active(conn, payload.squad_id)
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
            _require_squad_active(conn, session["squad_id"])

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
    idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")],
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    fingerprint = _idempotency_fingerprint(
        "create_friendly_match",
        payload.model_dump(mode="json"),
        request.app.state.settings.clerk_secret_key.get_secret_value(),
    )
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_squad_staff(conn, payload.home_squad_id, coach["user_id"])
            _require_squad_active(conn, payload.home_squad_id)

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
                _require_squad_active(conn, away_squad["id"])
                away_squad_id = away_squad["id"]
                opponent_name = away_squad["name"]
            elif not opponent_name:
                raise HTTPException(
                    status_code=422,
                    detail="Provide either an opponent Squad ID (SE-xxxx) or an external opponent name",
                )

            match_id = uuid4()
            reservation = conn.execute(
                """
                INSERT INTO coach_friendly_match_creation_requests (
                    coach_user_id, idempotency_key, request_fingerprint,
                    friendly_match_id
                )
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (coach_user_id, idempotency_key) DO NOTHING
                RETURNING friendly_match_id
                """,
                (coach["user_id"], idempotency_key, fingerprint, match_id),
            ).fetchone()

            if not reservation:
                previous = conn.execute(
                    """
                    SELECT request_fingerprint, friendly_match_id
                    FROM coach_friendly_match_creation_requests
                    WHERE coach_user_id = %s AND idempotency_key = %s
                    FOR UPDATE
                    """,
                    (coach["user_id"], idempotency_key),
                ).fetchone()
                if not previous:
                    raise HTTPException(
                        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail="The original match request could not be retrieved",
                    )
                if previous["request_fingerprint"] != fingerprint:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="Idempotency-Key was already used with a different request",
                    )
                row = conn.execute(
                    """
                    SELECT id, home_squad_id, away_squad_id, opponent_name,
                           kickoff_at, venue, home_score, away_score, status, created_at
                    FROM friendly_matches
                    WHERE id = %s AND created_by_coach_id = %s
                    """,
                    (previous["friendly_match_id"], coach["user_id"]),
                ).fetchone()
                if not row:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="The original match for this request is no longer available",
                    )
                return _camelize(row)

            row = conn.execute(
                """
                INSERT INTO friendly_matches (
                    id, home_squad_id, away_squad_id, opponent_name, kickoff_at,
                    venue, created_by_coach_id
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                RETURNING id, home_squad_id, away_squad_id, opponent_name,
                          kickoff_at, venue, home_score, away_score, status, created_at
                """,
                (
                    match_id,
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
                           page_row.status, page_row.goal_events_status AS "goalEventsStatus",
                           page_row.created_at
                    FROM (
                        SELECT fm.id, fm.home_squad_id, hs.name AS home_squad_name,
                               hs.squad_code AS home_squad_code, fm.away_squad_id,
                               COALESCE(aws.name, fm.opponent_name) AS opponent_name,
                               fm.kickoff_at, fm.venue, fm.home_score, fm.away_score,
                               fm.status, fm.goal_events_status, fm.created_at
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
                           page_row.status, page_row.goal_events_status AS "goalEventsStatus",
                           page_row.created_at
                    FROM (
                        SELECT DISTINCT fm.id, fm.home_squad_id, hs.name AS home_squad_name,
                               hs.squad_code AS home_squad_code, fm.away_squad_id,
                               COALESCE(aws.name, fm.opponent_name) AS opponent_name,
                               fm.kickoff_at, fm.venue, fm.home_score, fm.away_score,
                               fm.status, fm.goal_events_status, fm.created_at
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
            page = _page(conn, query, params, cursor, limit)
            if page["items"]:
                match_ids = [row["id"] for row in page["items"]]
                event_rows = conn.execute(
                    """
                    SELECT id, friendly_match_id, team_side, scorer_name,
                           assist_name, event_order, created_at
                    FROM friendly_match_goal_events
                    WHERE friendly_match_id = ANY(%s)
                    ORDER BY friendly_match_id, event_order
                    """,
                    (match_ids,),
                ).fetchall()
                events_by_match = defaultdict(list)
                for event in event_rows:
                    events_by_match[event["friendly_match_id"]].append({
                        key: value
                        for key, value in event.items()
                        if key != "friendly_match_id"
                    })
                for row in page["items"]:
                    row["goal_events"] = events_by_match[row["id"]]
            return _page_response(page)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/matches/friendly/{match_id}/result")
def record_friendly_result(
    match_id: UUID,
    payload: FriendlyResultInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            match = conn.execute(
                """
                SELECT id, home_squad_id, home_score, away_score, goal_events_status
                FROM friendly_matches
                WHERE id = %s
                FOR UPDATE
                """,
                (match_id,),
            ).fetchone()
            if not match:
                raise HTTPException(status_code=404, detail="Friendly match not found")
            _require_squad_staff(conn, match["home_squad_id"], coach["user_id"])
            _require_squad_active(conn, match["home_squad_id"])

            if payload.goal_events is not None:
                home_goals = sum(
                    event.team_side == "HOME" for event in payload.goal_events
                )
                away_goals = sum(
                    event.team_side == "AWAY" for event in payload.goal_events
                )
                if home_goals != payload.home_score or away_goals != payload.away_score:
                    raise HTTPException(
                        status_code=422,
                        detail="Goal-event counts must match the submitted score",
                    )
            elif (
                match["goal_events_status"] == "COMPLETE"
                and (
                    match["home_score"] != payload.home_score
                    or match["away_score"] != payload.away_score
                )
            ):
                raise HTTPException(
                    status_code=409,
                    detail="Submit the complete goal list when correcting a score with saved goal details",
                )

            if payload.goal_events is not None:
                conn.execute(
                    "DELETE FROM friendly_match_goal_events WHERE friendly_match_id = %s",
                    (match_id,),
                )
                for event_order, event in enumerate(payload.goal_events, start=1):
                    conn.execute(
                        """
                        INSERT INTO friendly_match_goal_events (
                          friendly_match_id, team_side, scorer_name, assist_name,
                          event_order
                        )
                        VALUES (%s, %s, %s, %s, %s)
                        """,
                        (
                            match_id,
                            event.team_side,
                            event.scorer_name,
                            event.assist_name,
                            event_order,
                        ),
                    )

            goal_events_status = (
                "COMPLETE"
                if payload.goal_events is not None
                else match["goal_events_status"]
            )
            row = conn.execute(
                """
                UPDATE friendly_matches
                SET home_score = %s, away_score = %s, status = 'COMPLETED',
                    goal_events_status = %s
                WHERE id = %s
                RETURNING id, home_squad_id, away_squad_id, opponent_name,
                          kickoff_at, venue, home_score, away_score, status,
                          goal_events_status
                """,
                (
                    payload.home_score,
                    payload.away_score,
                    goal_events_status,
                    match_id,
                ),
            ).fetchone()
            event_rows = conn.execute(
                """
                SELECT id, team_side, scorer_name, assist_name, event_order,
                       created_at
                FROM friendly_match_goal_events
                WHERE friendly_match_id = %s
                ORDER BY event_order
                """,
                (match_id,),
            ).fetchall()
            return {
                **_camelize(row),
                "goalEvents": [_camelize(event) for event in event_rows],
            }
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
            _require_squad_active(conn, payload.squad_id)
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
            conn.execute("SELECT id FROM tournaments WHERE id = %s FOR UPDATE", (tournament_id,))
            has_fixtures = conn.execute(
                "SELECT 1 FROM tournament_fixtures WHERE tournament_id = %s LIMIT 1",
                (tournament_id,),
            ).fetchone()
            if has_fixtures:
                completed = conn.execute(
                    """
                    SELECT 1 FROM tournament_fixtures
                    WHERE tournament_id = %s AND (is_locked OR status = 'COMPLETED')
                    LIMIT 1
                    """,
                    (tournament_id,),
                ).fetchone()
                if completed:
                    raise HTTPException(
                        status_code=409,
                        detail="Teams cannot be added after a match is completed",
                    )
                conn.execute(
                    "DELETE FROM tournament_fixtures WHERE tournament_id = %s",
                    (tournament_id,),
                )

            squad_id = None
            team_name = payload.manual_team_name.strip() if payload.manual_team_name else None
            if payload.squad_code and payload.squad_code.strip():
                sq = conn.execute(
                    "                    SELECT id, name FROM squads WHERE LOWER(squad_code) = LOWER(%s)",
                    (payload.squad_code.strip(),),
                ).fetchone()
                if not sq:
                    raise HTTPException(status_code=404, detail="Squad ID not found")
                _require_squad_active(conn, sq["id"])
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
            conn.execute("SELECT id FROM tournaments WHERE id = %s FOR UPDATE", (tournament_id,))
            existing = conn.execute(
                """
                SELECT status, group_name FROM tournament_teams
                WHERE id = %s AND tournament_id = %s
                """,
                (team_id, tournament_id),
            ).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Tournament team not found")
            group_changed = (
                payload.group_name is not None
                and payload.group_name != existing["group_name"]
            )
            if payload.status != existing["status"] or group_changed:
                completed = conn.execute(
                    """
                    SELECT 1 FROM tournament_fixtures
                    WHERE tournament_id = %s AND (is_locked OR status = 'COMPLETED')
                    LIMIT 1
                    """,
                    (tournament_id,),
                ).fetchone()
                if completed:
                    raise HTTPException(
                        status_code=409,
                        detail="Teams and groups cannot change after a match is completed",
                    )
                conn.execute(
                    "DELETE FROM tournament_fixtures WHERE tournament_id = %s",
                    (tournament_id,),
                )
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


@router.delete("/tournaments/{tournament_id}/teams/{team_id}")
def remove_tournament_team(
    tournament_id: UUID,
    team_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as conn:
            coach = _coach_identity(conn, current_user.clerk_user_id)
            _require_tournament_organiser(conn, tournament_id, coach["user_id"])
            conn.execute("SELECT id FROM tournaments WHERE id = %s FOR UPDATE", (tournament_id,))
            team = conn.execute(
                """
                SELECT id FROM tournament_teams
                WHERE id = %s AND tournament_id = %s
                """,
                (team_id, tournament_id),
            ).fetchone()
            if not team:
                raise HTTPException(status_code=404, detail="Tournament team not found")
            completed = conn.execute(
                """
                SELECT 1 FROM tournament_fixtures
                WHERE tournament_id = %s AND (is_locked OR status = 'COMPLETED')
                LIMIT 1
                """,
                (tournament_id,),
            ).fetchone()
            if completed:
                raise HTTPException(
                    status_code=409,
                    detail="A team cannot be removed after a match is completed",
                )
            conn.execute(
                "DELETE FROM tournament_fixtures WHERE tournament_id = %s",
                (tournament_id,),
            )
            conn.execute(
                "DELETE FROM tournament_teams WHERE id = %s AND tournament_id = %s",
                (team_id, tournament_id),
            )
            return {"status": "removed", "teamId": team_id}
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
            conn.execute("SELECT id FROM tournaments WHERE id = %s FOR UPDATE", (tournament_id,))
            teams = conn.execute(
                """
                SELECT tt.id, tt.group_name,
                       COALESCE(s.name, tt.manual_team_name) AS team_name
                FROM tournament_teams tt
                LEFT JOIN squads s ON s.id = tt.squad_id
                WHERE tt.tournament_id = %s AND tt.status = 'APPROVED'
                ORDER BY tt.created_at ASC, tt.id
                """,
                (tournament_id,),
            ).fetchall()
            if len(teams) < 2:
                raise HTTPException(status_code=422, detail="At least 2 approved teams are required")

            locked = conn.execute(
                """
                SELECT 1 FROM tournament_fixtures
                WHERE tournament_id = %s AND (is_locked OR status = 'COMPLETED')
                LIMIT 1
                """,
                (tournament_id,),
            ).fetchone()
            if locked:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Fixtures cannot be regenerated after a match has been locked",
                )
            conn.execute(
                "DELETE FROM tournament_fixtures WHERE tournament_id = %s",
                (tournament_id,),
            )

            created = []
            if t["format"] == "Knockout":
                created_count = _create_knockout_bracket(conn, tournament_id, list(teams))
                rows = conn.execute(
                    """
                    SELECT id, stage, group_name, round_number, home_team_id, away_team_id,
                           home_placeholder, away_placeholder, match_label, status
                    FROM tournament_fixtures
                    WHERE tournament_id = %s
                    ORDER BY round_number, created_at, id
                    """,
                    (tournament_id,),
                ).fetchall()
                return {"generatedCount": created_count, "fixtures": [_camelize(row) for row in rows]}

            if t["format"] == "Groups + Knockout":
                group_count = max(2, math.ceil(len(teams) / 4))
                group_names = sorted({team["group_name"] for team in teams if team["group_name"]})
                group_count = max(group_count, len(group_names))
                for index in range(group_count):
                    if len(group_names) >= group_count:
                        break
                    if _group_label(index) not in group_names:
                        group_names.append(_group_label(index))
                groups: dict[str, list[UUID]] = {name: [] for name in group_names}
                for team in teams:
                    group_name = team["group_name"]
                    if group_name not in groups:
                        group_name = min(groups, key=lambda name: (len(groups[name]), name))
                    groups[group_name].append(team["id"])
                    conn.execute(
                        "UPDATE tournament_teams SET group_name = %s WHERE id = %s",
                        (group_name, team["id"]),
                    )
                stage = "GROUP"
                match_label = "Group Stage"
            else:
                groups = {"": [team["id"] for team in teams]}
                stage = "LEAGUE"
                match_label = "League"

            for group_name, team_ids in groups.items():
                for round_number, matchups in enumerate(_round_robin_rounds(team_ids), start=1):
                    for home_id, away_id in matchups:
                        fixture = conn.execute(
                            """
                            INSERT INTO tournament_fixtures (
                                tournament_id, stage, group_name, round_number,
                                home_team_id, away_team_id, match_label
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s)
                            RETURNING id, stage, group_name, round_number,
                                      home_team_id, away_team_id, match_label, status
                            """,
                            (
                                tournament_id,
                                stage,
                                group_name or None,
                                round_number,
                                home_id,
                                away_id,
                                match_label,
                            ),
                        ).fetchone()
                        created.append(_camelize(fixture))

            if stage == "GROUP":
                created_count = _create_group_knockout_if_ready(
                    conn, tournament_id, t["knockout_rule"]
                )
                if created_count:
                    created.extend(
                        _camelize(row)
                        for row in conn.execute(
                            """
                            SELECT id, stage, group_name, round_number, home_team_id, away_team_id,
                                   home_placeholder, away_placeholder, match_label, status
                            FROM tournament_fixtures
                            WHERE tournament_id = %s AND stage = 'KNOCKOUT'
                            ORDER BY round_number, created_at, id
                            """,
                            (tournament_id,),
                        ).fetchall()
                    )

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
                       f.match_label,
                       f.home_team_id,
                       COALESCE(hs.name, ht.manual_team_name, f.home_placeholder, 'TBD') AS home_team_name,
                       f.away_team_id,
                       COALESCE(aws.name, at.manual_team_name, f.away_placeholder, 'TBD') AS away_team_name,
                       f.home_placeholder, f.away_placeholder, f.kickoff_at, f.venue,
                       f.home_score, f.away_score, f.home_penalties, f.away_penalties,
                       f.winner_team_id, f.is_locked, f.extra_time, f.motm_user_id, f.status
                FROM tournament_fixtures f
                LEFT JOIN tournament_teams ht ON ht.id = f.home_team_id
                LEFT JOIN squads hs ON hs.id = ht.squad_id
                LEFT JOIN tournament_teams at ON at.id = f.away_team_id
                LEFT JOIN squads aws ON aws.id = at.squad_id
                WHERE f.tournament_id = %s
                ORDER BY CASE f.stage
                           WHEN 'GROUP' THEN 0 WHEN 'LEAGUE' THEN 0
                           WHEN 'KNOCKOUT' THEN 1 ELSE 2
                         END,
                         f.group_name NULLS LAST, f.round_number ASC,
                         f.kickoff_at ASC NULLS LAST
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
            conn.execute("SELECT id FROM tournaments WHERE id = %s FOR UPDATE", (tournament_id,))
            fixture = conn.execute(
                """
                SELECT is_locked FROM tournament_fixtures
                WHERE id = %s AND tournament_id = %s
                """,
                (fixture_id, tournament_id),
            ).fetchone()
            if not fixture:
                raise HTTPException(status_code=404, detail="Fixture not found")
            if fixture["is_locked"]:
                raise HTTPException(status_code=409, detail="Locked fixtures cannot be changed")
            row = conn.execute(
                """
                UPDATE tournament_fixtures
                SET home_team_id = COALESCE(%s, home_team_id),
                    away_team_id = COALESCE(%s, away_team_id),
                    group_name = COALESCE(%s, group_name),
                    kickoff_at = COALESCE(%s, kickoff_at),
                    venue = COALESCE(%s, venue),
                    status = COALESCE(%s, status)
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
                    payload.status,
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
            conn.execute("SELECT id FROM tournaments WHERE id = %s FOR UPDATE", (tournament_id,))
            row = conn.execute(
                """
                SELECT * FROM tournament_fixtures
                WHERE id = %s AND tournament_id = %s
                FOR UPDATE
                """,
                (fixture_id, tournament_id),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Fixture not found")
            if row["is_locked"]:
                raise HTTPException(status_code=409, detail="This match score is locked and cannot be modified")
            if row["home_team_id"] is None or row["away_team_id"] is None:
                raise HTTPException(status_code=409, detail="Both teams must be determined before recording a result")
            winner_id = None
            is_knockout = row["stage"] in ("KNOCKOUT", "THIRD_PLACE")
            if is_knockout:
                winner_id = _knockout_winner(
                    row["home_team_id"],
                    row["away_team_id"],
                    payload.home_score,
                    payload.away_score,
                    payload.home_penalties,
                    payload.away_penalties,
                )
            elif (payload.home_penalties is None) != (payload.away_penalties is None):
                raise HTTPException(status_code=422, detail="Enter penalty scores for both teams")
            elif payload.home_penalties is not None:
                raise HTTPException(status_code=422, detail="Penalty scores are only valid for knockout matches")

            updated = conn.execute(
                """
                UPDATE tournament_fixtures
                SET home_score = %s, away_score = %s, home_penalties = %s, away_penalties = %s,
                    winner_team_id = %s, extra_time = %s, motm_user_id = %s,
                    status = 'COMPLETED', is_locked = TRUE
                WHERE id = %s
                RETURNING id, home_team_id, away_team_id, home_score, away_score,
                          home_penalties, away_penalties, winner_team_id, is_locked, status
                """,
                (
                    payload.home_score,
                    payload.away_score,
                    payload.home_penalties,
                    payload.away_penalties,
                    winner_id,
                    payload.extra_time,
                    payload.motm_user_id,
                    fixture_id,
                ),
            ).fetchone()

            conn.execute("DELETE FROM tournament_match_events WHERE fixture_id = %s", (fixture_id,))
            for event in payload.events:
                if event.team_id and event.team_id not in (row["home_team_id"], row["away_team_id"]):
                    raise HTTPException(
                        status_code=422,
                        detail="Match events must belong to one of the fixture teams",
                    )
                conn.execute(
                    """
                    INSERT INTO tournament_match_events (
                        fixture_id, player_user_id, event_type, minute, team_id
                    )
                    VALUES (%s, %s, %s, %s, %s)
                    """,
                    (fixture_id, event.player_user_id, event.event_type, event.minute, event.team_id),
                )

            progressions = []
            if winner_id and row["next_match_id"]:
                progressions.append((winner_id, row["next_match_id"], row["next_match_slot"], "winner"))
            if is_knockout and row["loser_next_match_id"]:
                loser_id = (
                    row["away_team_id"] if winner_id == row["home_team_id"] else row["home_team_id"]
                )
                progressions.append((
                    loser_id,
                    row["loser_next_match_id"],
                    row["loser_next_match_slot"],
                    "loser",
                ))
            for team_id, next_match_id, slot, side in progressions:
                team_column = "home_team_id" if slot == "HOME" else "away_team_id"
                placeholder_column = "home_placeholder" if slot == "HOME" else "away_placeholder"
                advanced = conn.execute(
                    f"""
                    UPDATE tournament_fixtures
                    SET {team_column} = %s, {placeholder_column} = NULL
                    WHERE id = %s AND {team_column} IS NULL
                    RETURNING id
                    """,
                    (team_id, next_match_id),
                ).fetchone()
                if not advanced:
                    raise HTTPException(
                        status_code=409,
                        detail=f"The {side}'s next-stage slot is already occupied",
                    )

            tournament = conn.execute(
                "SELECT format, knockout_rule FROM tournaments WHERE id = %s",
                (tournament_id,),
            ).fetchone()
            if row["stage"] == "GROUP" and tournament["format"] == "Groups + Knockout":
                _create_group_knockout_if_ready(
                    conn, tournament_id, tournament["knockout_rule"]
                )
            return _camelize(updated)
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
                    WHERE tournament_id = %s AND stage IN ('GROUP', 'LEAGUE')
                      AND status = 'COMPLETED' AND home_score IS NOT NULL AND away_score IS NOT NULL
                    UNION ALL
                    SELECT away_team_id AS team_id, away_score AS gf, home_score AS ga,
                           CASE WHEN away_score > home_score THEN 1 ELSE 0 END AS w,
                           CASE WHEN away_score = home_score THEN 1 ELSE 0 END AS d,
                           CASE WHEN away_score < home_score THEN 1 ELSE 0 END AS l
                    FROM tournament_fixtures
                    WHERE tournament_id = %s AND stage IN ('GROUP', 'LEAGUE')
                      AND status = 'COMPLETED' AND home_score IS NOT NULL AND away_score IS NOT NULL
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
