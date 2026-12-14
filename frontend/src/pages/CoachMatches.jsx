import { useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { coachApi } from "../services/elevnApi";
import { idempotencyKeyFor, runGuardedSubmission } from "../services/guardedSubmission";
import {
  createFriendlyGoalDraft,
  getAvailableFriendlyGoalSides,
  getFriendlyGoalCountMessage,
  getFriendlyGoalEntryCapacity,
  getFriendlyGoalRoster,
  getNextFriendlyGoalSide,
  parseFriendlyScores,
  submitFriendlyMatchResult,
  updateFriendlyGoalName,
} from "../services/friendlyMatchResult";
import { downloadFixtureCardAsImage } from "../utils/fixtureImageExport";

let goalDraftSequence = 0;

function createGoalDraft(event = {}) {
  goalDraftSequence += 1;
  return createFriendlyGoalDraft(event, `friendly-goal-${goalDraftSequence}`);
}

function FixtureGraphicCard({ title, badge, home, away, kickoff, venue, score, children }) {
  const cardRef = useRef(null);
  return (
    <div className="rounded-xl border border-emerald-500/20 bg-[#121a16] p-4">
      <div ref={cardRef} className="rounded-lg bg-[#0B1117] p-5 border border-emerald-500/30">
        <div className="flex items-center justify-between text-xs uppercase tracking-widest text-emerald-400">
          <span>{title}</span>
          <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-semibold">{badge}</span>
        </div>
        <div className="my-5 flex items-center justify-between gap-3 text-center">
          <div className="flex-1 text-lg font-bold text-white">{home}</div>
          <div className="rounded-md bg-emerald-500/15 px-3 py-1 text-sm font-extrabold text-emerald-300">
            {score || "VS"}
          </div>
          <div className="flex-1 text-lg font-bold text-white">{away}</div>
        </div>
        <div className="flex items-center justify-between border-t border-white/10 pt-3 text-xs text-slate-400">
          <span>{kickoff ? new Date(kickoff).toLocaleString() : "TBD"} • {venue || "Venue TBD"}</span>
          <span className="font-bold tracking-widest text-emerald-400">ELEVN</span>
        </div>
      </div>
      <div className="mt-3 space-y-3">
        {children}
        <div className="flex justify-end">
          <button
            onClick={() => downloadFixtureCardAsImage(cardRef, `${home}-vs-${away}`)}
            className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
          >
            Download Fixture Image
          </button>
        </div>
      </div>
    </div>
  );
}

export default function CoachMatches() {
  const { getToken } = useAuth();
  const [tab, setTab] = useState("friendly");
  const [squads, setSquads] = useState([]);
  const [friendlies, setFriendlies] = useState([]);
  const [form, setForm] = useState({ homeSquadId: "", awaySquadCode: "", opponentName: "", kickoffAt: "", venue: "" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [addingMatch, setAddingMatch] = useState(false);
  const addMatchInFlight = useRef(false);
  const friendlyMatchIdempotency = useRef(null);
  const [resultEditor, setResultEditor] = useState({
    matchId: null,
    homeScore: "",
    awayScore: "",
    goalEvents: [],
    includeGoalDetails: false,
    goalDetailsRequired: false,
  });
  const [goalRosters, setGoalRosters] = useState({ HOME: [], AWAY: [] });
  const [goalRosterMessages, setGoalRosterMessages] = useState({ HOME: "", AWAY: "" });
  const [loadingGoalRosters, setLoadingGoalRosters] = useState(false);
  const [savingResult, setSavingResult] = useState(false);
  const resultSubmissionInFlight = useRef(false);
  const goalEntryCapacity = getFriendlyGoalEntryCapacity(
    resultEditor.homeScore,
    resultEditor.awayScore,
  );
  const nextGoalSide = getNextFriendlyGoalSide(
    resultEditor.goalEvents,
    resultEditor.homeScore,
    resultEditor.awayScore,
  );
  const goalCountMessage = resultEditor.includeGoalDetails
    ? getFriendlyGoalCountMessage(
      resultEditor.goalEvents,
      parseFriendlyScores(resultEditor.homeScore, resultEditor.awayScore),
    )
    : null;

  useEffect(() => {
    (async () => {
      try {
        const [sq, fr] = await Promise.all([
          coachApi.get("/api/coach/squads", getToken),
          coachApi.get("/api/coach/matches/friendly", getToken),
        ]);
        setSquads(sq.items || []);
        setFriendlies(fr.items || []);
        if (sq.items?.[0]) setForm((f) => ({ ...f, homeSquadId: sq.items[0].id }));
      } catch (e) {
        setError(e.message);
      }
    })();
  }, [getToken]);

  useEffect(() => {
    if (!resultEditor.matchId) return undefined;
    const match = friendlies.find((item) => item.id === resultEditor.matchId);
    if (!match) return undefined;

    let active = true;

    async function fetchRosterNames(squadId) {
      if (!squadId) return [];

      const roster = [];
      let cursor = null;
      do {
        const params = new URLSearchParams({ limit: "100" });
        if (cursor) params.set("cursor", cursor);
        const page = await coachApi.get(
          `/api/coach/squads/${encodeURIComponent(squadId)}/roster?${params.toString()}`,
          getToken,
        );
        roster.push(...(page.items || []));
        cursor = page.nextCursor || null;
      } while (cursor);

      return [...new Set(roster
        .map((player) => player.displayName?.trim())
        .filter(Boolean))];
    }

    async function fetchSideRoster(side, squadId) {
      if (!squadId) {
        return {
          names: [],
          message: side === "AWAY"
            ? "External opponent: enter player names manually."
            : "Squad player suggestions are unavailable; enter names manually.",
        };
      }

      try {
        const names = await fetchRosterNames(squadId);
        return {
          names,
          message: names.length
            ? ""
            : "No squad player names are available; enter names manually.",
        };
      } catch (loadError) {
        const reason = loadError instanceof Error ? ` (${loadError.message})` : "";
        return {
          names: [],
          message: `Squad player suggestions could not be loaded${reason}; enter names manually.`,
        };
      }
    }

    Promise.resolve().then(async () => {
      if (!active) return;
      setGoalRosters({ HOME: [], AWAY: [] });
      setGoalRosterMessages({ HOME: "", AWAY: "" });
      setLoadingGoalRosters(true);
      try {
        const [homeRoster, awayRoster] = await Promise.all([
          fetchSideRoster("HOME", match.homeSquadId),
          fetchSideRoster("AWAY", match.awaySquadId),
        ]);
        if (!active) return;
        setGoalRosters({ HOME: homeRoster.names, AWAY: awayRoster.names });
        setGoalRosterMessages({ HOME: homeRoster.message, AWAY: awayRoster.message });
      } catch (loadError) {
        if (!active) return;
        const reason = loadError instanceof Error ? ` (${loadError.message})` : "";
        const message = `Squad player suggestions could not be loaded${reason}; enter names manually.`;
        setGoalRosterMessages({ HOME: message, AWAY: message });
      } finally {
        if (active) setLoadingGoalRosters(false);
      }
    });

    return () => {
      active = false;
    };
  }, [friendlies, getToken, resultEditor.matchId]);

  async function createFriendly(e) {
    e.preventDefault();
    await runGuardedSubmission(addMatchInFlight, setAddingMatch, async () => {
      setError("");
      setNotice("");
      try {
        const payload = { ...form };
        const idempotencyKey = idempotencyKeyFor(friendlyMatchIdempotency, payload);
        const created = await coachApi.post(
          "/api/coach/matches/friendly",
          payload,
          getToken,
          { "Idempotency-Key": idempotencyKey },
        );
        friendlyMatchIdempotency.current = null;
        setFriendlies((prev) => [created, ...prev]);
        setForm((f) => ({ ...f, awaySquadCode: "", opponentName: "", kickoffAt: "", venue: "" }));
      } catch (err) {
        setError(err.message);
      }
    });
  }

  function openResultEditor(match) {
    setError("");
    setNotice("");
    const savedGoalEvents = Array.isArray(match.goalEvents) ? match.goalEvents : [];
    const goalDetailsRequired = match.goalEventsStatus === "COMPLETE";
    setResultEditor({
      matchId: match.id,
      homeScore: match.homeScore == null ? "" : String(match.homeScore),
      awayScore: match.awayScore == null ? "" : String(match.awayScore),
      goalEvents: savedGoalEvents.map((event) => createGoalDraft(event)),
      includeGoalDetails: goalDetailsRequired || savedGoalEvents.length > 0,
      goalDetailsRequired,
    });
  }

  async function saveFriendlyResult(e, match) {
    e.preventDefault();
    setError("");
    setNotice("");
    await submitFriendlyMatchResult({
      inFlightRef: resultSubmissionInFlight,
      setPending: setSavingResult,
      homeScore: resultEditor.homeScore,
      awayScore: resultEditor.awayScore,
      goalEvents: resultEditor.goalEvents,
      includeGoalEvents: resultEditor.includeGoalDetails,
      submit: (payload) => coachApi.patch(
        `/api/coach/matches/friendly/${match.id}/result`,
        payload,
        getToken,
      ),
      onSuccess: (updatedMatch) => {
        setFriendlies((prev) => prev.map((item) => (
          item.id === match.id ? { ...item, ...updatedMatch } : item
        )));
        setResultEditor({
          matchId: null,
          homeScore: "",
          awayScore: "",
          goalEvents: [],
          includeGoalDetails: false,
          goalDetailsRequired: false,
        });
        setNotice(resultEditor.includeGoalDetails
          ? "Match result and goal details saved."
          : "Match result saved.");
      },
      onError: setError,
    });
  }

  function updateGoalEvent(draftId, update) {
    setResultEditor((current) => ({
      ...current,
      goalEvents: current.goalEvents.map((event) => (
        event.draftId === draftId
          ? { ...event, ...(typeof update === "function" ? update(event) : update) }
          : event
      )),
    }));
  }

  function addGoalEvent() {
    setResultEditor((current) => {
      const teamSide = getNextFriendlyGoalSide(
        current.goalEvents,
        current.homeScore,
        current.awayScore,
      );
      if (!teamSide) return current;

      return {
        ...current,
        goalEvents: [...current.goalEvents, createGoalDraft({ teamSide })],
      };
    });
  }

  function cancelResultEdit() {
    setResultEditor({
      matchId: null,
      homeScore: "",
      awayScore: "",
      goalEvents: [],
      includeGoalDetails: false,
      goalDetailsRequired: false,
    });
  }

  return (
    <div className="space-y-6 text-slate-100">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs uppercase tracking-widest text-slate-400">Coach Workspace / Matches</p>
          <h1 className="text-3xl font-bold">Matches</h1>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setTab("friendly")}
            className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === "friendly" ? "bg-emerald-500 text-slate-950" : "bg-[#1a221d] text-slate-300"}`}
          >
            Friendly Matches
          </button>
          <button
            onClick={() => setTab("tournament")}
            className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === "tournament" ? "bg-emerald-500 text-slate-950" : "bg-[#1a221d] text-slate-300"}`}
          >
            Tournament Matches
          </button>
        </div>
      </div>

      {error && <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}
      {notice && <div role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">{notice}</div>}

      {tab === "friendly" ? (
        <>
          <form onSubmit={createFriendly} className="grid gap-3 rounded-xl border border-[#2a352e] bg-[#1a221d] p-4 md:grid-cols-5">
            <select
              value={form.homeSquadId}
              onChange={(e) => setForm({ ...form, homeSquadId: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
              required
            >
              {squads.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.squadCode})</option>)}
            </select>
            <input
              placeholder="Opponent Squad ID (SE-xxxx)"
              value={form.awaySquadCode}
              onChange={(e) => setForm({ ...form, awaySquadCode: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
            />
            <input
              placeholder="Or External Team Name"
              value={form.opponentName}
              onChange={(e) => setForm({ ...form, opponentName: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
            />
            <input
              type="datetime-local"
              value={form.kickoffAt}
              onChange={(e) => setForm({ ...form, kickoffAt: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
              required
            />
            <div className="flex gap-2">
              <input
                placeholder="Venue"
                value={form.venue}
                onChange={(e) => setForm({ ...form, venue: e.target.value })}
                className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
                required
              />
              <button
                type="submit"
                disabled={addingMatch}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 disabled:cursor-wait disabled:opacity-70"
              >
                {addingMatch ? "Adding match..." : "Add"}
              </button>
            </div>
          </form>

          <div className="grid gap-4 md:grid-cols-2">
            {friendlies.map((m) => {
              const canEnterResult = m.status === "SCHEDULED" || m.status === "COMPLETED";
              return (
                <FixtureGraphicCard
                  key={m.id}
                  title="Friendly Match"
                  badge={m.status}
                  home={m.homeSquadName || "My Squad"}
                  away={m.opponentName}
                  kickoff={m.kickoffAt}
                  venue={m.venue}
                  score={m.status === "COMPLETED" ? `${m.homeScore} - ${m.awayScore}` : null}
                >
                  {canEnterResult && (
                    <>
                      <button
                        type="button"
                        disabled={savingResult}
                        onClick={() => openResultEditor(m)}
                        className="w-full rounded-lg bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 disabled:cursor-wait disabled:opacity-70"
                      >
                        {m.status === "COMPLETED" ? "Correct Result" : "Enter Result"}
                      </button>
                      {resultEditor.matchId === m.id && (
                        <form
                          noValidate
                          onSubmit={(event) => saveFriendlyResult(event, m)}
                          className="space-y-3 rounded-lg border border-white/10 bg-[#0B1117] p-3"
                        >
                          <div className="grid grid-cols-2 gap-3">
                            <label className="space-y-1 text-xs text-slate-400">
                              Home score
                              <input
                                aria-label="Home score"
                                type="number"
                                min="0"
                                step="1"
                                value={resultEditor.homeScore}
                                onChange={(event) => setResultEditor((current) => ({
                                  ...current,
                                  homeScore: event.target.value,
                                }))}
                                disabled={savingResult}
                                className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm text-white disabled:opacity-70"
                              />
                            </label>
                            <label className="space-y-1 text-xs text-slate-400">
                              Away score
                              <input
                                aria-label="Away score"
                                type="number"
                                min="0"
                                step="1"
                                value={resultEditor.awayScore}
                                onChange={(event) => setResultEditor((current) => ({
                                  ...current,
                                  awayScore: event.target.value,
                                }))}
                                disabled={savingResult}
                                className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm text-white disabled:opacity-70"
                              />
                            </label>
                          </div>
                          <section className="space-y-3 rounded-lg border border-emerald-500/20 bg-[#111914] p-3">
                            <div>
                              <h3 className="text-sm font-semibold text-white">Goal details (optional)</h3>
                              <p className="mt-1 text-xs text-slate-400">
                                Record a scorer and optional assist for each goal. Use “Unknown” when a name is not known.
                              </p>
                            </div>
                            <label className="flex items-start gap-2 text-xs text-slate-300">
                              <input
                                type="checkbox"
                                checked={resultEditor.includeGoalDetails}
                                disabled={savingResult || resultEditor.goalDetailsRequired}
                                onChange={(event) => setResultEditor((current) => ({
                                  ...current,
                                  includeGoalDetails: event.target.checked,
                                }))}
                                className="mt-0.5 accent-emerald-500 disabled:opacity-70"
                              />
                              <span>
                                Save a complete goal list with this result
                                {resultEditor.goalDetailsRequired
                                  ? " (required to keep this completed goal list consistent with the score)"
                                  : ""}
                              </span>
                            </label>

                            {(resultEditor.includeGoalDetails || resultEditor.goalEvents.length > 0) && (
                              <>
                                <p className="text-xs text-slate-400">
                                  Goal entries: {resultEditor.goalEvents.length} / {goalEntryCapacity}
                                </p>
                                {goalCountMessage && (
                                  <p role="alert" className="text-xs font-medium text-amber-300">
                                    {goalCountMessage}
                                  </p>
                                )}
                                <div className="grid gap-1 text-xs text-slate-400 sm:grid-cols-2">
                                  {(["HOME", "AWAY"]).map((side) => (
                                    <p key={side}>
                                      {side}: {loadingGoalRosters
                                        ? "Loading squad players..."
                                        : goalRosterMessages[side] || `${goalRosters[side].length} player suggestion${goalRosters[side].length === 1 ? "" : "s"} available.`}
                                    </p>
                                  ))}
                                </div>
                                <div className="space-y-2">
                                  {resultEditor.goalEvents.map((goal, index) => {
                                    const sideRoster = getFriendlyGoalRoster(
                                      goalRosters,
                                      goal.teamSide,
                                    );
                                    const scorerPlayerIndex = sideRoster.indexOf(goal.scorerName);
                                    const assistPlayerIndex = sideRoster.indexOf(goal.assistName);
                                    const scorerSelectedFromRoster = goal.scorerInputMode === "squad"
                                      && scorerPlayerIndex >= 0;
                                    const assistSelectedFromRoster = goal.assistInputMode === "squad"
                                      && assistPlayerIndex >= 0;
                                    const availableSides = getAvailableFriendlyGoalSides(
                                      resultEditor.goalEvents,
                                      resultEditor.homeScore,
                                      resultEditor.awayScore,
                                      goal.draftId,
                                    );
                                    return (
                                      <div
                                        key={goal.draftId}
                                        className="grid gap-2 rounded-lg border border-white/10 bg-[#0B1117] p-2 sm:grid-cols-[minmax(7rem,0.8fr)_minmax(0,1.3fr)_minmax(0,1.3fr)_auto] sm:items-end"
                                      >
                                        <label className="space-y-1 text-xs text-slate-400">
                                          Team
                                          <select
                                            aria-label={`Goal ${index + 1} team`}
                                            value={goal.teamSide}
                                            disabled={savingResult || !resultEditor.includeGoalDetails}
                                            onChange={(event) => updateGoalEvent(goal.draftId, (current) => ({
                                              ...current,
                                              teamSide: event.target.value,
                                              scorerInputMode: "manual",
                                              assistInputMode: "manual",
                                            }))}
                                            className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-2 py-2 text-sm text-white disabled:opacity-70"
                                          >
                                            <option value="HOME" disabled={!availableSides.includes("HOME")}>HOME</option>
                                            <option value="AWAY" disabled={!availableSides.includes("AWAY")}>AWAY</option>
                                          </select>
                                        </label>
                                        <div className="space-y-1">
                                          <label
                                            htmlFor={`${goal.draftId}-scorer-selection`}
                                            className="block text-xs text-slate-400"
                                          >
                                            Scorer
                                          </label>
                                          <select
                                            id={`${goal.draftId}-scorer-selection`}
                                            aria-label={`Goal ${index + 1} scorer selection`}
                                            value={scorerSelectedFromRoster
                                              ? `player-${scorerPlayerIndex}`
                                              : "manual"}
                                            disabled={savingResult || !resultEditor.includeGoalDetails}
                                            onChange={(event) => {
                                              if (event.target.value === "manual") {
                                                updateGoalEvent(goal.draftId, (current) => (
                                                  updateFriendlyGoalName(
                                                    current,
                                                    "scorer",
                                                    current.scorerName,
                                                    "manual",
                                                  )
                                                ));
                                                return;
                                              }
                                              const playerIndex = Number(event.target.value.slice(7));
                                              const playerName = sideRoster[playerIndex];
                                              if (playerName) {
                                                updateGoalEvent(goal.draftId, (current) => (
                                                  updateFriendlyGoalName(
                                                    current,
                                                    "scorer",
                                                    playerName,
                                                    "squad",
                                                  )
                                                ));
                                              }
                                            }}
                                            className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-2 py-2 text-sm text-white disabled:opacity-70"
                                          >
                                            <option value="manual">Enter name manually</option>
                                            <optgroup label="Select from squad">
                                              {sideRoster.length === 0 && (
                                                <option value="no-players" disabled>
                                                  No squad players available
                                                </option>
                                              )}
                                              {sideRoster.map((name, playerIndex) => (
                                                <option key={`${name}-${playerIndex}`} value={`player-${playerIndex}`}>
                                                  {name}
                                                </option>
                                              ))}
                                            </optgroup>
                                          </select>
                                          {scorerSelectedFromRoster ? (
                                            <p className="text-xs text-slate-300">{goal.scorerName}</p>
                                          ) : (
                                            <input
                                              aria-label={`Goal ${index + 1} scorer`}
                                              type="text"
                                              maxLength={120}
                                              required
                                              autoComplete="off"
                                              placeholder="Player name or Unknown"
                                              value={goal.scorerName}
                                              disabled={savingResult || !resultEditor.includeGoalDetails}
                                              onChange={(event) => updateGoalEvent(goal.draftId, (current) => (
                                                updateFriendlyGoalName(
                                                  current,
                                                  "scorer",
                                                  event.target.value,
                                                  "manual",
                                                )
                                              ))}
                                              className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm text-white disabled:opacity-70"
                                            />
                                          )}
                                        </div>
                                        <div className="space-y-1">
                                          <label
                                            htmlFor={`${goal.draftId}-assist-selection`}
                                            className="block text-xs text-slate-400"
                                          >
                                            Assist (optional)
                                          </label>
                                          <select
                                            id={`${goal.draftId}-assist-selection`}
                                            aria-label={`Goal ${index + 1} assist selection`}
                                            value={assistSelectedFromRoster
                                              ? `player-${assistPlayerIndex}`
                                              : "manual"}
                                            disabled={savingResult || !resultEditor.includeGoalDetails}
                                            onChange={(event) => {
                                              if (event.target.value === "manual") {
                                                updateGoalEvent(goal.draftId, (current) => (
                                                  updateFriendlyGoalName(
                                                    current,
                                                    "assist",
                                                    current.assistName,
                                                    "manual",
                                                  )
                                                ));
                                                return;
                                              }
                                              const playerIndex = Number(event.target.value.slice(7));
                                              const playerName = sideRoster[playerIndex];
                                              if (playerName) {
                                                updateGoalEvent(goal.draftId, (current) => (
                                                  updateFriendlyGoalName(
                                                    current,
                                                    "assist",
                                                    playerName,
                                                    "squad",
                                                  )
                                                ));
                                              }
                                            }}
                                            className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-2 py-2 text-sm text-white disabled:opacity-70"
                                          >
                                            <option value="manual">Enter name manually or leave empty</option>
                                            <optgroup label="Select from squad">
                                              {sideRoster.length === 0 && (
                                                <option value="no-players" disabled>
                                                  No squad players available
                                                </option>
                                              )}
                                              {sideRoster.map((name, playerIndex) => (
                                                <option key={`${name}-${playerIndex}`} value={`player-${playerIndex}`}>
                                                  {name}
                                                </option>
                                              ))}
                                            </optgroup>
                                          </select>
                                          {assistSelectedFromRoster ? (
                                            <p className="text-xs text-slate-300">{goal.assistName}</p>
                                          ) : (
                                            <input
                                              aria-label={`Goal ${index + 1} assist`}
                                              type="text"
                                              maxLength={120}
                                              autoComplete="off"
                                              placeholder="Player name, Unknown, or leave empty"
                                              value={goal.assistName}
                                              disabled={savingResult || !resultEditor.includeGoalDetails}
                                              onChange={(event) => updateGoalEvent(goal.draftId, (current) => (
                                                updateFriendlyGoalName(
                                                  current,
                                                  "assist",
                                                  event.target.value,
                                                  "manual",
                                                )
                                              ))}
                                              className="w-full rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm text-white disabled:opacity-70"
                                            />
                                          )}
                                        </div>
                                        <button
                                          type="button"
                                          aria-label={`Remove goal ${index + 1}`}
                                          disabled={savingResult || !resultEditor.includeGoalDetails}
                                          onClick={() => setResultEditor((current) => ({
                                            ...current,
                                            goalEvents: current.goalEvents.filter((event) => event.draftId !== goal.draftId),
                                          }))}
                                          className="rounded-lg bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                                        >
                                          Remove
                                        </button>
                                      </div>
                                    );
                                  })}
                                </div>
                                {resultEditor.includeGoalDetails && (
                                  <button
                                    type="button"
                                    disabled={savingResult || !nextGoalSide || resultEditor.goalEvents.length >= goalEntryCapacity}
                                    onClick={addGoalEvent}
                                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                                  >
                                    Add {nextGoalSide ? `${nextGoalSide} Goal` : "Goal"}
                                  </button>
                                )}
                              </>
                            )}
                            {!resultEditor.includeGoalDetails && resultEditor.goalEvents.length === 0 && (
                              <p className="text-xs text-slate-400">
                                Leave goal details unchecked to save or correct only the score.
                              </p>
                            )}
                          </section>
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              disabled={savingResult}
                              onClick={cancelResultEdit}
                              className="rounded-lg bg-white/10 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-70"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={savingResult}
                              className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 disabled:cursor-wait disabled:opacity-70"
                            >
                              {savingResult ? "Saving result..." : "Save Result"}
                            </button>
                          </div>
                        </form>
                      )}
                    </>
                  )}
                </FixtureGraphicCard>
              );
            })}
          </div>
        </>
      ) : (
        <div className="rounded-xl border border-[#2a352e] bg-[#1a221d] p-6 text-sm text-slate-300">
          Tournament fixtures automatically sync from your active <span className="font-semibold text-emerald-400">Tournaments (ELV-xxxx)</span> workspace. Open any published tournament to generate, swap, or download matchday graphics.
        </div>
      )}
    </div>
  );
}