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
    def __init__(
        self,
        row: dict | None = None,
        rows: list[dict] | None = None,
    ) -> None:
        self.row = row
        self.rows = rows

    def fetchone(self) -> dict | None:
        return self.row

    def fetchall(self) -> list[dict]:
        if self.rows is not None:
            return self.rows
        return [self.row] if self.row is not None else []


class FakeConnection:
    def __init__(self, state: dict, database: "FakeCoachDatabase") -> None:
        self.state = state
        self.database = database

    def execute(self, query: str, params: tuple = ()) -> FakeResult:
        normalized = " ".join(query.split()).lower()

        if normalized.startswith(
            "select id, role, username, display_name, region_state from users"
        ):
            return FakeResult(self.state["coaches"].get(params[0]))
        if normalized.startswith(
            "select id, coach_uuid, coach_type, region_state, bio, created_at from coach_profiles"
        ):
            return FakeResult(self.state["profiles"].get(params[0]))
        if normalized.startswith("select sf.role, sf.status from squad_staff"):
            squad_id, coach_user_id = params
            return FakeResult(self.state["staff"].get((squad_id, coach_user_id)))
        if normalized.startswith("select archived_at from squads"):
            squad = self.state["squads"].get(params[0])
            return FakeResult(
                {"archived_at": squad["archived_at"]} if squad else None
            )
        if normalized.startswith(
            "select id, home_squad_id, home_score, away_score, goal_events_status "
            "from friendly_matches where id = %s for update"
        ):
            match = self.state["matches"].get(params[0])
            if match:
                return FakeResult(
                    {
                        "id": match["id"],
                        "home_squad_id": match["home_squad_id"],
                        "home_score": match["home_score"],
                        "away_score": match["away_score"],
                        "goal_events_status": match["goal_events_status"],
                    }
                )
            return FakeResult()

        if normalized.startswith(
            'select page_row.id, page_row.home_squad_id as "homesquadid"'
        ):
            coach_user_id = params[0]
            rows = []
            for match in self.state["matches"].values():
                staff_authorized = any(
                    staff_coach_id == coach_user_id
                    and staff["status"] == "ACTIVE"
                    and squad_id in (match["home_squad_id"], match["away_squad_id"])
                    for (squad_id, staff_coach_id), staff in self.state["staff"].items()
                )
                if not staff_authorized:
                    continue
                rows.append({
                    "id": match["id"],
                    "homeSquadId": match["home_squad_id"],
                    "homeSquadName": "Home Squad",
                    "homeSquadCode": "SE-1234",
                    "awaySquadId": match["away_squad_id"],
                    "opponentName": match["opponent_name"],
                    "kickoffAt": match["kickoff_at"],
                    "venue": match["venue"],
                    "homeScore": match["home_score"],
                    "awayScore": match["away_score"],
                    "status": match["status"],
                    "goalEventsStatus": match["goal_events_status"],
                    "created_at": match["created_at"],
                })
            rows.sort(
                key=lambda row: (row["created_at"], str(row["id"])),
                reverse=True,
            )
            return FakeResult(rows=rows[: params[-1]])

        if normalized.startswith(
            "select id, friendly_match_id, team_side, scorer_name, assist_name, "
            "event_order, created_at from friendly_match_goal_events "
            "where friendly_match_id = any(%s)"
        ):
            match_ids = set(params[0])
            rows = [
                event.copy()
                for match_id in match_ids
                for event in self.state["goal_events"].get(match_id, [])
            ]
            rows.sort(key=lambda event: (str(event["friendly_match_id"]), event["event_order"]))
            return FakeResult(rows=rows)

        if normalized.startswith(
            "select id, team_side, scorer_name, assist_name, event_order, created_at "
            "from friendly_match_goal_events where friendly_match_id = %s "
            "order by event_order"
        ):
            return FakeResult(
                rows=[
                    event.copy()
                    for event in self.state["goal_events"].get(params[0], [])
                ]
            )

        if normalized.startswith(
            "delete from friendly_match_goal_events where friendly_match_id = %s"
        ):
            self.state["goal_events"][params[0]] = []
            return FakeResult()

        if normalized.startswith("insert into friendly_match_goal_events"):
            match_id, team_side, scorer_name, assist_name, event_order = params
            event = {
                "id": uuid4(),
                "friendly_match_id": match_id,
                "team_side": team_side,
                "scorer_name": scorer_name,
                "assist_name": assist_name,
                "event_order": event_order,
                "created_at": datetime.now(timezone.utc),
            }
            self.state["goal_events"].setdefault(match_id, []).append(event)
            return FakeResult(event)

        if normalized.startswith(
            "insert into coach_friendly_match_creation_requests"
        ):
            coach_user_id, key, fingerprint, match_id = params
            request_key = (coach_user_id, key)
            if request_key in self.state["match_requests"]:
                return FakeResult()
            self.state["match_requests"][request_key] = {
                "request_fingerprint": fingerprint,
                "friendly_match_id": match_id,
            }
            return FakeResult({"friendly_match_id": match_id})
        if normalized.startswith(
            "select request_fingerprint, friendly_match_id "
            "from coach_friendly_match_creation_requests"
        ):
            coach_user_id, key = params
            return FakeResult(
                self.state["match_requests"].get((coach_user_id, key))
            )
        if normalized.startswith(
            "select id, home_squad_id, away_squad_id, opponent_name, kickoff_at, "
            "venue, home_score, away_score, status, created_at "
            "from friendly_matches where id = %s and created_by_coach_id = %s"
        ):
            match_id, coach_user_id = params
            row = self.state["matches"].get(match_id)
            if row and row["created_by_coach_id"] == coach_user_id:
                return FakeResult(row)
            return FakeResult()
        if normalized.startswith("insert into friendly_matches"):
            if self.database.fail_next_match_insert:
                self.database.fail_next_match_insert = False
                raise psycopg.OperationalError("temporary database failure")
            (
                match_id,
                home_squad_id,
                away_squad_id,
                opponent_name,
                kickoff_at,
                venue,
                coach_user_id,
            ) = params
            row = {
                "id": match_id,
                "home_squad_id": home_squad_id,
                "away_squad_id": away_squad_id,
                "opponent_name": opponent_name,
                "kickoff_at": kickoff_at,
                "venue": venue,
                "home_score": None,
                "away_score": None,
                "status": "SCHEDULED",
                "goal_events_status": "NOT_ENTERED",
                "created_at": datetime.now(timezone.utc),
                "created_by_coach_id": coach_user_id,
            }
            self.state["matches"][match_id] = row
            self.state["goal_events"][match_id] = []
            return FakeResult(row)
        if normalized.startswith(
            "update friendly_matches set home_score = %s, away_score = %s, "
            "status = 'completed', goal_events_status = %s"
        ):
            home_score, away_score, goal_events_status, match_id = params
            row = self.state["matches"].get(match_id)
            if not row:
                return FakeResult()
            row.update(
                {
                    "home_score": home_score,
                    "away_score": away_score,
                    "status": "COMPLETED",
                    "goal_events_status": goal_events_status,
                }
            )
            return FakeResult(
                {
                    "id": row["id"],
                    "home_squad_id": row["home_squad_id"],
                    "away_squad_id": row["away_squad_id"],
                    "opponent_name": row["opponent_name"],
                    "kickoff_at": row["kickoff_at"],
                    "venue": row["venue"],
                    "home_score": row["home_score"],
                    "away_score": row["away_score"],
                    "status": row["status"],
                    "goal_events_status": row["goal_events_status"],
                }
            )

        raise AssertionError(f"Unexpected query: {query}")


