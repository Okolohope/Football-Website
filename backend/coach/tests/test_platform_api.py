from __future__ import annotations

import re
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError

from coach.config import Settings
from coach.main import create_app
from coach.platform_routes import (
    _decode_cursor,
    _encode_cursor,
    _generate_code,
    _generate_player_uuid,
    _page,
)
from coach.platform_schemas import CreateRosterClaimInput, StaffInviteDecisionInput


class FakeConnection:
    def __init__(self, rows: list[dict]) -> None:
        self.rows = rows
        self.query = ""
        self.params: tuple = ()

    def execute(self, query: str, params: tuple) -> FakeConnection:
        self.query = query
        self.params = params
        return self

    def fetchall(self) -> list[dict]:
        return self.rows


def test_codes_match_database_formats() -> None:
    assert re.fullmatch(r"ELC-[0-9]{4}", _generate_code("ELC"))
    assert re.fullmatch(r"SE-[0-9]{4}", _generate_code("SE"))
    assert re.fullmatch(r"ELE[A-F0-9]{32}", _generate_player_uuid())


def test_staff_invite_decision_rejects_invalid_status_and_extra_fields() -> None:
    with pytest.raises(ValidationError):
        StaffInviteDecisionInput(status="PENDING")
    with pytest.raises(ValidationError):
        StaffInviteDecisionInput(status="ACCEPTED", ownerId="another-user")


def test_roster_claim_input_trims_name_and_accepts_specific_position() -> None:
    payload = CreateRosterClaimInput(
        fullName="  Jordan Player  ",
        positionDetail="LW",
    )

    assert payload.full_name == "Jordan Player"
    assert payload.position_detail.value == "LW"
    with pytest.raises(ValidationError):
        CreateRosterClaimInput(fullName=" ", positionDetail="LW")
    with pytest.raises(ValidationError):
        CreateRosterClaimInput(fullName="Jordan Player", positionDetail="INVALID")


def test_cursor_pagination_uses_created_at_and_id_without_offset() -> None:
    created_at = datetime(2026, 1, 1, tzinfo=UTC)
    first_id = uuid4()
    second_id = uuid4()
    rows = [
        {"id": first_id, "created_at": created_at},
        {"id": second_id, "created_at": created_at},
        {"id": uuid4(), "created_at": created_at},
    ]
    connection = FakeConnection(rows)

    page = _page(
        connection,
        "SELECT page_row.id, page_row.created_at FROM rows page_row WHERE TRUE",
        (),
        None,
        2,
    )

    assert len(page["items"]) == 2
    assert _decode_cursor(page["nextCursor"]) == (created_at, second_id)
    assert "OFFSET" not in connection.query.upper()
    assert "ORDER BY page_row.created_at DESC, page_row.id DESC" in connection.query

    cursor = _encode_cursor(rows[0])
    _page(
        connection,
        "SELECT page_row.id, page_row.created_at FROM rows page_row WHERE TRUE",
        (),
        cursor,
        2,
    )
    assert "(page_row.created_at, page_row.id) < (%s, %s)" in connection.query
    assert connection.params == (created_at, first_id, 3)


def test_invalid_cursor_returns_422() -> None:
    with pytest.raises(HTTPException) as error:
        _decode_cursor("not-a-valid-cursor")

    assert error.value.status_code == 422


def test_new_coach_routes_are_registered_and_require_authentication() -> None:
    settings = Settings(
        _env_file=None,
        database_url="postgresql://test:test@127.0.0.1/test",
        clerk_issuer_url="https://clerk.example.test",
        clerk_secret_key="sk_test_unit_test_secret",
        frontend_origin="http://127.0.0.1:5173",
    )
    app = create_app(settings, initialize_services=False)

    with TestClient(app) as client:
        response = client.get("/api/coach/me")
        claims = client.get(
            f"/api/coach/squads/{uuid4()}/roster-claims",
        )
        pre_registration = client.post(
            f"/api/coach/squads/{uuid4()}/players/pre-register",
            json={"fullName": "Jordan Player", "positionDetail": "LW"},
        )

    assert response.status_code == 401
    assert claims.status_code == 401
    assert pre_registration.status_code == 401
