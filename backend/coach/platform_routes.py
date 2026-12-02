import base64
import binascii
import hashlib
import json
import logging
import secrets
from datetime import datetime
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from psycopg.errors import UniqueViolation
from psycopg_pool import ConnectionPool, PoolTimeout
from starlette.concurrency import run_in_threadpool

from .auth import AuthenticatedUser, get_current_user
from .database import transaction
from .platform_schemas import (
    AssistantInviteInput,
    CaptainInput,
    CoachOnboardingInput,
    CoachType,
    CreateRosterClaimInput,
    PlayerInviteInput,
    PlayerPositionDetail,
    PlayerStatsInput,
    SquadCreateInput,
    StaffInviteDecisionInput,
    StaffInviteStatus,
)
from .routes import _sync_clerk_onboarding, get_pool


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/coach", tags=["coach-platform"])
MAX_PAGE_SIZE = 100
DEFAULT_PAGE_SIZE = 25
COACH_CODE_ATTEMPTS = 80
SQUAD_CODE_ATTEMPTS = 80


def _http_database_error(error: Exception) -> HTTPException:
    logger.error("Coach platform database operation failed", exc_info=error)
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Coach data is temporarily unavailable.",
    )


def _decode_cursor(cursor: str | None) -> tuple[datetime, UUID] | None:
    if cursor is None:
        return None
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        value = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        return datetime.fromisoformat(value["createdAt"]), UUID(value["id"])
    except (
        ValueError,
        KeyError,
        TypeError,
        json.JSONDecodeError,
        binascii.Error,
    ) as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The pagination cursor is invalid",
        ) from error


def _encode_cursor(row: dict) -> str:
    created_at = row.get("created_at")
    value = {
        "createdAt": created_at.isoformat(),
        "id": str(row["id"]),
    }
    return base64.urlsafe_b64encode(
        json.dumps(value, separators=(",", ":")).encode()
    ).decode().rstrip("=")


def _camelize(value):
    if isinstance(value, dict):
        return {
            key.split("_")[0] + "".join(
                part.capitalize() for part in key.split("_")[1:]
            ): _camelize(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_camelize(item) for item in value]
    return value


def _page_response(page: dict) -> dict:
    return {
        "items": [
            _camelize({
                key: value for key, value in row.items()
                if key != "created_at"
            })
            for row in page["items"]
        ],
        "nextCursor": page["nextCursor"],
    }


def _page(
    connection,
    query: str,
    params: tuple,
    cursor: str | None,
    limit: int,
) -> dict:
    cursor_values = _decode_cursor(cursor)
    page_query = query
    page_params = list(params)
    if cursor_values:
        page_query += " AND (page_row.created_at, page_row.id) < (%s, %s)"
        page_params.extend(cursor_values)
    page_query += " ORDER BY page_row.created_at DESC, page_row.id DESC LIMIT %s"
    page_params.append(limit + 1)
    rows = connection.execute(page_query, tuple(page_params)).fetchall()
    has_more = len(rows) > limit
    rows = rows[:limit]
    return {
        "items": rows,
        "nextCursor": _encode_cursor(rows[-1]) if has_more and rows else None,
    }


def _coach_identity(connection, clerk_user_id: str) -> dict:
    user = connection.execute(
        """
        SELECT id, role, username, display_name, region_state
        FROM users
        WHERE clerk_id = %s
        """,
        (clerk_user_id,),
    ).fetchone()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Account setup is still syncing. Please try again.",
        )
    if user["role"] != "COACH":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="A coach account is required",
        )
    profile = connection.execute(
        """
        SELECT id, coach_uuid, coach_type, region_state, bio, created_at
        FROM coach_profiles
        WHERE user_id = %s
        """,
        (user["id"],),
    ).fetchone()
    if not profile:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Complete coach onboarding first",
        )
    return {**user, **profile, "user_id": user["id"]}


