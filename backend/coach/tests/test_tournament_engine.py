import pytest
from fastapi import HTTPException
from uuid import uuid4
from unittest.mock import Mock

from coach.slice_two_three_routes import (
    _create_knockout_bracket,
    _create_group_knockout_if_ready,
    _cross_group_pairs,
    _knockout_round_label,
    _knockout_winner,
    _rank_group_qualifiers,
    _round_robin_rounds,
)


def test_round_robin_schedules_each_pair_once_with_odd_team_count() -> None:
    teams = [uuid4() for _ in range(5)]

    rounds = _round_robin_rounds(teams)

    pairings = [frozenset(match) for round_matches in rounds for match in round_matches]
    assert len(rounds) == 5
    assert len(pairings) == 10
    assert len(set(pairings)) == 10


def test_best_third_rule_fills_only_the_next_power_of_two_and_cross_pairs() -> None:
    teams = []
    fixtures = []
    for group in ("A", "B", "C"):
        first, second, third = [uuid4() for _ in range(3)]
        teams.extend(
            [
                {"id": first, "group_name": group, "team_name": f"{group}1"},
                {"id": second, "group_name": group, "team_name": f"{group}2"},
                {"id": third, "group_name": group, "team_name": f"{group}3"},
            ]
        )
        fixtures.extend(
            [
                {"home_team_id": first, "away_team_id": second, "home_score": 1, "away_score": 0},
                {"home_team_id": first, "away_team_id": third, "home_score": 1, "away_score": 0},
                {"home_team_id": second, "away_team_id": third, "home_score": 1, "away_score": 0},
            ]
        )

    qualifiers = _rank_group_qualifiers(teams, fixtures, "TOP_TWO_PLUS_THIRDS")
    byes, pairings = _cross_group_pairs(qualifiers)

    assert len(qualifiers) == 8
    assert all(team["team_name"].endswith(("1", "2")) for team in qualifiers[:6])
    assert all(team["team_name"].endswith("3") for team in qualifiers[6:])
    assert not byes
    assert all(home["group_name"] != away["group_name"] for home, away in pairings)


def test_head_to_head_breaks_a_two_team_group_tie() -> None:
    first, second, third, fourth = [uuid4() for _ in range(4)]
    teams = [
        {"id": first, "group_name": "A", "team_name": "First"},
        {"id": second, "group_name": "A", "team_name": "Second"},
        {"id": third, "group_name": "A", "team_name": "Third"},
        {"id": fourth, "group_name": "A", "team_name": "Fourth"},
    ]
    fixtures = [
        {"home_team_id": first, "away_team_id": second, "home_score": 1, "away_score": 0},
        {"home_team_id": first, "away_team_id": third, "home_score": 2, "away_score": 0},
        {"home_team_id": fourth, "away_team_id": first, "home_score": 1, "away_score": 0},
        {"home_team_id": second, "away_team_id": third, "home_score": 2, "away_score": 0},
        {"home_team_id": second, "away_team_id": fourth, "home_score": 1, "away_score": 0},
        {"home_team_id": third, "away_team_id": fourth, "home_score": 0, "away_score": 1},
    ]

    qualifiers = _rank_group_qualifiers(teams, fixtures, "TOP_TWO")

    assert [team["id"] for team in qualifiers[:2]] == [first, second]


def test_knockout_penalties_choose_a_winner_and_reject_a_tied_shootout() -> None:
    home, away = uuid4(), uuid4()

    assert _knockout_winner(home, away, 1, 1, 4, 3) == home
    with pytest.raises(HTTPException, match="different penalty scores"):
        _knockout_winner(home, away, 1, 1, 4, 4)


def test_knockout_bracket_links_semifinal_losers_to_third_place_playoff() -> None:
    teams = [
        {"id": uuid4(), "group_name": group, "team_name": group}
        for group in ("A", "B", "C", "D")
    ]
    fixture_ids = [uuid4() for _ in range(4)]
    cursor_results = [
        Mock(fetchone=Mock(return_value={"id": fixture_id}))
        for fixture_id in fixture_ids
    ]
    connection = Mock()
    connection.execute.side_effect = [
        *cursor_results[:3],
        Mock(),
        Mock(),
        cursor_results[3],
        Mock(),
        Mock(),
    ]

    created = _create_knockout_bracket(connection, uuid4(), teams)

    assert created == 4
    assert _knockout_round_label(1, 2) == "Semi-Finals"
    loser_links = [
        call.args[1]
        for call in connection.execute.call_args_list
        if "loser_next_match_id" in call.args[0]
    ]
    assert loser_links == [
        (fixture_ids[3], "HOME", fixture_ids[0]),
        (fixture_ids[3], "AWAY", fixture_ids[1]),
    ]


def test_group_progression_reads_aggregate_counts_from_dict_rows() -> None:
    connection = Mock()
    connection.execute.side_effect = [
        Mock(fetchone=Mock(return_value={"pending_count": 1})),
        Mock(fetchone=Mock(return_value=None)),
    ]

    assert _create_group_knockout_if_ready(connection, uuid4(), "TOP_TWO") == 0
