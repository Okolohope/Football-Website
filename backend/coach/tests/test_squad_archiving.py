from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
from threading import RLock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from coach.auth import AuthenticatedUser, get_current_user
from coach.config import Settings
from coach.main import create_app
from coach.routes import get_pool


class FakeResult:
    def __init__(self, rows: list[dict] | None = None) -> None:
        self.rows = rows or []

    def fetchone(self) -> dict | None:
        return self.rows[0] if self.rows else None

    def fetchall(self) -> list[dict]:
        return self.rows


class FakeConnection:
    def __init__(self, state: dict) -> None:
        self.state = state

    def execute(self, query: str, params: tuple = ()) -> FakeResult:
        normalized = " ".join(query.split()).lower()

        if normalized.startswith("select id, role, username, display_name, region_state from users"):
            return FakeResult([self.state["coach_user"]])
        if normalized.startswith("select id, coach_uuid, coach_type, region_state, bio, created_at from coach_profiles"):
            return FakeResult([self.state["coach_profile"]])
        if normalized.startswith("select sf.role, sf.status from squad_staff sf"):
            squad_id, coach_user_id = params
            row = self.state["staff"].get((squad_id, coach_user_id))
            return FakeResult([row] if row else [])
        if normalized.startswith("select archived_at from squads"):
            squad = self.state["squads"].get(params[0])
            return FakeResult([{"archived_at": squad["archived_at"]}] if squad else [])
        if normalized.startswith(
            "select s.id, s.name, s.archived_at, s.archived_by from squads s"
        ):
            coach_user_id, squad_id, head_coach_id = params
            squad = self.state["squads"].get(squad_id)
            staff = self.state["staff"].get((squad_id, coach_user_id))
            if (
                squad
                and squad["head_coach_id"] == head_coach_id
                and staff
                and staff["role"] == "HEAD_COACH"
                and staff["status"] == "ACTIVE"
            ):
                return FakeResult([{
                    "id": squad_id,
                    "name": squad["name"],
                    "archived_at": squad["archived_at"],
                    "archived_by": squad["archived_by"],
                }])
            return FakeResult()
        if normalized.startswith("select id from squads where id = %s"):
            squad = self.state["squads"].get(params[0])
            return FakeResult([{"id": params[0]}] if squad else [])
        if normalized.startswith("update squads set archived_at = now()"):
            coach_user_id, squad_id = params
            squad = self.state["squads"][squad_id]
            squad["archived_at"] = datetime.now(timezone.utc)
            squad["archived_by"] = coach_user_id
            return FakeResult([{
                "id": squad_id,
                "archived_at": squad["archived_at"],
                "archived_by": squad["archived_by"],
            }])
        if normalized.startswith("update squads set archived_at = null"):
            (squad_id,) = params
            squad = self.state["squads"][squad_id]
            squad["archived_at"] = None
            squad["archived_by"] = None
            return FakeResult([{
                "id": squad_id,
                "archived_at": None,
                "archived_by": None,
            }])
        if normalized.startswith("select page_row.id") and "from squad_staff sf" in normalized:
            coach_user_id = params[0]
            include_archived = "s.archived_at is not null" in normalized
            rows = []
            for (squad_id, staff_user_id), staff in self.state["staff"].items():
                squad = self.state["squads"][squad_id]
                is_archived = squad["archived_at"] is not None
                if (
                    staff_user_id == coach_user_id
                    and staff["status"] in ("ACTIVE", "PENDING")
                    and is_archived == include_archived
                ):
                    rows.append({
                        "id": squad_id,
                        "squadCode": squad["squad_code"],
                        "name": squad["name"],
                        "ageCategory": squad["age_category"],
                        "logoUrl": None,
                        "squadCategory": "REGULATED_CLUB",
                        "regionState": None,
                        "archivedAt": squad["archived_at"],
                        "archivedBy": squad["archived_by"],
                        "role": staff["role"],
                        "status": staff["status"],
                        "created_at": squad["created_at"],
                    })
            rows.sort(key=lambda row: (row["created_at"], str(row["id"])), reverse=True)
            return FakeResult(rows)

        raise AssertionError(f"Unexpected query: {query}")


class FakeArchiveDatabase:
    def __init__(self) -> None:
        self.coach_user_id = uuid4()
        self.other_coach_user_id = uuid4()
        self.squad_id = uuid4()
        self.other_squad_id = uuid4()
        created_at = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.state = {
            "coach_user": {
                "id": self.coach_user_id,
                "role": "COACH",
                "username": "coach-example",
                "display_name": "Coach Example",
                "region_state": "Lagos",
            },
            "coach_profile": {
                "id": uuid4(),
                "coach_uuid": "ELC-1234",
                "coach_type": "HEAD_COACH",
                "region_state": "Lagos",
                "bio": None,
                "created_at": created_at,
            },
            "squads": {
                self.squad_id: {
                    "id": self.squad_id,
                    "squad_code": "SE-1234",
                    "name": "Northside FC",
                    "age_category": "U17",
                    "head_coach_id": self.coach_user_id,
                    "archived_at": None,
                    "archived_by": None,
                    "created_at": created_at,
                },
                self.other_squad_id: {
                    "id": self.other_squad_id,
                    "squad_code": "SE-5678",
                    "name": "Other FC",
                    "age_category": "U17",
                    "head_coach_id": self.other_coach_user_id,
                    "archived_at": None,
                    "archived_by": None,
                    "created_at": created_at,
                },
            },
            "staff": {
                (self.squad_id, self.coach_user_id): {
                    "role": "HEAD_COACH",
                    "status": "ACTIVE",
                },
                (self.other_squad_id, self.other_coach_user_id): {
                    "role": "HEAD_COACH",
                    "status": "ACTIVE",
                },
            },
            "history": {
                "memberships": [{"squad_id": self.squad_id, "user_id": uuid4()}],
                "training_sessions": [{"squad_id": self.squad_id, "id": uuid4()}],
                "attendance": [{"session_id": uuid4(), "user_id": uuid4()}],
                "friendly_matches": [{"home_squad_id": self.squad_id, "id": uuid4()}],
                "tournament_teams": [{"squad_id": self.squad_id, "id": uuid4()}],
                "fixtures": [{"id": uuid4(), "status": "COMPLETED"}],
                "ratings": [{"squad_id": self.squad_id, "goals": 3}],
                "career_history": [{"squad_id": self.squad_id}],
                "messages": [{"body": "history"}],
                "invites": [{"squad_id": self.squad_id}],
                "claims": [{"squad_id": self.squad_id}],
            },
        }
        self.lock = RLock()

    @contextmanager
    def transaction(self, _pool):
        with self.lock:
            working_state = deepcopy(self.state)
            try:
                yield FakeConnection(working_state)
            except Exception:
                raise
            else:
                self.state = working_state