def _require_squad_staff(connection, squad_id: UUID, coach_user_id: UUID) -> dict:
    row = connection.execute(
        """
        SELECT sf.role, sf.status
        FROM squad_staff sf
        WHERE sf.squad_id = %s
          AND sf.coach_user_id = %s
          AND sf.status = 'ACTIVE'
        """,
        (squad_id, coach_user_id),
    ).fetchone()
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Squad not found",
        )
    return row


def _require_head_coach(identity: dict) -> None:
    if identity["coach_type"] != CoachType.HEAD_COACH.value:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a head coach can perform this action",
        )


def _generate_code(prefix: str) -> str:
    return f"{prefix}-{secrets.randbelow(9000) + 1000}"


def _generate_player_uuid() -> str:
    return f"ELE{secrets.token_hex(16).upper()}"


def _create_coach_profile(
    pool: ConnectionPool,
    clerk_user_id: str,
    payload: CoachOnboardingInput,
) -> dict:
    with transaction(pool) as connection:
        user = connection.execute(
            "SELECT id, role FROM users WHERE clerk_id = %s FOR UPDATE",
            (clerk_user_id,),
        ).fetchone()
        if not user:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Account setup is still syncing. Please try again.",
            )
        if user["role"] != "COACH":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only synchronized coach accounts can complete onboarding",
            )
        existing = connection.execute(
            "SELECT id FROM coach_profiles WHERE user_id = %s",
            (user["id"],),
        ).fetchone()
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This account already has a coach profile",
            )

        profile = None
        for _ in range(COACH_CODE_ATTEMPTS):
            profile = connection.execute(
                """
                INSERT INTO coach_profiles (
                    user_id, coach_uuid, coach_type, region_state, bio
                )
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (coach_uuid) DO NOTHING
                RETURNING id, user_id, coach_uuid, coach_type,
                          region_state, bio, created_at
                """,
                (
                    user["id"],
                    _generate_code("ELC"),
                    payload.coach_type.value,
                    payload.region_state,
                    payload.bio,
                ),
            ).fetchone()
            if profile:
                break
        if not profile:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="A unique coach code could not be generated",
            )

        connection.execute(
            """
            UPDATE users
            SET onboarded = TRUE,
                region_state = COALESCE(%s, region_state),
                updated_at = NOW()
            WHERE id = %s
            """,
            (payload.region_state, user["id"]),
        )
        return _camelize(profile)


