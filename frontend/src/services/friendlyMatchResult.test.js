import assert from "node:assert/strict";
import test from "node:test";
import {
  INVALID_FRIENDLY_GOAL_NAME_LENGTH_MESSAGE,
  INVALID_FRIENDLY_GOAL_SCORER_MESSAGE,
  INVALID_FRIENDLY_GOAL_SIDE_MESSAGE,
  INVALID_FRIENDLY_SCORE_MESSAGE,
  createFriendlyGoalDraft,
  getAvailableFriendlyGoalSides,
  getFriendlyGoalCountMessage,
  getFriendlyGoalEntryCapacity,
  getFriendlyGoalRoster,
  getNextFriendlyGoalSide,
  parseFriendlyScores,
  submitFriendlyMatchResult,
  updateFriendlyGoalName,
  validateFriendlyGoalEvents,
} from "./friendlyMatchResult.js";

test("friendly scores accept non-negative whole numbers", () => {
  assert.deepEqual(parseFriendlyScores("0", "12"), {
    homeScore: 0,
    awayScore: 12,
  });
});

test("friendly scores reject negatives, fractions, empty values, and database overflow", () => {
  assert.equal(parseFriendlyScores("-1", "2"), null);
  assert.equal(parseFriendlyScores("1", "2.5"), null);
  assert.equal(parseFriendlyScores("", "2"), null);
  assert.equal(parseFriendlyScores("2147483648", "2"), null);
});

test("goal details must match the HOME and AWAY scores exactly", () => {
  const scores = { homeScore: 3, awayScore: 1 };
  const events = [
    { teamSide: "HOME", scorerName: "One" },
    { teamSide: "HOME", scorerName: "Two" },
    { teamSide: "HOME", scorerName: "Three" },
    { teamSide: "AWAY", scorerName: "Away" },
  ];

  assert.equal(validateFriendlyGoalEvents(events, scores), null);
  assert.equal(
    validateFriendlyGoalEvents(events.slice(1), scores),
    "Add 1 HOME goal entry before saving.",
  );
  assert.equal(
    validateFriendlyGoalEvents(
      [...events.slice(0, 3), { teamSide: "HOME", scorerName: "Four" }],
      scores,
    ),
    "Remove 1 HOME goal entry and add 1 AWAY goal entry before saving.",
  );
});

test("2-2 result allows exactly two HOME and two AWAY goal entries", () => {
  const events = [
    { draftId: "h1", teamSide: "HOME" },
    { draftId: "h2", teamSide: "HOME" },
    { draftId: "a1", teamSide: "AWAY" },
    { draftId: "a2", teamSide: "AWAY" },
  ];

  assert.equal(getFriendlyGoalEntryCapacity("2", "2"), 4);
  assert.deepEqual(getAvailableFriendlyGoalSides(events, "2", "2"), []);
  assert.equal(getNextFriendlyGoalSide(events, "2", "2"), null);
});

test("3-1 result allows exactly three HOME and one AWAY goal entries", () => {
  const events = [
    { draftId: "h1", teamSide: "HOME" },
    { draftId: "h2", teamSide: "HOME" },
    { draftId: "h3", teamSide: "HOME" },
    { draftId: "a1", teamSide: "AWAY" },
  ];

  assert.equal(getFriendlyGoalEntryCapacity("3", "1"), 4);
  assert.deepEqual(getAvailableFriendlyGoalSides(events, "3", "1"), []);
});

test("goal entry capacity prevents excess HOME and AWAY entries", () => {
  const events = [
    { draftId: "h1", teamSide: "HOME" },
    { draftId: "h2", teamSide: "HOME" },
    { draftId: "a1", teamSide: "AWAY" },
  ];
  assert.deepEqual(getAvailableFriendlyGoalSides(events, "2", "2"), ["AWAY"]);
  assert.equal(getNextFriendlyGoalSide(events, "2", "2"), "AWAY");

  const awayAtLimit = [
    { draftId: "h1", teamSide: "HOME" },
    { draftId: "a1", teamSide: "AWAY" },
    { draftId: "a2", teamSide: "AWAY" },
  ];
  assert.deepEqual(getAvailableFriendlyGoalSides(awayAtLimit, "2", "2"), ["HOME"]);
});

test("HOME scorer and assist selections use the HOME squad display names", () => {
  const rosters = { HOME: ["Home Scorer", "Home Assist"], AWAY: ["Away Player"] };
  const homeRoster = getFriendlyGoalRoster(rosters, "HOME");
  let event = createFriendlyGoalDraft({ teamSide: "HOME" }, "goal-1");

  event = updateFriendlyGoalName(event, "scorer", homeRoster[0], "squad");
  event = updateFriendlyGoalName(event, "assist", homeRoster[1], "squad");

  assert.equal(event.scorerName, "Home Scorer");
  assert.equal(event.assistName, "Home Assist");
  assert.equal(event.scorerInputMode, "squad");
  assert.equal(event.assistInputMode, "squad");
});