class FakeCoachDatabase:
    def __init__(self) -> None:
        self.coach_user_id = uuid4()
        self.other_coach_user_id = uuid4()
        self.unauthorized_coach_user_id = uuid4()
        self.home_squad_id = uuid4()
        self.active_clerk_user_id = "user_test_coach"
        profile = {
            "id": uuid4(),
            "coach_uuid": "ELC-1234",
            "coach_type": "HEAD_COACH",
            "region_state": "Lagos",
            "bio": None,
            "created_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
        }
        self.state = {
            "coaches": {
                "user_test_coach": {
                    "id": self.coach_user_id,
                    "role": "COACH",
                    "username": "coach-example",
                    "display_name": "Coach Example",
                    "region_state": "Lagos",
                },
                "user_other_coach": {
                    "id": self.other_coach_user_id,
                    "role": "COACH",
                    "username": "other-coach",
                    "display_name": "Other Coach",
                    "region_state": "Lagos",
                },
                "user_unauthorized": {
                    "id": self.unauthorized_coach_user_id,
                    "role": "COACH",
                    "username": "unauthorized-coach",
                    "display_name": "Unauthorized Coach",
                    "region_state": "Lagos",
                },
            },
            "profiles": {
                self.coach_user_id: profile,
                self.other_coach_user_id: {**profile, "id": uuid4()},
                self.unauthorized_coach_user_id: {**profile, "id": uuid4()},
            },
            "squads": {
                self.home_squad_id: {"archived_at": None},
            },
            "staff": {
                (self.home_squad_id, self.coach_user_id): {
                    "role": "HEAD_COACH",
                    "status": "ACTIVE",
                },
                (self.home_squad_id, self.other_coach_user_id): {
                    "role": "HEAD_COACH",
                    "status": "ACTIVE",
                },
            },
            "match_requests": {},
            "matches": {},
            "goal_events": {},
        }
        self.lock = RLock()
        self.fail_next_match_insert = False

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
def match_creation_client(monkeypatch: pytest.MonkeyPatch):
    settings = Settings(
        _env_file=None,
        database_url="postgresql://test:test@127.0.0.1/test",
        clerk_issuer_url="https://clerk.example.test",
        frontend_origin="http://127.0.0.1:5173",
        clerk_secret_key="sk_test_unit_test_secret",
    )
    app = create_app(settings, initialize_services=False)
    database = FakeCoachDatabase()
    monkeypatch.setattr(
        "coach.slice_two_three_routes.transaction", database.transaction
    )
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        database.active_clerk_user_id
    )
    app.dependency_overrides[get_pool] = lambda: database
    with TestClient(app) as client:
        yield client, database