@router.post("/onboarding", status_code=status.HTTP_201_CREATED)
async def onboard_platform_coach(
    payload: CoachOnboardingInput,
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        profile = await run_in_threadpool(
            _create_coach_profile,
            pool,
            current_user.clerk_user_id,
            payload,
        )
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error

    await _sync_clerk_onboarding(request, current_user.clerk_user_id)
    return profile


@router.get("/me")
def get_platform_coach(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as connection:
            identity = _coach_identity(connection, current_user.clerk_user_id)
            squads = _page(
                connection,
                """
                SELECT page_row.id, page_row.squad_code AS "squadCode",
                       page_row.name, page_row.age_category AS "ageCategory",
                       page_row.logo_url AS "logoUrl",
                       page_row.region_state AS "regionState",
                       page_row.staff_role AS role,
                       page_row.staff_status AS status,
                       page_row.created_at
                FROM (
                  SELECT s.id, s.squad_code, s.name, s.age_category,
                         s.logo_url, s.region_state,
                         sf.status AS staff_status, sf.role AS staff_role,
                         s.created_at
                  FROM squad_staff sf
                  JOIN squads s ON s.id = sf.squad_id
                  WHERE sf.coach_user_id = %s
                    AND sf.status IN ('ACTIVE', 'PENDING')
                ) AS page_row
                WHERE TRUE
                """,
                (identity["user_id"],),
                cursor,
                limit,
            )
            # Keep the timestamp and UUID available to the cursor encoder.
            items = squads["items"]
            return {
                "coach": {
                    "id": identity["user_id"],
                    "coachUuid": identity["coach_uuid"],
                    "coachType": identity["coach_type"],
                    "regionState": identity["region_state"],
                    "bio": identity["bio"],
                    "username": identity["username"],
                    "displayName": identity["display_name"],
                    "createdAt": identity["created_at"],
                },
                "squads": {
                    "items": [
                        _camelize({
                            key: value for key, value in item.items()
                            if key != "created_at"
                        })
                        for item in items
                    ],
                    "nextCursor": squads["nextCursor"],
                },
            }
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/staff/search")
def search_coach_staff(
    q: Annotated[str, Query(min_length=2, max_length=100)],
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as connection:
            _coach_identity(connection, current_user.clerk_user_id)
            needle = q.strip().lower()
            if len(needle) < 2:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Search query must contain at least two characters",
                )
            page = _page(
                connection,
                """
                SELECT page_row.id, page_row.coach_uuid AS "coachUuid",
                       page_row.coach_type AS "coachType",
                       page_row.username, page_row.display_name AS "displayName",
                       page_row.region_state AS "regionState", page_row.created_at
                FROM (
                  SELECT cp.id, cp.coach_uuid, cp.coach_type, cp.created_at,
                         u.username, u.display_name, cp.region_state
                  FROM coach_profiles cp
                  JOIN users u ON u.id = cp.user_id
                  WHERE u.role = 'COACH'
                    AND (LOWER(cp.coach_uuid) LIKE %s
                         OR LOWER(u.username) LIKE %s)
                ) AS page_row
                WHERE TRUE
                """,
                (f"{needle}%", f"{needle}%"),
                cursor,
                limit,
            )
            return _page_response(page)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.post(
    "/squads/{squad_id}/invite-assistant",
    status_code=status.HTTP_201_CREATED,
)
def invite_assistant_coach(
    squad_id: UUID,
    payload: AssistantInviteInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as connection:
            inviter = _coach_identity(connection, current_user.clerk_user_id)
            _require_head_coach(inviter)
            staff = _require_squad_staff(connection, squad_id, inviter["user_id"])
            if staff["role"] != "HEAD_COACH":
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Only the squad head coach can invite staff",
                )

            if payload.coach_uuid:
                invitee = connection.execute(
                    """
                    SELECT cp.user_id, cp.coach_type
                    FROM coach_profiles cp
                    WHERE cp.coach_uuid = %s
                    """,
                    (payload.coach_uuid,),
                ).fetchone()
            else:
                invitee = connection.execute(
                    """
                    SELECT cp.user_id, cp.coach_type
                    FROM coach_profiles cp
                    WHERE cp.user_id = %s
                    """,
                    (payload.user_id,),
                ).fetchone()
            if not invitee or invitee["coach_type"] != "ASSISTANT_COACH":
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Assistant coach not found",
                )
            row = connection.execute(
                """
                INSERT INTO squad_staff (
                    squad_id, coach_user_id, role, status, invited_by
                )
                VALUES (%s, %s, 'ASSISTANT_COACH', 'PENDING', %s)
                ON CONFLICT (squad_id, coach_user_id) DO NOTHING
                RETURNING id, squad_id, coach_user_id, role, status, created_at
                """,
                (squad_id, invitee["user_id"], inviter["user_id"]),
            ).fetchone()
            if not row:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="This coach already has a staff invitation or membership",
                )
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/staff-invites")
def list_staff_invites(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            if coach["coach_type"] != "ASSISTANT_COACH":
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Only assistant coaches can view staff invitations",
                )
            page = _page(
                connection,
                """
                SELECT page_row.id, page_row.squad_id AS "squadId",
                       page_row.squad_code AS "squadCode",
                       page_row.squad_name AS "squadName",
                       page_row.invited_by AS "invitedBy",
                       page_row.created_at
                FROM (
                  SELECT sf.id, sf.squad_id, s.squad_code, s.name AS squad_name,
                         sf.invited_by, sf.created_at
                  FROM squad_staff sf
                  JOIN squads s ON s.id = sf.squad_id
                  WHERE sf.coach_user_id = %s
                    AND sf.role = 'ASSISTANT_COACH'
                    AND sf.status = 'PENDING'
                ) AS page_row
                WHERE TRUE
                """,
                (coach["user_id"],),
                cursor,
                limit,
            )
            return _page_response(page)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/staff-invites/{invite_id}")