test("AWAY goal selection uses only AWAY roster names and allows external manual entry", () => {
  const rosters = { HOME: ["Home Player"], AWAY: ["Away Player"] };
  const awayRoster = getFriendlyGoalRoster(rosters, "AWAY");
  let event = createFriendlyGoalDraft({ teamSide: "AWAY" }, "goal-2");

  assert.deepEqual(awayRoster, ["Away Player"]);
  event = updateFriendlyGoalName(event, "scorer", awayRoster[0], "squad");
  assert.equal(event.scorerName, "Away Player");
  assert.deepEqual(getFriendlyGoalRoster(rosters, "AWAY_EXTERNAL"), []);

  event = updateFriendlyGoalName(event, "scorer", "Guest Player", "manual");
  assert.equal(event.scorerName, "Guest Player");
  assert.equal(event.scorerInputMode, "manual");
});

test("manual Unknown names and an empty optional assist remain valid", () => {
  let event = createFriendlyGoalDraft({ teamSide: "HOME" }, "goal-3");
  event = updateFriendlyGoalName(event, "scorer", "Unknown", "manual");
  event = updateFriendlyGoalName(event, "assist", "Unknown", "manual");
  assert.equal(validateFriendlyGoalEvents([event], { homeScore: 1, awayScore: 0 }), null);

  event = updateFriendlyGoalName(event, "assist", "", "manual");
  assert.equal(validateFriendlyGoalEvents([event], { homeScore: 1, awayScore: 0 }), null);
});

test("reopening saved goal details preserves names in manual-entry mode", () => {
  const draft = createFriendlyGoalDraft({
    teamSide: "AWAY",
    scorerName: "Saved Scorer",
    assistName: "Saved Assist",
  }, "goal-4");

  assert.equal(draft.teamSide, "AWAY");
  assert.equal(draft.scorerName, "Saved Scorer");
  assert.equal(draft.assistName, "Saved Assist");
  assert.equal(draft.scorerInputMode, "manual");
  assert.equal(draft.assistInputMode, "manual");
});

test("removing a goal frees that side's capacity for another goal", () => {
  const events = [
    { draftId: "h1", teamSide: "HOME", scorerName: "Home scorer" },
    { draftId: "h2", teamSide: "HOME", scorerName: "Another scorer" },
    { draftId: "a1", teamSide: "AWAY", scorerName: "Away scorer" },
    { draftId: "a2", teamSide: "AWAY", scorerName: "Second away scorer" },
  ];
  const afterRemoval = events.filter((event) => event.draftId !== "a2");

  assert.deepEqual(getAvailableFriendlyGoalSides(afterRemoval, "2", "2"), ["AWAY"]);
  const added = [...afterRemoval, { draftId: "a2", teamSide: "AWAY", scorerName: "New scorer" }];
  assert.equal(getFriendlyGoalCountMessage(added, { homeScore: 2, awayScore: 2 }), null);
});

test("reducing a score keeps existing entries and identifies which side must be reduced", () => {
  const events = [
    { teamSide: "HOME", scorerName: "First scorer" },
    { teamSide: "HOME", scorerName: "Second scorer" },
    { teamSide: "AWAY", scorerName: "Away scorer" },
  ];
  const preservedEvents = structuredClone(events);

  assert.equal(
    getFriendlyGoalCountMessage(events, { homeScore: 1, awayScore: 1 }),
    "Remove 1 HOME goal entry before saving.",
  );
  assert.deepEqual(events, preservedEvents);
});

test("goal details accept Unknown names and normalize empty assists", () => {
  assert.equal(
    validateFriendlyGoalEvents(
      [{ teamSide: "HOME", scorerName: " Unknown ", assistName: "  " }],
      { homeScore: 1, awayScore: 0 },
    ),
    null,
  );
});

test("goal details reject blank scorers, invalid sides, and overlong names", () => {
  const scores = { homeScore: 1, awayScore: 0 };
  assert.equal(
    validateFriendlyGoalEvents(
      [{ teamSide: "HOME", scorerName: "  " }],
      scores,
    ),
    INVALID_FRIENDLY_GOAL_SCORER_MESSAGE,
  );
  assert.equal(
    validateFriendlyGoalEvents(
      [{ teamSide: "OTHER", scorerName: "Player" }],
      scores,
    ),
    INVALID_FRIENDLY_GOAL_SIDE_MESSAGE,
  );
  assert.equal(
    validateFriendlyGoalEvents(
      [{ teamSide: "HOME", scorerName: "x".repeat(121) }],
      scores,
    ),
    INVALID_FRIENDLY_GOAL_NAME_LENGTH_MESSAGE,
  );
  assert.equal(
    validateFriendlyGoalEvents(
      [{ teamSide: "HOME", scorerName: "Player", assistName: "x".repeat(121) }],
      scores,
    ),
    INVALID_FRIENDLY_GOAL_NAME_LENGTH_MESSAGE,
  );
});

