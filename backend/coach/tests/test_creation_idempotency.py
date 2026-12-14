from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
from threading import RLock
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from coach.auth import AuthenticatedUser, get_current_user
from coach.config import Settings
from coach.main import create_app
from coach.routes import get_pool


class FakeResult:
    def __init__(self, row: dict | None = None) -> None:
        self.row = row

    def fetchone(self) -> dict | None:
        return self.row


class FakeConnection:
    def __init__(self, state: dict, database: "FakeCoachDatabase") -> None:
        self.state = state
        self.database = database

    def execute(self, query: str, params: tuple = ()) -> FakeResult:
        normalized = " ".join(query.split()).lower()

        if normalized.startswith("select id, role, username, display_name, region_state from users"):
            return FakeResult(self.state["coach_user"])
        if normalized.startswith("select id, coach_uuid, coach_type, region_state, bio, created_at from coach_profiles"):
            return FakeResult(self.state["coach_profile"])
        if normalized.startswith("select sf.role, sf.status from squad_staff"):
            squad_id, coach_user_id = params
            return FakeResult(
                self.state["staff"].get((squad_id, coach_user_id))
            )
        if normalized.startswith("select archived_at from squads"):
            squad = self.state["squads"].get(params[0])
            return FakeResult(
                {"archived_at": squad.get("archived_at")} if squad else None
            )

        if normalized.startswith("insert into coach_squad_creation_requests"):
            coach_user_id, key, fingerprint, squad_id = params
            request_key = (coach_user_id, key)
            if request_key in self.state["squad_requests"]:
                return FakeResult()
            self.state["squad_requests"][request_key] = {
                "request_fingerprint": fingerprint,
                "squad_id": squad_id,
            }
            return FakeResult({"squad_id": squad_id})
        if normalized.startswith("select request_fingerprint, squad_id from coach_squad_creation_requests"):
            coach_user_id, key = params
            return FakeResult(
                self.state["squad_requests"].get((coach_user_id, key))
            )
        if normalized.startswith("insert into squads"):
            if self.database.fail_next_squad_insert:
                self.database.fail_next_squad_insert = False
                raise psycopg.OperationalError("temporary database failure")
            (
                squad_id,
                squad_code,
                name,
                category,
                region,
                coach_id,
                head_coach_id,
                age_category,
                logo_url,
            ) = params
            if any(
                row["squad_code"] == squad_code
                for row in self.state["squads"].values()
            ):
                return FakeResult()
            row = {
                "id": squad_id,
                "squad_code": squad_code,
                "name": name,
                "squad_category": category,
                "region_state": region,
                "coach_id": coach_id,
                "head_coach_id": head_coach_id,
                "age_category": age_category,
                "logo_url": logo_url,
                "created_at": datetime.now(timezone.utc),
            }
            self.state["squads"][squad_id] = row
            return FakeResult(row)
        if normalized.startswith("insert into squad_staff"):
            squad_id, coach_user_id, _invited_by = params
            self.state["staff"][(squad_id, coach_user_id)] = {
                "role": "HEAD_COACH",
                "status": "ACTIVE",
            }
            return FakeResult()
        if normalized.startswith("select id, squad_code, name, squad_category, region_state, age_category, logo_url, created_at from squads"):
            squad_id, coach_user_id = params
            row = self.state["squads"].get(squad_id)
            if row and row["head_coach_id"] == coach_user_id:
                return FakeResult(row)
            return FakeResult()

        if normalized.startswith("insert into coach_player_preregistration_requests"):
            coach_user_id, key, fingerprint, player_user_id = params
            request_key = (coach_user_id, key)
            if request_key in self.state["player_requests"]:
                return FakeResult()
            self.state["player_requests"][request_key] = {
                "request_fingerprint": fingerprint,
                "player_user_id": player_user_id,
            }
            return FakeResult({"player_user_id": player_user_id})
        if normalized.startswith("select request_fingerprint, player_user_id from coach_player_preregistration_requests"):
            coach_user_id, key = params
            return FakeResult(
                self.state["player_requests"].get((coach_user_id, key))
            )
        if normalized.startswith("insert into users"):
            if self.database.fail_next_player_insert:
                self.database.fail_next_player_insert = False
                raise psycopg.OperationalError("temporary database failure")
            (
                player_id,
                clerk_id,
                player_uuid,
                username,
                display_name,
                position,
            ) = params
            if any(
                row["player_uuid"] == player_uuid or row["username"] == username
                for row in self.state["players"].values()
            ):
                return FakeResult()
            row = {
                "id": player_id,
                "player_uuid": player_uuid,
                "username": username,
                "display_name": display_name,
                "position": position,
                "is_roster_placeholder": True,
                "clerk_id": clerk_id,
            }
            self.state["players"][player_id] = row
            return FakeResult(row)
        if normalized.startswith("insert into squad_memberships"):
            squad_id, player_id = params
            self.state["memberships"].add((squad_id, player_id))
            return FakeResult()
        if normalized.startswith("select u.id, u.player_uuid, u.username, u.display_name, u.position, u.is_roster_placeholder from users"):
            player_id, squad_id = params
            row = self.state["players"].get(player_id)
            if row and (squad_id, player_id) in self.state["memberships"]:
                return FakeResult(row)
            return FakeResult()

        raise AssertionError(f"Unexpected query: {query}")


