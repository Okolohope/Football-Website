import { runGuardedSubmission } from "./guardedSubmission.js";

const MAX_DATABASE_INTEGER = 2147483647;
export const INVALID_FRIENDLY_SCORE_MESSAGE =
  "Enter a non-negative whole number for both scores.";
export const INVALID_FRIENDLY_GOAL_COUNT_MESSAGE =
  "Goal details must include exactly the same number of HOME and AWAY goals as the score.";
export const INVALID_FRIENDLY_GOAL_SIDE_MESSAGE =
  "Choose HOME or AWAY for every goal.";
export const INVALID_FRIENDLY_GOAL_SCORER_MESSAGE =
  "Enter a scorer name for every goal (or enter Unknown).";
export const INVALID_FRIENDLY_GOAL_NAME_LENGTH_MESSAGE =
  "Scorer and assist names must be 120 characters or fewer.";

function parseScore(value) {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return null;

  const score = Number(text);
  return Number.isSafeInteger(score) && score <= MAX_DATABASE_INTEGER
    ? score
    : null;
}

export function parseFriendlyScores(homeScore, awayScore) {
  const parsedHomeScore = parseScore(homeScore);
  const parsedAwayScore = parseScore(awayScore);
  if (parsedHomeScore === null || parsedAwayScore === null) return null;

  return {
    homeScore: parsedHomeScore,
    awayScore: parsedAwayScore,
  };
}

export function createFriendlyGoalDraft(event = {}, draftId) {
  return {
    draftId,
    teamSide: event.teamSide || "HOME",
    scorerName: event.scorerName || "",
    assistName: event.assistName || "",
    scorerInputMode: "manual",
    assistInputMode: "manual",
  };
}

export function getFriendlyGoalRoster(goalRosters, teamSide) {
  const roster = goalRosters?.[teamSide];
  return Array.isArray(roster) ? roster : [];
}

export function updateFriendlyGoalName(goalEvent, field, name, inputMode) {
  const fields = {
    scorer: { nameKey: "scorerName", modeKey: "scorerInputMode" },
    assist: { nameKey: "assistName", modeKey: "assistInputMode" },
  };
  const target = fields[field];
  if (!target || !["manual", "squad"].includes(inputMode)) {
    throw new TypeError("Invalid friendly goal name field or input mode.");
  }

  return {
    ...goalEvent,
    [target.nameKey]: name,
    [target.modeKey]: inputMode,
  };
}

export function getFriendlyGoalEntryCapacity(homeScore, awayScore) {
  const scores = parseFriendlyScores(homeScore, awayScore);
  return scores ? scores.homeScore + scores.awayScore : 0;
}

export function getAvailableFriendlyGoalSides(
  goalEvents,
  homeScore,
  awayScore,
  excludedDraftId = null,
) {
  const scores = parseFriendlyScores(homeScore, awayScore);
  if (!scores) return [];

  const counts = { HOME: 0, AWAY: 0 };
  for (const event of goalEvents) {
    if (excludedDraftId !== null && event.draftId === excludedDraftId) continue;
    if (event.teamSide === "HOME" || event.teamSide === "AWAY") {
      counts[event.teamSide] += 1;
    }
  }

  return ["HOME", "AWAY"].filter((side) => (
    counts[side] < scores[side === "HOME" ? "homeScore" : "awayScore"]
  ));
}

export function getNextFriendlyGoalSide(goalEvents, homeScore, awayScore) {
  const availableSides = getAvailableFriendlyGoalSides(
    goalEvents,
    homeScore,
    awayScore,
  );
  return availableSides.includes("HOME") ? "HOME" : availableSides[0] || null;
}

export function getFriendlyGoalCountMessage(goalEvents, scores) {
  if (!Array.isArray(goalEvents)) return INVALID_FRIENDLY_GOAL_COUNT_MESSAGE;
  if (!scores) return null;

  const counts = { HOME: 0, AWAY: 0 };
  for (const event of goalEvents) {
    if (event?.teamSide === "HOME" || event?.teamSide === "AWAY") {
      counts[event.teamSide] += 1;
    }
  }

  const removals = [];
  const additions = [];
  for (const [side, scoreKey] of [["HOME", "homeScore"], ["AWAY", "awayScore"]]) {
    const difference = counts[side] - scores[scoreKey];
    if (difference > 0) {
      removals.push(`${difference} ${side} goal ${difference === 1 ? "entry" : "entries"}`);
    } else if (difference < 0) {
      const missing = Math.abs(difference);
      additions.push(`${missing} ${side} goal ${missing === 1 ? "entry" : "entries"}`);
    }
  }

  if (removals.length === 0 && additions.length === 0) return null;

  const instructions = [];
  if (removals.length > 0) instructions.push(`Remove ${removals.join(" and ")}`);
  if (additions.length > 0) {
    instructions.push(`${removals.length > 0 ? "add" : "Add"} ${additions.join(" and ")}`);
  }
  return `${instructions.join(" and ")} before saving.`;
}

export function validateFriendlyGoalEvents(goalEvents, scores) {
  if (!Array.isArray(goalEvents)) {
    return INVALID_FRIENDLY_GOAL_COUNT_MESSAGE;
  }

  for (const event of goalEvents) {
    if (event?.teamSide !== "HOME" && event?.teamSide !== "AWAY") {
      return INVALID_FRIENDLY_GOAL_SIDE_MESSAGE;
    }

    const scorerName = typeof event.scorerName === "string"
      ? event.scorerName.trim()
      : "";
    if (!scorerName) {
      return INVALID_FRIENDLY_GOAL_SCORER_MESSAGE;
    }

    const assistName = event.assistName == null
      ? ""
      : typeof event.assistName === "string"
        ? event.assistName.trim()
        : null;
    if (assistName === null) {
      return INVALID_FRIENDLY_GOAL_NAME_LENGTH_MESSAGE;
    }
    if (scorerName.length > 120 || assistName.length > 120) {
      return INVALID_FRIENDLY_GOAL_NAME_LENGTH_MESSAGE;
    }
  }

  return getFriendlyGoalCountMessage(goalEvents, scores);
}

function prepareFriendlyGoalEvents(goalEvents) {
  return goalEvents.map((event) => ({
    teamSide: event.teamSide,
    scorerName: event.scorerName.trim(),
    assistName: typeof event.assistName === "string" && event.assistName.trim()
      ? event.assistName.trim()
      : null,
  }));
}

export function submitFriendlyMatchResult({
  inFlightRef,
  setPending,
  homeScore,
  awayScore,
  goalEvents,
  includeGoalEvents = false,
  submit,
  onSuccess,
  onError,
}) {
  return runGuardedSubmission(inFlightRef, setPending, async () => {
    const scores = parseFriendlyScores(homeScore, awayScore);
    if (!scores) {
      onError(INVALID_FRIENDLY_SCORE_MESSAGE);
      return;
    }

    const payload = { ...scores };
    if (includeGoalEvents) {
      const goalEventsError = validateFriendlyGoalEvents(goalEvents, scores);
      if (goalEventsError) {
        onError(goalEventsError);
        return;
      }
      payload.goalEvents = prepareFriendlyGoalEvents(goalEvents);
    }

    let savedMatch;
    try {
      savedMatch = await submit(payload);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not save match result.");
      return;
    }
    onSuccess(savedMatch);
  });
}