def _create_match(
    client: TestClient,
    home_squad_id: UUID,
    key: UUID,
    payload: dict | None = None,
):
    return client.post(
        "/api/coach/matches/friendly",
        headers={"Idempotency-Key": str(key)},
        json=payload
        or {
            "homeSquadId": str(home_squad_id),
            "opponentName": "Northside Rovers",
            "kickoffAt": "2026-12-20T15:00:00Z",
            "venue": "Northside Stadium",
        },
    )


def _record_result(
    client: TestClient,
    match_id: UUID,
    home_score: int,
    away_score: int,
    goal_events: list[dict] | None = None,
):
    payload = {"homeScore": home_score, "awayScore": away_score}
    if goal_events is not None:
        payload["goalEvents"] = goal_events
    return client.patch(
        f"/api/coach/matches/friendly/{match_id}/result",
        json=payload,
    )


def test_friendly_match_same_key_and_payload_returns_original(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    key = uuid4()

    first = _create_match(client, database.home_squad_id, key)
    retry = _create_match(client, database.home_squad_id, key)

    assert first.status_code == retry.status_code == 201
    assert first.json() == retry.json()
    assert len(database.state["matches"]) == 1
    assert len(database.state["match_requests"]) == 1


def test_friendly_match_same_key_with_changed_payload_is_rejected(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    key = uuid4()

    assert _create_match(client, database.home_squad_id, key).status_code == 201
    changed = _create_match(
        client,
        database.home_squad_id,
        key,
        {
            "homeSquadId": str(database.home_squad_id),
            "opponentName": "Different Opponent",
            "kickoffAt": "2026-12-20T15:00:00Z",
            "venue": "Northside Stadium",
        },
    )

    assert changed.status_code == 409
    assert len(database.state["matches"]) == 1
    assert len(database.state["match_requests"]) == 1


def test_friendly_match_failure_can_retry_with_same_key(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    key = uuid4()
    database.fail_next_match_insert = True

    failed = _create_match(client, database.home_squad_id, key)
    retried = _create_match(client, database.home_squad_id, key)

    assert failed.status_code == 503
    assert retried.status_code == 201
    assert len(database.state["matches"]) == 1
    assert len(database.state["match_requests"]) == 1


def test_friendly_match_new_key_allows_intentional_rematch(
    match_creation_client,
) -> None:
    client, database = match_creation_client

    first = _create_match(client, database.home_squad_id, uuid4())
    second = _create_match(client, database.home_squad_id, uuid4())

    assert first.status_code == second.status_code == 201
    assert first.json()["id"] != second.json()["id"]
    assert len(database.state["matches"]) == 2
    assert len(database.state["match_requests"]) == 2


def test_friendly_match_idempotency_key_is_scoped_to_coach(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    key = uuid4()

    first = _create_match(client, database.home_squad_id, key)
    database.active_clerk_user_id = "user_other_coach"
    second = _create_match(client, database.home_squad_id, key)

    assert first.status_code == second.status_code == 201
    assert first.json()["id"] != second.json()["id"]
    assert len(database.state["matches"]) == 2
    assert len(database.state["match_requests"]) == 2


def test_concurrent_friendly_match_requests_with_same_key_create_one_match(
    match_creation_client,
) -> None:
    from concurrent.futures import ThreadPoolExecutor

    client, database = match_creation_client
    key = uuid4()

    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(
            executor.map(
                lambda _: _create_match(client, database.home_squad_id, key),
                range(2),
            )
        )

    assert [response.status_code for response in responses] == [201, 201]
    assert responses[0].json() == responses[1].json()
    assert len(database.state["matches"]) == 1
    assert len(database.state["match_requests"]) == 1


def test_friendly_match_result_accepts_non_negative_scores_and_completes_match(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())

    response = _record_result(client, UUID(created.json()["id"]), 2, 1)

    assert response.status_code == 200
    assert response.json()["homeScore"] == 2
    assert response.json()["awayScore"] == 1
    assert response.json()["status"] == "COMPLETED"
    assert response.json()["goalEventsStatus"] == "NOT_ENTERED"
    assert response.json()["goalEvents"] == []
    assert len(database.state["matches"]) == 1


@pytest.mark.parametrize(
    ("home_score", "away_score"),
    [(-1, 0), (0, -1)],
)
def test_friendly_match_result_rejects_negative_scores(
    match_creation_client,
    home_score: int,
    away_score: int,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())

    response = _record_result(client, UUID(created.json()["id"]), home_score, away_score)

    assert response.status_code == 422
    match = database.state["matches"][UUID(created.json()["id"])]
    assert match["status"] == "SCHEDULED"
    assert match["home_score"] is None
    assert match["away_score"] is None


def test_friendly_match_result_can_be_corrected(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])

    first = _record_result(client, match_id, 2, 1)
    correction = _record_result(client, match_id, 3, 2)

    assert first.status_code == correction.status_code == 200
    assert correction.json()["homeScore"] == 3
    assert correction.json()["awayScore"] == 2
    assert correction.json()["status"] == "COMPLETED"
    assert len(database.state["matches"]) == 1


def test_unauthorized_coach_cannot_submit_friendly_match_result(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])
    database.active_clerk_user_id = "user_unauthorized"

    response = _record_result(client, match_id, 1, 0)

    assert response.status_code == 404
    match = database.state["matches"][match_id]
    assert match["status"] == "SCHEDULED"
    assert match["home_score"] is None


def test_repeated_friendly_result_submission_does_not_create_another_match(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])

    first = _record_result(client, match_id, 1, 0)
    repeated = _record_result(client, match_id, 1, 0)

    assert first.status_code == repeated.status_code == 200
    assert first.json() == repeated.json()
    assert len(database.state["matches"]) == 1


def test_friendly_match_accepts_complete_goal_snapshot_with_unknown_names(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])
    events = [
        {"teamSide": "HOME", "scorerName": "Unknown", "assistName": "Unknown"},
        {"teamSide": "HOME", "scorerName": "Home One", "assistName": ""},
        {"teamSide": "HOME", "scorerName": "Home Two", "assistName": None},
        {"teamSide": "AWAY", "scorerName": "Away One", "assistName": "Away Assist"},
    ]

    score_only = _record_result(client, match_id, 3, 1)
    response = _record_result(client, match_id, 3, 1, events)

    assert score_only.status_code == 200
    assert score_only.json()["goalEventsStatus"] == "NOT_ENTERED"
    assert score_only.json()["goalEvents"] == []
    assert response.status_code == 200
    assert response.json()["goalEventsStatus"] == "COMPLETE"
    saved_events = response.json()["goalEvents"]
    assert len(saved_events) == 4
    assert [event["teamSide"] for event in saved_events] == [
        "HOME",
        "HOME",
        "HOME",
        "AWAY",
    ]
    assert saved_events[0]["scorerName"] == "Unknown"
    assert saved_events[0]["assistName"] == "Unknown"
    assert saved_events[1]["assistName"] is None
    assert saved_events[2]["assistName"] is None
    assert len(database.state["goal_events"][match_id]) == 4