test("goal detail names accept the database's 120-character limit", () => {
  assert.equal(
    validateFriendlyGoalEvents(
      [{
        teamSide: "HOME",
        scorerName: "s".repeat(120),
        assistName: "a".repeat(120),
      }],
      { homeScore: 1, awayScore: 0 },
    ),
    null,
  );
});

test("result submission sends parsed scores and signals pending and success states", async () => {
  const inFlight = { current: false };
  const pending = [];
  const saved = [];
  const errors = [];
  let submittedScores;

  await submitFriendlyMatchResult({
    inFlightRef: inFlight,
    setPending: (value) => pending.push(value),
    homeScore: "3",
    awayScore: "1",
    submit: async (scores) => {
      submittedScores = scores;
      return { id: "match-1", homeScore: 3, awayScore: 1, status: "COMPLETED" };
    },
    onSuccess: (match) => saved.push(match),
    onError: (message) => errors.push(message),
  });

  assert.deepEqual(submittedScores, { homeScore: 3, awayScore: 1 });
  assert.equal(saved[0].status, "COMPLETED");
  assert.deepEqual(errors, []);
  assert.deepEqual(pending, [true, false]);
  assert.equal(inFlight.current, false);
});

test("result submission omits goalEvents for score-only saves", async () => {
  let submittedPayload;

  await submitFriendlyMatchResult({
    inFlightRef: { current: false },
    setPending: () => {},
    homeScore: "1",
    awayScore: "0",
    goalEvents: [],
    submit: async (payload) => {
      submittedPayload = payload;
      return { id: "match-1" };
    },
    onSuccess: () => {},
    onError: () => {},
  });

  assert.deepEqual(submittedPayload, { homeScore: 1, awayScore: 0 });
});

test("result submission sends complete, trimmed goal details", async () => {
  let submittedPayload;

  await submitFriendlyMatchResult({
    inFlightRef: { current: false },
    setPending: () => {},
    homeScore: "1",
    awayScore: "0",
    includeGoalEvents: true,
    goalEvents: [{
      teamSide: "HOME",
      scorerName: " Unknown ",
      assistName: "  ",
      scorerInputMode: "manual",
      assistInputMode: "manual",
    }],
    submit: async (payload) => {
      submittedPayload = payload;
      return { id: "match-1" };
    },
    onSuccess: () => {},
    onError: () => {},
  });

  assert.deepEqual(submittedPayload, {
    homeScore: 1,
    awayScore: 0,
    goalEvents: [{
      teamSide: "HOME",
      scorerName: "Unknown",
      assistName: null,
    }],
  });
});

test("goal count mismatch is reported without calling the endpoint", async () => {
  let calls = 0;
  const errors = [];

  await submitFriendlyMatchResult({
    inFlightRef: { current: false },
    setPending: () => {},
    homeScore: "2",
    awayScore: "0",
    includeGoalEvents: true,
    goalEvents: [{ teamSide: "HOME", scorerName: "Player" }],
    submit: async () => {
      calls += 1;
    },
    onSuccess: () => {},
    onError: (message) => errors.push(message),
  });

  assert.equal(calls, 0);
  assert.deepEqual(errors, ["Add 1 HOME goal entry before saving."]);
});

test("invalid scores report a clear error without calling the endpoint", async () => {
  const errors = [];
  let calls = 0;

  await submitFriendlyMatchResult({
    inFlightRef: { current: false },
    setPending: () => {},
    homeScore: "-1",
    awayScore: "0",
    submit: async () => {
      calls += 1;
    },
    onSuccess: () => {},
    onError: (message) => errors.push(message),
  });

  assert.equal(calls, 0);
  assert.deepEqual(errors, [INVALID_FRIENDLY_SCORE_MESSAGE]);
});

test("rapid result submissions call the endpoint once and show pending until it resolves", async () => {
  const inFlight = { current: false };
  const pending = [];
  let finishRequest;
  let calls = 0;
  const callbacks = {
    inFlightRef: inFlight,
    setPending: (value) => pending.push(value),
    homeScore: "2",
    awayScore: "0",
    submit: () => {
      calls += 1;
      return new Promise((resolve) => {
        finishRequest = resolve;
      });
    },
    onSuccess: () => {},
    onError: () => {},
  };

  const first = submitFriendlyMatchResult(callbacks);
  const second = submitFriendlyMatchResult(callbacks);

  assert.equal(calls, 1);
  assert.deepEqual(pending, [true]);
  await second;
  finishRequest({ id: "match-1" });
  await first;
  assert.deepEqual(pending, [true, false]);
  assert.equal(inFlight.current, false);
});

test("request errors are shown and pending state is released", async () => {
  const pending = [];
  const errors = [];

  await submitFriendlyMatchResult({
    inFlightRef: { current: false },
    setPending: (value) => pending.push(value),
    homeScore: "1",
    awayScore: "1",
    submit: async () => {
      throw new Error("Coach authorization failed");
    },
    onSuccess: () => {},
    onError: (message) => errors.push(message),
  });

  assert.deepEqual(errors, ["Coach authorization failed"]);
  assert.deepEqual(pending, [true, false]);
});