@pytest.fixture
def archive_client(monkeypatch):
    settings = Settings(
        _env_file=None,
        database_url="postgresql://test:test@127.0.0.1/test",
        clerk_issuer_url="https://clerk.example.test",
        frontend_origin="http://127.0.0.1:5173",
        clerk_secret_key="sk_test_unit_test_secret",
    )
    app = create_app(settings, initialize_services=False)
    database = FakeArchiveDatabase()
    monkeypatch.setattr("coach.platform_routes.transaction", database.transaction)
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        "user_test_coach"
    )
    app.dependency_overrides[get_pool] = lambda: database
    with TestClient(app) as client:
        yield client, database


def test_head_coach_can_archive_and_history_is_unchanged(archive_client) -> None:
    client, database = archive_client
    history_before = deepcopy(database.state["history"])

    response = client.patch(f"/api/coach/squads/{database.squad_id}/archive")

    assert response.status_code == 200
    result = response.json()
    assert result["status"] == "archived"
    assert result["alreadyInRequestedState"] is False
    assert result["archivedBy"] == str(database.coach_user_id)
    assert database.state["squads"][database.squad_id]["archived_at"] is not None
    assert database.state["history"] == history_before


def test_coach_cannot_archive_another_coachs_squad(archive_client) -> None:
    client, database = archive_client

    response = client.patch(f"/api/coach/squads/{database.other_squad_id}/archive")

    assert response.status_code == 403
    assert database.state["squads"][database.other_squad_id]["archived_at"] is None


def test_missing_squad_archive_returns_not_found(archive_client) -> None:
    client, _database = archive_client

    response = client.patch(f"/api/coach/squads/{uuid4()}/archive")

    assert response.status_code == 404


def test_archived_squads_are_only_in_archived_list(archive_client) -> None:
    client, database = archive_client
    client.patch(f"/api/coach/squads/{database.squad_id}/archive")

    active = client.get("/api/coach/squads")
    archived = client.get("/api/coach/squads?archived=true")

    assert active.status_code == archived.status_code == 200
    assert all(item["id"] != str(database.squad_id) for item in active.json()["items"])
    archived_items = archived.json()["items"]
    assert [item["id"] for item in archived_items] == [str(database.squad_id)]
    assert archived_items[0]["archivedAt"] is not None


def test_head_coach_can_restore_and_squad_returns_to_active_list(archive_client) -> None:
    client, database = archive_client
    client.patch(f"/api/coach/squads/{database.squad_id}/archive")

    response = client.patch(f"/api/coach/squads/{database.squad_id}/restore")
    active = client.get("/api/coach/squads")
    archived = client.get("/api/coach/squads?archived=true")

    assert response.status_code == 200
    assert response.json()["status"] == "active"
    assert response.json()["alreadyInRequestedState"] is False
    assert [item["id"] for item in active.json()["items"]] == [str(database.squad_id)]
    assert archived.json()["items"] == []


def test_repeated_archive_and_restore_are_idempotent(archive_client) -> None:
    client, database = archive_client
    first_archive = client.patch(f"/api/coach/squads/{database.squad_id}/archive")
    archived_at = first_archive.json()["archivedAt"]

    repeated_archive = client.patch(
        f"/api/coach/squads/{database.squad_id}/archive"
    )
    first_restore = client.patch(f"/api/coach/squads/{database.squad_id}/restore")
    repeated_restore = client.patch(
        f"/api/coach/squads/{database.squad_id}/restore"
    )

    assert first_archive.status_code == repeated_archive.status_code == 200
    assert repeated_archive.json()["alreadyInRequestedState"] is True
    assert repeated_archive.json()["archivedAt"] == archived_at
    assert first_restore.status_code == repeated_restore.status_code == 200
    assert repeated_restore.json()["alreadyInRequestedState"] is True
    assert database.state["squads"][database.squad_id]["archived_at"] is None


def test_archived_squad_rejects_player_preregistration(archive_client) -> None:
    client, database = archive_client
    client.patch(f"/api/coach/squads/{database.squad_id}/archive")
    history_before = deepcopy(database.state["history"])

    response = client.post(
        f"/api/coach/squads/{database.squad_id}/players/pre-register",
        headers={"Idempotency-Key": str(uuid4())},
        json={"fullName": "Jordan Player", "positionDetail": "CM"},
    )

    assert response.status_code == 409
    assert database.state["history"] == history_before