def test_goal_event_counts_must_match_score_without_partially_updating_match(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])
    baseline = _record_result(client, match_id, 2, 1)
    events = [
        {"teamSide": "HOME", "scorerName": "Home One"},
        {"teamSide": "HOME", "scorerName": "Home Two"},
        {"teamSide": "AWAY", "scorerName": "Away One"},
    ]

    response = _record_result(client, match_id, 3, 1, events)

    assert baseline.status_code == 200
    assert response.status_code == 422
    match = database.state["matches"][match_id]
    assert match["home_score"] == 2
    assert match["away_score"] == 1
    assert match["status"] == "COMPLETED"
    assert match["goal_events_status"] == "NOT_ENTERED"
    assert database.state["goal_events"][match_id] == []


def test_blank_goal_scorer_is_rejected_without_updating_score(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])

    response = _record_result(
        client,
        match_id,
        1,
        0,
        [{"teamSide": "HOME", "scorerName": "   "}],
    )

    assert response.status_code == 422
    match = database.state["matches"][match_id]
    assert match["home_score"] is None
    assert match["away_score"] is None
    assert match["goal_events_status"] == "NOT_ENTERED"


def test_goal_event_correction_replaces_previous_snapshot(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])

    first = _record_result(
        client,
        match_id,
        2,
        0,
        [
            {"teamSide": "HOME", "scorerName": "Old Scorer One"},
            {"teamSide": "HOME", "scorerName": "Old Scorer Two"},
        ],
    )
    correction = _record_result(
        client,
        match_id,
        2,
        0,
        [
            {"teamSide": "HOME", "scorerName": "Corrected Scorer One"},
            {
                "teamSide": "HOME",
                "scorerName": "Corrected Scorer Two",
                "assistName": "Corrected Assist",
            },
        ],
    )

    assert first.status_code == correction.status_code == 200
    assert [event["scorerName"] for event in correction.json()["goalEvents"]] == [
        "Corrected Scorer One",
        "Corrected Scorer Two",
    ]
    assert len(database.state["goal_events"][match_id]) == 2
    assert all(
        not event["scorer_name"].startswith("Old ")
        for event in database.state["goal_events"][match_id]
    )


