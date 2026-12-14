from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from coach.auth import AuthenticatedUser, get_current_user
from coach.config import Settings
from coach.main import create_app
from coach.routes import get_pool


COUNT_FIELDS = (
    "player_memberships",
    "other_squad_parent_memberships",
    "squad_staff",
    "pending_squad_staff",
    "squad_invitations",
    "pending_squad_invitations",
    "roster_claims",
    "pending_roster_claims",
    "squad_lineups",
    "training_sessions",
    "attendance_records",
    "friendly_matches_hosted",
    "friendly_matches_away",
    "player_match_ratings",
    "career_history",
    "transfer_offers_from",
    "transfer_offers_to",
    "tournament_registrations",
    "tournaments",
    "tournament_fixtures",
    "tournament_match_events",
    "squad_conversations",
    "conversation_members",
    "squad_messages",
    "squad_creation_requests",
)


class FakeResult:
    def __init__(self, row: dict | None = None) -> None:
        self.row = row

    def fetchone(self) -> dict | None:
        return self.row


class FakeDeletionPreviewDatabase:
    def __init__(self) -> None:
        self.coach_user_id = uuid4()
        self.other_coach_user_id = uuid4()
        self.squad_id = uuid4()
        self.other_squad_id = uuid4()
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
            "squads": {
                self.squad_id: {
                    "id": self.squad_id,
                    "name": "Northside FC",
                    "head_coach_id": self.coach_user_id,
                    "archived_at": datetime(2026, 2, 1, tzinfo=timezone.utc),
                },
                self.other_squad_id: {
                    "id": self.other_squad_id,
                    "name": "Other FC",
                    "head_coach_id": self.other_coach_user_id,
                    "archived_at": datetime(2026, 2, 1, tzinfo=timezone.utc),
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
            "counts": {field: 0 for field in COUNT_FIELDS},
        }
        self.queries: list[str] = []

    @contextmanager
    def transaction(self, _pool):
        yield FakeDeletionPreviewConnection(self)


class FakeDeletionPreviewConnection:
    def __init__(self, database: FakeDeletionPreviewDatabase) -> None:
        self.database = database

    def execute(self, query: str, params: tuple = ()) -> FakeResult:
        normalized = " ".join(query.split()).lower()
        self.database.queries.append(normalized)
        if normalized.startswith(
            "select id, role, username, display_name, region_state from users"
        ):
            return FakeResult(self.database.state["coach_user"])
        if normalized.startswith(
            "select id, coach_uuid, coach_type, region_state, bio, created_at from coach_profiles"
        ):
            return FakeResult(self.database.state["coach_profile"])
        if normalized.startswith("select s.id, s.name, s.archived_at, s.archived_by"):
            coach_user_id, squad_id, head_coach_id = params
            squad = self.database.state["squads"].get(squad_id)
            staff = self.database.state["staff"].get((squad_id, coach_user_id))
            if (
                squad
                and squad["head_coach_id"] == head_coach_id
                and staff
                and staff["role"] == "HEAD_COACH"
                and staff["status"] == "ACTIVE"
            ):
                return FakeResult({
                    "id": squad_id,
                    "name": squad["name"],
                    "archived_at": squad["archived_at"],
                    "archived_by": None,
                })
            return FakeResult()
        if normalized.startswith("select id from squads where id = %s"):
            squad = self.database.state["squads"].get(params[0])
            return FakeResult({"id": params[0]} if squad else None)
        if normalized.startswith("with target as"):
            return FakeResult(self.database.state["counts"].copy())
        raise AssertionError(f"Unexpected query: {query}")


@pytest.fixture
def deletion_preview_client(monkeypatch):
    settings = Settings(
        _env_file=None,
        database_url="postgresql://test:test@127.0.0.1/test",
        clerk_issuer_url="https://clerk.example.test",
        frontend_origin="http://127.0.0.1:5173",
        clerk_secret_key="sk_test_unit_test_secret",
    )
    app = create_app(settings, initialize_services=False)
    database = FakeDeletionPreviewDatabase()
    monkeypatch.setattr(
        "coach.platform_routes.transaction", database.transaction
    )
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        "user_test_coach"
    )
    app.dependency_overrides[get_pool] = lambda: database
    with TestClient(app) as client:
        yield client, database