def respond_to_staff_invite(
    invite_id: UUID,
    payload: StaffInviteDecisionInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    decision = payload.status.value
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            if coach["coach_type"] != "ASSISTANT_COACH":
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Only assistant coaches can respond to staff invitations",
                )
            row = connection.execute(
                """
                UPDATE squad_staff
                SET status = %s
                WHERE id = %s AND coach_user_id = %s
                  AND role = 'ASSISTANT_COACH' AND status = 'PENDING'
                RETURNING id, squad_id, coach_user_id, role, status, created_at
                """,
                (
                    "ACTIVE" if decision == StaffInviteStatus.ACCEPTED.value else "DECLINED",
                    invite_id,
                    coach["user_id"],
                ),
            ).fetchone()
            if not row:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Pending staff invitation not found",
                )
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.post("/squads", status_code=status.HTTP_201_CREATED)
def create_platform_squad(
    payload: SquadCreateInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_head_coach(coach)
            row = None
            for _ in range(SQUAD_CODE_ATTEMPTS):
                row = connection.execute(
                    """
                    INSERT INTO squads (
                      squad_code, name, squad_category, region_state, coach_id,
                      head_coach_id, age_category, logo_url
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (squad_code) DO NOTHING
                    RETURNING id, squad_code, name, squad_category,
                              region_state, age_category, logo_url, created_at
                    """,
                    (
                        _generate_code("SE"),
                        payload.name.strip(),
                        payload.squad_category.value,
                        payload.region_state,
                        coach["user_id"],
                        coach["user_id"],
                        payload.age_category.value,
                        str(payload.logo_url) if payload.logo_url else None,
                    ),
                ).fetchone()
                if row:
                    break
            if not row:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="A unique squad code could not be generated",
                )
            connection.execute(
                """
                INSERT INTO squad_staff (
                  squad_id, coach_user_id, role, status, invited_by
                )
                VALUES (%s, %s, 'HEAD_COACH', 'ACTIVE', %s)
                """,
                (row["id"], coach["user_id"], coach["user_id"]),
            )
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/squads")
def list_platform_squads(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            return _page_response(_page(
                connection,
                """
                SELECT page_row.id, page_row.squad_code AS "squadCode",
                       page_row.name, page_row.age_category AS "ageCategory",
                       page_row.logo_url AS "logoUrl",
                       page_row.squad_category AS "squadCategory",
                       page_row.region_state AS "regionState",
                       page_row.staff_role AS role,
                       page_row.staff_status AS status,
                       page_row.created_at
                FROM (
                  SELECT s.id, s.squad_code, s.name, s.age_category,
                         s.logo_url, s.squad_category, s.region_state,
                         sf.role AS staff_role, sf.status AS staff_status,
                         s.created_at
                  FROM squad_staff sf
                  JOIN squads s ON s.id = sf.squad_id
                  WHERE sf.coach_user_id = %s AND sf.status IN ('ACTIVE', 'PENDING')
                ) AS page_row
                WHERE TRUE
                """,
                (coach["user_id"],),
                cursor,
                limit,
            ))
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/players/search")
def search_platform_players(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
    q: str | None = None,
    region: str | None = None,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as connection:
            _coach_identity(connection, current_user.clerk_user_id)
            conditions = ["u.role = 'PLAYER'", "u.is_roster_placeholder = FALSE"]
            params: list[object] = []
            if q and q.strip():
                conditions.append("u.player_uuid LIKE %s")
                params.append(q.strip().upper() + "%")
            if region and region.strip():
                conditions.append("LOWER(u.region_state) = LOWER(%s)")
                params.append(region.strip())
            if not ((q and q.strip()) or (region and region.strip())):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Provide an ELE player UUID query or region",
                )
            page = _page(
                connection,
                f"""
                SELECT page_row.id, page_row.player_uuid AS "playerUuid",
                       page_row.username, page_row.display_name AS "displayName",
                       page_row.region_state AS "regionState", page_row.created_at
                FROM (
                  SELECT u.id, u.player_uuid, u.username, u.display_name,
                         u.region_state, u.created_at
                  FROM users u
                  WHERE {' AND '.join(conditions)}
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


@router.post("/squads/{squad_id}/invite-player", status_code=status.HTTP_201_CREATED)
def invite_platform_player(
    squad_id: UUID,
    payload: PlayerInviteInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_squad_staff(connection, squad_id, coach["user_id"])
            player = connection.execute(
                "SELECT id FROM users WHERE id = %s AND role = 'PLAYER'",
                (payload.user_id,),
            ).fetchone()
            if not player:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Registered player not found",
                )
            existing = connection.execute(
                """
                SELECT id FROM squad_invites
                WHERE squad_id = %s AND player_user_id = %s AND status = 'PENDING'
                """,
                (squad_id, payload.user_id),
            ).fetchone()
            if existing:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="This player already has a pending squad invitation",
                )
            row = connection.execute(
                """
                INSERT INTO squad_invites (
                  squad_id, player_user_id, invited_by_coach_id, membership_type
                )
                VALUES (%s, %s, %s, %s)
                RETURNING id, squad_id, player_user_id, invited_by_coach_id,
                          membership_type, status, created_at
                """,
                (
                    squad_id,
                    payload.user_id,
                    coach["user_id"],
                    payload.membership_type.value,
                ),
            ).fetchone()
            return _camelize(row)
    except HTTPException:
        raise
    except UniqueViolation as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This player already has a pending squad invitation",
        ) from error
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.post(
    "/squads/{squad_id}/players/pre-register",
    status_code=status.HTTP_201_CREATED,
)
def pre_register_squad_player(
    squad_id: UUID,
    payload: CreateRosterClaimInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_squad_staff(connection, squad_id, coach["user_id"])
            player = None
            for _ in range(5):
                player_uuid = _generate_player_uuid()
                row = connection.execute(
                    """
                    INSERT INTO users (
                      clerk_id, role, onboarded, player_uuid, username,
                      display_name, position, is_roster_placeholder,
                      pre_registered_name
                    )
                    VALUES (%s, 'PLAYER', FALSE, %s, %s, %s, %s, TRUE, TRUE)
                    ON CONFLICT DO NOTHING
                    RETURNING id, player_uuid, username, display_name, position
                    """,
                    (
                        f"pending_player:{player_uuid}",
                        player_uuid,
                        f"pending_{player_uuid[3:].lower()}",
                        payload.full_name,
                        payload.position_detail.value,
                    ),
                ).fetchone()
                if row:
                    player = row
                    break
            if not player:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="A unique player identity could not be created. Please try again.",
                )
            connection.execute(
                """
                INSERT INTO squad_memberships (
                  squad_id, user_id, membership_type, status, role
                )
                VALUES (%s, %s, 'PRIMARY', 'ACTIVE', 'PLAYER')
                """,
                (squad_id, player["id"]),
            )
            return {
                "id": str(player["id"]),
                "playerUuid": player["player_uuid"],
                "username": player["username"],
                "displayName": player["display_name"],
                "position": player["position"],
                "isRosterPlaceholder": True,
            }
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/squads/{squad_id}/roster")
def get_platform_roster(
    squad_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = DEFAULT_PAGE_SIZE,
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_squad_staff(connection, squad_id, coach["user_id"])
            return _page_response(_page(
                connection,
                """
                SELECT page_row.id, page_row.player_uuid AS "playerUuid",
                       page_row.display_name AS "displayName",
                       page_row.username, page_row.position, page_row.role,
                       page_row.is_roster_placeholder AS "isRosterPlaceholder",
                       page_row.is_top_eleven AS "isTopEleven",
                       page_row.matches_played AS "matchesPlayed",
                       page_row.goals, page_row.assists,
                       page_row.match_rating AS "matchRating",
                       page_row.created_at
                FROM (
                  SELECT u.id, u.player_uuid, u.display_name, u.username, u.position,
                         u.is_roster_placeholder,
                         sm.role, sm.is_top_eleven,
                         COALESCE(r.matches_played, 0) AS matches_played,
                         COALESCE(r.goals, 0) AS goals,
                         COALESCE(r.assists, 0) AS assists,
                         r.match_rating,
                         sm.joined_at AS created_at
                  FROM squad_memberships sm
                  JOIN users u ON u.id = sm.user_id
                  LEFT JOIN LATERAL (
                    SELECT pmr.matches_played, pmr.goals, pmr.assists, pmr.match_rating
                    FROM player_match_ratings pmr
                    WHERE pmr.user_id = u.id AND pmr.squad_id = sm.squad_id
                    ORDER BY pmr.created_at DESC, pmr.id DESC
                    LIMIT 1
                  ) r ON TRUE
                  WHERE sm.squad_id = %s
                    AND sm.status = 'ACTIVE'
                    AND sm.role IN ('PLAYER', 'CAPTAIN')
                ) AS page_row
                WHERE TRUE
                """,
                (squad_id,),
                cursor,
                limit,
            ))
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.get("/squads/{squad_id}/roster-claims")
def list_roster_claims(
    squad_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_squad_staff(connection, squad_id, coach["user_id"])
            rows = connection.execute(
                """
                SELECT id, display_name AS "fullName",
                       position_detail AS "positionDetail", status, expires_at AS "expiresAt"
                FROM squad_roster_claims
                WHERE squad_id = %s AND status = 'PENDING' AND expires_at > NOW()
                ORDER BY created_at DESC, id DESC
                """,
                (squad_id,),
            ).fetchall()
            return {"items": rows}
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.post(
    "/squads/{squad_id}/roster-claims",
    status_code=status.HTTP_201_CREATED,
)
def create_roster_claim(
    squad_id: UUID,
    payload: CreateRosterClaimInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    position_category = {
        PlayerPositionDetail.GK: "Goalkeeper",
        PlayerPositionDetail.LB: "Defender",
        PlayerPositionDetail.CB: "Defender",
        PlayerPositionDetail.RB: "Defender",
        PlayerPositionDetail.LWB: "Defender",
        PlayerPositionDetail.RWB: "Defender",
        PlayerPositionDetail.CDM: "Midfielder",
        PlayerPositionDetail.CM: "Midfielder",
        PlayerPositionDetail.CAM: "Midfielder",
        PlayerPositionDetail.LM: "Midfielder",
        PlayerPositionDetail.RM: "Midfielder",
        PlayerPositionDetail.LW: "Forward",
        PlayerPositionDetail.RW: "Forward",
        PlayerPositionDetail.SS: "Forward",
        PlayerPositionDetail.CF: "Forward",
        PlayerPositionDetail.ST: "Forward",
    }[payload.position_detail]
    claim_code = secrets.token_urlsafe(32)
    claim_code_hash = hashlib.sha256(claim_code.encode("utf-8")).hexdigest()

    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_squad_staff(connection, squad_id, coach["user_id"])
            row = connection.execute(
                """
                INSERT INTO squad_roster_claims (
                    squad_id, created_by, claim_code_hash, display_name,
                    primary_position, position_detail, membership_type
                )
                VALUES (%s, %s, %s, %s, %s, %s, 'PRIMARY')
                RETURNING id, display_name, primary_position, position_detail,
                          membership_type, expires_at
                """,
                (
                    squad_id,
                    coach["user_id"],
                    claim_code_hash,
                    payload.full_name,
                    position_category,
                    payload.position_detail.value,
                ),
            ).fetchone()
            return {
                "id": str(row["id"]),
                "fullName": row["display_name"],
                "primaryPosition": row["primary_position"],
                "positionDetail": row["position_detail"],
                "membershipType": row["membership_type"],
                "expiresAt": row["expires_at"],
                "claimCode": claim_code,
            }
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.delete(
    "/squads/{squad_id}/roster-claims/{claim_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def revoke_roster_claim(
    squad_id: UUID,
    claim_id: UUID,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> None:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_squad_staff(connection, squad_id, coach["user_id"])
            row = connection.execute(
                """
                UPDATE squad_roster_claims
                SET status = 'REVOKED'
                WHERE id = %s AND squad_id = %s AND status = 'PENDING'
                RETURNING id
                """,
                (claim_id, squad_id),
            ).fetchone()
            if not row:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Pending player claim was not found",
                )
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.patch("/squads/{squad_id}/captain")
def assign_platform_captain(
    squad_id: UUID,
    payload: CaptainInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_squad_staff(connection, squad_id, coach["user_id"])
            connection.execute(
                "SELECT id FROM squads WHERE id = %s FOR UPDATE",
                (squad_id,),
            ).fetchone()
            membership = connection.execute(
                """
                SELECT id FROM squad_memberships
                WHERE squad_id = %s AND user_id = %s
                  AND status = 'ACTIVE' AND role IN ('PLAYER', 'CAPTAIN')
                FOR UPDATE
                """,
                (squad_id, payload.user_id),
            ).fetchone()
            if not membership:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Active squad player not found",
                )
            connection.execute(
                """
                UPDATE squad_memberships
                SET role = 'PLAYER'
                WHERE squad_id = %s AND status = 'ACTIVE' AND role = 'CAPTAIN'
                """,
                (squad_id,),
            )
            row = connection.execute(
                """
                UPDATE squad_memberships
                SET role = 'CAPTAIN'
                WHERE id = %s
                RETURNING id, squad_id, user_id, role, is_top_eleven
                """,
                (membership["id"],),
            ).fetchone()
            return _camelize(row)
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error


@router.post("/squads/{squad_id}/players/{user_id}/stats")
def update_platform_player_stats(
    squad_id: UUID,
    user_id: UUID,
    payload: PlayerStatsInput,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    pool: Annotated[ConnectionPool, Depends(get_pool)],
) -> dict:
    try:
        with transaction(pool) as connection:
            coach = _coach_identity(connection, current_user.clerk_user_id)
            _require_squad_staff(connection, squad_id, coach["user_id"])
            membership = connection.execute(
                """
                SELECT id FROM squad_memberships
                WHERE squad_id = %s AND user_id = %s AND status = 'ACTIVE'
                  AND role IN ('PLAYER', 'CAPTAIN')
                FOR UPDATE
                """,
                (squad_id, user_id),
            ).fetchone()
            if not membership:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Active squad player not found",
                )
            row = connection.execute(
                """
                INSERT INTO player_match_ratings (
                  player_id, user_id, squad_id, matches_played, goals, assists,
                  rating, match_rating, coach_notes, recorded_by, played_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
                RETURNING id, user_id, squad_id, matches_played, goals,
                          assists, match_rating, coach_notes, recorded_by,
                          created_at
                """,
                (
                    user_id,
                    user_id,
                    squad_id,
                    payload.matches_played,
                    payload.goals,
                    payload.assists,
                    payload.match_rating,
                    payload.match_rating,
                    payload.coach_notes,
                    coach["user_id"],
                ),
            ).fetchone()
            connection.execute(
                """
                UPDATE squad_memberships
                SET is_top_eleven = %s
                WHERE id = %s
                """,
                (payload.is_top_eleven, membership["id"]),
            )
            return _camelize({**row, "is_top_eleven": payload.is_top_eleven})
    except HTTPException:
        raise
    except (PoolTimeout, psycopg.Error) as error:
        raise _http_database_error(error) from error