def test_score_only_correction_requires_events_after_snapshot_is_complete(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])
    complete = _record_result(
        client,
        match_id,
        1,
        0,
        [{"teamSide": "HOME", "scorerName": "Home Scorer"}],
    )

    correction = _record_result(client, match_id, 2, 0)

    assert complete.status_code == 200
    assert correction.status_code == 409
    match = database.state["matches"][match_id]
    assert match["home_score"] == 1
    assert match["away_score"] == 0
    assert len(database.state["goal_events"][match_id]) == 1


def test_unauthorized_coach_cannot_submit_goal_details(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])
    _record_result(client, match_id, 1, 0)
    database.active_clerk_user_id = "user_unauthorized"

    response = _record_result(
        client,
        match_id,
        1,
        0,
        [{"teamSide": "HOME", "scorerName": "Unauthorized Scorer"}],
    )

    assert response.status_code == 404
    match = database.state["matches"][match_id]
    assert match["goal_events_status"] == "NOT_ENTERED"
    assert database.state["goal_events"][match_id] == []


def test_friendly_match_list_includes_saved_goal_events(
    match_creation_client,
) -> None:
    client, database = match_creation_client
    created = _create_match(client, database.home_squad_id, uuid4())
    match_id = UUID(created.json()["id"])
    _record_result(
        client,
        match_id,
        1,
        0,
        [{
            "teamSide": "HOME",
            "scorerName": "Unknown",
            "assistName": "Known by name only",
        }],
    )

    response = client.get("/api/coach/matches/friendly")

    assert response.status_code == 200
    match = response.json()["items"][0]
    assert match["goalEventsStatus"] == "COMPLETE"
    assert match["goalEvents"][0]["teamSide"] == "HOME"
    assert match["goalEvents"][0]["scorerName"] == "Unknown"
    assert match["goalEvents"][0]["assistName"] == "Known by name only"