class FakeCoachDatabase:
    def __init__(self) -> None:
        self.coach_user_id = uuid4()
        self.seed_squad_id = uuid4()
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
                "created_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
            },
            "squads": {},
            "staff": {},
            "squad_requests": {},
            "players": {},
            "player_requests": {},
            "memberships": set(),
        }
        self.state["squads"][self.seed_squad_id] = {
            "id": self.seed_squad_id,
            "squad_code": "SE-1234",
            "name": "Existing Squad",
            "head_coach_id": self.coach_user_id,
            "created_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
        }
        self.state["staff"][(self.seed_squad_id, self.coach_user_id)] = {
            "role": "HEAD_COACH",
            "status": "ACTIVE",
        }
        self.lock = RLock()
        self.fail_next_squad_insert = False
        self.fail_next_player_insert = False

    @contextmanager
    def transaction(self, _pool):
        with self.lock:
            working_state = deepcopy(self.state)
            try:
                yield FakeConnection(working_state, self)
            except Exception:
                raise
            else:
                self.state = working_state


@pytest.fixture
def creation_client(monkeypatch: pytest.MonkeyPatch):
    settings = Settings(
        _env_file=None,
        database_url="postgresql://test:test@127.0.0.1/test",
        clerk_issuer_url="https://clerk.example.test",
        frontend_origin="http://127.0.0.1:5173",
        clerk_secret_key="sk_test_unit_test_secret",
    )
    app = create_app(settings, initialize_services=False)
    database = FakeCoachDatabase()
    monkeypatch.setattr("coach.platform_routes.transaction", database.transaction)
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        "user_test_coach"
    )
    app.dependency_overrides[get_pool] = lambda: database
    with TestClient(app) as client:
        yield client, database


def _create_squad(
    client: TestClient,
    key: UUID,
    payload: dict | None = None,
):
    return client.post(
        "/api/coach/squads",
        headers={"Idempotency-Key": str(key)},
        json=payload
        or {
            "name": "Northside FC",
            "ageCategory": "U17",
            "squadCategory": "REGULATED_CLUB",
            "regionState": "Lagos",
        },
    )


def _create_player(
    client: TestClient,
    squad_id: UUID,
    key: UUID,
    payload: dict | None = None,
):
    return client.post(
        f"/api/coach/squads/{squad_id}/players/pre-register",
        headers={"Idempotency-Key": str(key)},
        json=payload or {"fullName": "Jordan Player", "positionDetail": "CM"},
    )


def test_squad_same_key_and_payload_returns_original(creation_client) -> None:
    client, database = creation_client
    key = uuid4()

    first = _create_squad(client, key)
    retry = _create_squad(client, key)

    assert first.status_code == retry.status_code == 201
    assert first.json() == retry.json()
    assert first.json()["logoUrl"] is None
    assert len(database.state["squads"]) == 2
    assert len(database.state["squad_requests"]) == 1


def test_squad_same_key_with_different_payload_is_rejected(creation_client) -> None:
    client, database = creation_client
    key = uuid4()

    assert _create_squad(client, key).status_code == 201
    changed = _create_squad(client, key, {"name": "Eastside FC", "ageCategory": "U17"})

    assert changed.status_code == 409
    assert len(database.state["squad_requests"]) == 1
    assert len(database.state["squads"]) == 2