def test_archived_squad_without_protected_history_is_eligible(
    deletion_preview_client,
) -> None:
    client, database = deletion_preview_client
    database.state["counts"].update({
        "player_memberships": 2,
        "squad_staff": 1,
        "squad_invitations": 3,
        "roster_claims": 2,
        "squad_lineups": 1,
        "squad_conversations": 1,
        "conversation_members": 2,
        "squad_messages": 4,
        "squad_creation_requests": 1,
    })

    response = client.get(
        f"/api/coach/squads/{database.squad_id}/deletion-preview"
    )

    assert response.status_code == 200
    result = response.json()
    assert result["squadId"] == str(database.squad_id)
    assert result["squadName"] == "Northside FC"
    assert result["archived"] is True
    assert result["requestingCoachOwnsSquad"] is True
    assert result["eligibleForPermanentDeletion"] is True
    assert result["blockedReasons"] == []
    assert result["affectedRecords"]["playerMemberships"] == 2
    assert result["affectedRecords"]["squadInvitations"]["total"] == 3
    assert result["affectedRecords"]["squadMessages"] == 4
    assert result["preservation"] == {
        "playerAccounts": "Preserved",
        "membershipsInOtherSquads": "Preserved",
    }
    assert not any(
        query.startswith(("insert ", "update ", "delete "))
        for query in database.queries
    )


def test_active_squad_is_rejected(deletion_preview_client) -> None:
    client, database = deletion_preview_client
    database.state["squads"][database.squad_id]["archived_at"] = None

    response = client.get(
        f"/api/coach/squads/{database.squad_id}/deletion-preview"
    )

    assert response.status_code == 409
    assert "Only archived squads" in response.json()["detail"]
    assert not any(query.startswith("with target as") for query in database.queries)


def test_coach_cannot_preview_another_coachs_squad(
    deletion_preview_client,
) -> None:
    client, database = deletion_preview_client

    response = client.get(
        f"/api/coach/squads/{database.other_squad_id}/deletion-preview"
    )

    assert response.status_code == 403


def test_unauthenticated_request_is_rejected(
    deletion_preview_client,
) -> None:
    client, _database = deletion_preview_client
    client.app.dependency_overrides.pop(get_current_user)

    response = client.get(
        f"/api/coach/squads/{uuid4()}/deletion-preview"
    )

    assert response.status_code == 401


@pytest.mark.parametrize(
    ("counts", "expected_category"),
    [
        (
            {"training_sessions": 1, "attendance_records": 2},
            "trainingSessions",
        ),
        ({"friendly_matches_hosted": 1}, "friendlyMatches"),
        (
            {
                "tournament_registrations": 1,
                "tournaments": 1,
                "tournament_fixtures": 2,
                "tournament_match_events": 3,
            },
            "tournamentRecords",
        ),
        ({"player_match_ratings": 1}, "playerMatchRatings"),
        ({"career_history": 1}, "careerHistory"),
    ],
)
def test_protected_history_blocks_deletion(
    deletion_preview_client, counts: dict[str, int], expected_category: str
) -> None:
    client, database = deletion_preview_client
    database.state["counts"].update(counts)

    response = client.get(
        f"/api/coach/squads/{database.squad_id}/deletion-preview"
    )

    assert response.status_code == 200
    result = response.json()
    assert result["eligibleForPermanentDeletion"] is False
    assert any(expected_category in reason for reason in result["blockedReasons"])


def test_parent_membership_in_another_squad_is_reported_and_blocks_deletion(
    deletion_preview_client,
) -> None:
    client, database = deletion_preview_client
    database.state["counts"]["other_squad_parent_memberships"] = 1

    response = client.get(
        f"/api/coach/squads/{database.squad_id}/deletion-preview"
    )

    assert response.status_code == 200
    result = response.json()
    assert result["eligibleForPermanentDeletion"] is False
    assert result["affectedRecords"]["otherSquadParentMemberships"] == 1
    assert result["preservation"]["membershipsInOtherSquads"] == "Preserved"