def test_squad_new_key_allows_intentional_creation(creation_client) -> None:
    client, database = creation_client

    first = _create_squad(client, uuid4())
    second = _create_squad(client, uuid4())

    assert first.status_code == second.status_code == 201
    assert first.json()["id"] != second.json()["id"]
    assert len(database.state["squads"]) == 3


def test_concurrent_squad_requests_with_same_key_create_one_squad(
    creation_client,
) -> None:
    from concurrent.futures import ThreadPoolExecutor

    client, database = creation_client
    key = uuid4()

    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(executor.map(lambda _: _create_squad(client, key), range(2)))

    assert [response.status_code for response in responses] == [201, 201]
    assert responses[0].json() == responses[1].json()
    assert len(database.state["squads"]) == 2
    assert len(database.state["squad_requests"]) == 1


def test_failed_squad_request_can_retry_with_same_key(creation_client) -> None:
    client, database = creation_client
    key = uuid4()
    database.fail_next_squad_insert = True

    failed = _create_squad(client, key)
    retried = _create_squad(client, key)

    assert failed.status_code == 503
    assert retried.status_code == 201
    assert len(database.state["squad_requests"]) == 1
    assert len(database.state["squads"]) == 2


def test_player_same_key_and_payload_returns_original(creation_client) -> None:
    client, database = creation_client
    key = uuid4()

    first = _create_player(client, database.seed_squad_id, key)
    retry = _create_player(client, database.seed_squad_id, key)

    assert first.status_code == retry.status_code == 201
    assert first.json() == retry.json()
    assert len(database.state["players"]) == 1
    assert len(database.state["memberships"]) == 1
    assert len(database.state["player_requests"]) == 1


def test_player_same_key_with_different_payload_is_rejected(creation_client) -> None:
    client, database = creation_client
    key = uuid4()

    assert _create_player(client, database.seed_squad_id, key).status_code == 201
    changed = _create_player(
        client,
        database.seed_squad_id,
        key,
        {"fullName": "Different Player", "positionDetail": "LW"},
    )

    assert changed.status_code == 409
    assert len(database.state["players"]) == 1
    assert len(database.state["memberships"]) == 1


def test_player_new_key_allows_intentional_creation(creation_client) -> None:
    client, database = creation_client

    first = _create_player(client, database.seed_squad_id, uuid4())
    second = _create_player(client, database.seed_squad_id, uuid4())

    assert first.status_code == second.status_code == 201
    assert first.json()["playerUuid"] != second.json()["playerUuid"]
    assert len(database.state["players"]) == 2
    assert len(database.state["memberships"]) == 2


def test_concurrent_player_requests_with_same_key_create_one_player(
    creation_client,
) -> None:
    from concurrent.futures import ThreadPoolExecutor

    client, database = creation_client
    key = uuid4()

    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(
            executor.map(
                lambda _: _create_player(client, database.seed_squad_id, key),
                range(2),
            )
        )

    assert [response.status_code for response in responses] == [201, 201]
    assert responses[0].json() == responses[1].json()
    assert len(database.state["players"]) == 1
    assert len(database.state["memberships"]) == 1
    assert len(database.state["player_requests"]) == 1


def test_failed_player_request_can_retry_with_same_key(creation_client) -> None:
    client, database = creation_client
    key = uuid4()
    database.fail_next_player_insert = True

    failed = _create_player(client, database.seed_squad_id, key)
    retried = _create_player(client, database.seed_squad_id, key)

    assert failed.status_code == 503
    assert retried.status_code == 201
    assert len(database.state["players"]) == 1
    assert len(database.state["memberships"]) == 1
    assert len(database.state["player_requests"]) == 1


def test_idempotency_key_is_allowed_by_cors(creation_client) -> None:
    client, _database = creation_client

    response = client.options(
        "/api/coach/squads",
        headers={
            "Origin": "http://127.0.0.1:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type,idempotency-key",
        },
    )

    assert response.status_code == 200
    assert "idempotency-key" in response.headers["access-control-allow-headers"].lower()
