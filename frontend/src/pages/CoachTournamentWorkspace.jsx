import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { coachApi } from "../services/elevnApi";
import { downloadFixtureCardAsImage } from "../utils/fixtureImageExport";

function localDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function TournamentFixtureCard({ fixture, tournamentName, tournamentCode, teams, onSwap, onSaveScore }) {
  const cardRef = useRef(null);
  const [editing, setEditing] = useState(false);
  const [scoring, setScoring] = useState(false);
  const [swapForm, setSwapForm] = useState({
    homeTeamId: fixture.homeTeamId,
    awayTeamId: fixture.awayTeamId,
    groupName: fixture.groupName || "",
    venue: fixture.venue || "",
    kickoffAt: localDateTime(fixture.kickoffAt),
    status: fixture.status === "LIVE" ? "LIVE" : "SCHEDULED",
  });
  const [scoreForm, setScoreForm] = useState({
    homeScore: fixture.homeScore ?? 0,
    awayScore: fixture.awayScore ?? 0,
    homePenalties: fixture.homePenalties ?? "",
    awayPenalties: fixture.awayPenalties ?? "",
    extraTime: fixture.extraTime ?? false,
    motmUserId: fixture.motmUserId ?? "",
    events: [],
  });

  return (
    <div className="rounded-xl border border-emerald-500/20 bg-[#141b16] p-4 space-y-3">
      <div ref={cardRef} className="rounded-lg border border-emerald-500/30 bg-[#0B1117] p-4">
        <div className="flex items-center justify-between text-[11px] uppercase tracking-widest text-emerald-400">
          <span>{tournamentName} • {fixture.matchLabel || fixture.groupName || fixture.stage}</span>
          <span>{tournamentCode}</span>
        </div>
        <div className="my-4 flex items-center justify-between gap-2 text-center">
          <div className="flex-1 text-base font-bold text-white">{fixture.homeTeamName || fixture.homePlaceholder || "TBD"}</div>
          <div className="rounded bg-emerald-500/15 px-3 py-1 text-sm font-extrabold text-emerald-300">
            {fixture.status === "COMPLETED" && fixture.homeScore != null
              ? `${fixture.homeScore} - ${fixture.awayScore}${fixture.homePenalties != null ? ` (${fixture.homePenalties} - ${fixture.awayPenalties} pens)` : ""}`
              : fixture.status === "COMPLETED" ? "BYE"
              : fixture.status === "LIVE" ? "LIVE"
              : "VS"}
          </div>
          <div className="flex-1 text-base font-bold text-white">{fixture.awayTeamName || fixture.awayPlaceholder || "TBD"}</div>
        </div>
        {fixture.isLocked && <p className="text-center text-[10px] font-semibold text-amber-400">Score locked</p>}
        {fixture.motmUserId && <p className="text-center text-[10px] text-slate-400">Man of the Match: {fixture.motmUserId}</p>}
        <div className="flex items-center justify-between border-t border-white/10 pt-2 text-[11px] text-slate-400">
          <span>{fixture.kickoffAt ? new Date(fixture.kickoffAt).toLocaleString() : "Kickoff TBD"} • {fixture.venue || "Venue TBD"}</span>
          <span className="font-bold tracking-widest text-emerald-400">ELEVN</span>
        </div>
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <button
          onClick={() => downloadFixtureCardAsImage(cardRef, `${tournamentCode}-${fixture.homeTeamName}-vs-${fixture.awayTeamName}`)}
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300"
        >
          Download Image
        </button>
        {!fixture.isLocked && fixture.homeTeamId && fixture.awayTeamId && (
          <>
            <button
              onClick={() => { setEditing((v) => !v); setScoring(false); }}
              className="rounded-lg bg-white/10 px-2.5 py-1 text-xs font-semibold text-slate-200"
            >
              Swap / Edit
            </button>
            <button
              onClick={() => { setScoring((v) => !v); setEditing(false); }}
              className="rounded-lg bg-emerald-500 px-2.5 py-1 text-xs font-bold text-slate-950"
            >
              Enter Score
            </button>
          </>
        )}
      </div>

      {editing && (
        <div className="grid gap-2 rounded-lg bg-[#0B1117] p-3 md:grid-cols-2">
          <select value={swapForm.homeTeamId} onChange={(e) => setSwapForm({ ...swapForm, homeTeamId: e.target.value })} className="rounded border border-[#354239] bg-[#141b16] px-2 py-1.5 text-xs">
            {teams.map((t) => <option key={t.id} value={t.id}>{t.teamName}</option>)}
          </select>
          <select value={swapForm.awayTeamId} onChange={(e) => setSwapForm({ ...swapForm, awayTeamId: e.target.value })} className="rounded border border-[#354239] bg-[#141b16] px-2 py-1.5 text-xs">
            {teams.map((t) => <option key={t.id} value={t.id}>{t.teamName}</option>)}
          </select>
          <input placeholder="Group (e.g. Group A)" value={swapForm.groupName} onChange={(e) => setSwapForm({ ...swapForm, groupName: e.target.value })} className="rounded border border-[#354239] bg-[#141b16] px-2 py-1.5 text-xs" />
          <input placeholder="Venue" value={swapForm.venue} onChange={(e) => setSwapForm({ ...swapForm, venue: e.target.value })} className="rounded border border-[#354239] bg-[#141b16] px-2 py-1.5 text-xs" />
          <label className="text-xs text-slate-400">
            Kickoff time
            <input type="datetime-local" value={swapForm.kickoffAt} onChange={(e) => setSwapForm({ ...swapForm, kickoffAt: e.target.value })} className="mt-1 w-full rounded border border-[#354239] bg-[#141b16] px-2 py-1.5 text-xs text-slate-100" />
          </label>
          <label className="text-xs text-slate-400">
            Match status
            <select value={swapForm.status} onChange={(e) => setSwapForm({ ...swapForm, status: e.target.value })} className="mt-1 w-full rounded border border-[#354239] bg-[#141b16] px-2 py-1.5 text-xs text-slate-100">
              <option value="SCHEDULED">Scheduled</option>
              <option value="LIVE">Live</option>
            </select>
          </label>
          <button
            onClick={async () => {
              await onSwap(fixture.id, {
                ...swapForm,
                kickoffAt: swapForm.kickoffAt ? new Date(swapForm.kickoffAt).toISOString() : null,
              });
              setEditing(false);
            }}
            className="md:col-span-2 rounded bg-emerald-500 py-1.5 text-xs font-bold text-slate-950"
          >
            Save Matchup Changes
          </button>
        </div>
      )}

      {scoring && !fixture.isLocked && (
        <div className="space-y-3 rounded-lg bg-[#0B1117] p-3">
          <div className="flex items-center gap-2">
            <input type="number" min="0" value={scoreForm.homeScore} onChange={(e) => setScoreForm({ ...scoreForm, homeScore: Number(e.target.value) })} className="w-16 rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-center text-sm" />
            <span className="text-xs text-slate-400">vs</span>
            <input type="number" min="0" value={scoreForm.awayScore} onChange={(e) => setScoreForm({ ...scoreForm, awayScore: Number(e.target.value) })} className="w-16 rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-center text-sm" />
            {["KNOCKOUT", "THIRD_PLACE"].includes(fixture.stage) && scoreForm.homeScore === scoreForm.awayScore && (
              <>
                <input aria-label="Home penalty score" type="number" min="0" value={scoreForm.homePenalties} onChange={(e) => setScoreForm({ ...scoreForm, homePenalties: e.target.value })} placeholder="Pens" className="w-16 rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-center text-sm" />
                <input aria-label="Away penalty score" type="number" min="0" value={scoreForm.awayPenalties} onChange={(e) => setScoreForm({ ...scoreForm, awayPenalties: e.target.value })} placeholder="Pens" className="w-16 rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-center text-sm" />
              </>
            )}
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={scoreForm.extraTime} onChange={(e) => setScoreForm({ ...scoreForm, extraTime: e.target.checked })} />
            Extra time played
          </label>
          <label className="block text-xs">
            Man of the match user ID
            <input value={scoreForm.motmUserId} onChange={(e) => setScoreForm({ ...scoreForm, motmUserId: e.target.value })} className="mt-1 w-full rounded border border-[#354239] bg-[#141b16] px-2 py-1" />
          </label>
          {scoreForm.events.map((event, index) => (
            <div key={`${index}-${event.eventType}`} className="grid gap-2 md:grid-cols-4">
              <select value={event.eventType} onChange={(e) => setScoreForm({ ...scoreForm, events: scoreForm.events.map((item, i) => i === index ? { ...item, eventType: e.target.value } : item) })} className="rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-xs">
                <option value="GOAL">Goal</option>
                <option value="ASSIST">Assist</option>
              </select>
              <input aria-label="Player user ID" value={event.playerUserId} onChange={(e) => setScoreForm({ ...scoreForm, events: scoreForm.events.map((item, i) => i === index ? { ...item, playerUserId: e.target.value } : item) })} placeholder="Player user ID" className="rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-xs" />
              <select value={event.teamId} onChange={(e) => setScoreForm({ ...scoreForm, events: scoreForm.events.map((item, i) => i === index ? { ...item, teamId: e.target.value } : item) })} className="rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-xs">
                <option value="">Team (optional)</option>
                <option value={fixture.homeTeamId}>{fixture.homeTeamName}</option>
                <option value={fixture.awayTeamId}>{fixture.awayTeamName}</option>
              </select>
              <input type="number" min="1" max="130" value={event.minute} onChange={(e) => setScoreForm({ ...scoreForm, events: scoreForm.events.map((item, i) => i === index ? { ...item, minute: e.target.value } : item) })} placeholder="Minute" className="rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-xs" />
            </div>
          ))}
          <button type="button" onClick={() => setScoreForm({ ...scoreForm, events: [...scoreForm.events, { eventType: "GOAL", playerUserId: "", teamId: "", minute: "" }] })} className="rounded bg-white/10 px-3 py-1.5 text-xs">
            Add goal or assist
          </button>
          <button
            onClick={async () => {
              const saved = await onSaveScore(fixture.id, {
                ...scoreForm,
                homePenalties: ["KNOCKOUT", "THIRD_PLACE"].includes(fixture.stage) && scoreForm.homeScore === scoreForm.awayScore && scoreForm.homePenalties !== ""
                  ? Number(scoreForm.homePenalties)
                  : null,
                awayPenalties: ["KNOCKOUT", "THIRD_PLACE"].includes(fixture.stage) && scoreForm.homeScore === scoreForm.awayScore && scoreForm.awayPenalties !== ""
                  ? Number(scoreForm.awayPenalties)
                  : null,
                motmUserId: scoreForm.motmUserId || null,
                events: scoreForm.events.filter((event) => event.playerUserId).map((event) => ({
                  ...event,
                  teamId: event.teamId || null,
                  minute: event.minute === "" ? null : Number(event.minute),
                })),
              });
              if (saved) setScoring(false);
            }}
            className="w-full rounded bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950"
          >
            Lock & Save Final Score
          </button>
        </div>
      )}
    </div>
  );
}

export default function CoachTournaments() {
  const { getToken } = useAuth();
  const [topTab, setTopTab] = useState("mine"); // mine | available
  const [workspaceTab, setWorkspaceTab] = useState("overview"); // overview | teams | fixtures | standings | scorers
  const [fixtureFilter, setFixtureFilter] = useState("ALL");

  const [myTournaments, setMyTournaments] = useState([]);
  const [available, setAvailable] = useState([]);
  const [mySquads, setMySquads] = useState([]);
  const [joinSquadId, setJoinSquadId] = useState("");
  const [active, setActive] = useState(null);

  const [teams, setTeams] = useState([]);
  const [fixtures, setFixtures] = useState([]);
  const [standings, setStandings] = useState([]);
  const [scorers, setScorers] = useState([]);

  const [manualTeam, setManualTeam] = useState({ squadCode: "", manualTeamName: "", groupName: "" });
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [mineRes, availRes, sqRes] = await Promise.all([
          coachApi.get("/api/coaches/tournaments", getToken).catch(() => ({ items: [] })),
          coachApi.get("/api/coach/tournaments/available", getToken).catch(() => ({ items: [] })),
          coachApi.get("/api/coach/squads", getToken).catch(() => ({ items: [] })),
        ]);
        const mineList = mineRes.items || mineRes.tournaments || [];
        setMyTournaments(mineList);
        setAvailable(availRes.items || []);
        const sqList = sqRes.items || [];
        setMySquads(sqList);
        if (sqList[0]) setJoinSquadId(sqList[0].id);
        if (mineList[0]) setActive(mineList[0]);
      } catch (e) {
        setError(e.message);
      }
    })();
  }, [getToken]);

  const fetchWorkspace = useCallback(async (tId) => {
    const [tRes, fRes, sRes, scRes] = await Promise.all([
      coachApi.get(`/api/coach/tournaments/${tId}/teams`, getToken),
      coachApi.get(`/api/coach/tournaments/${tId}/fixtures`, getToken),
      coachApi.get(`/api/coach/tournaments/${tId}/standings`, getToken),
      coachApi.get(`/api/coach/tournaments/${tId}/top-scorers`, getToken),
    ]);
    return {
      teams: tRes.items || [],
      fixtures: fRes.items || [],
      standings: sRes.items || [],
      scorers: scRes.items || [],
    };
  }, [getToken]);

  const refreshWorkspace = useCallback(async (tId) => {
    const workspace = await fetchWorkspace(tId);
    setTeams(workspace.teams);
    setFixtures(workspace.fixtures);
    setStandings(workspace.standings);
    setScorers(workspace.scorers);
  }, [fetchWorkspace]);

  useEffect(() => {
    if (!active?.id) return undefined;
    let isCurrent = true;
    (async () => {
      try {
        const workspace = await fetchWorkspace(active.id);
        if (!isCurrent) return;
        setTeams(workspace.teams);
        setFixtures(workspace.fixtures);
        setStandings(workspace.standings);
        setScorers(workspace.scorers);
      } catch (e) {
        if (isCurrent) setError(e.message);
      }
    })();
    return () => { isCurrent = false; };
  }, [active?.id, fetchWorkspace]);

  async function handlePublish() {
    if (!active) return;
    setError("");
    try {
      const updated = await coachApi.patch(`/api/coach/tournaments/${active.id}/publish`, {}, getToken);
      setActive((prev) => ({ ...prev, ...updated }));
      setNotice(`Tournament published! Share ID: ${updated.tournamentCode}`);
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleJoinAvailable(tournamentId) {
    if (!joinSquadId) return setError("Create a squad first to join a tournament.");
    setError("");
    try {
      await coachApi.post(`/api/coach/tournaments/${tournamentId}/join`, { squadId: joinSquadId }, getToken);
      setNotice("Request to join tournament sent!");
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleAddManualTeam(e) {
    e.preventDefault();
    setError("");
    try {
      await coachApi.post(`/api/coach/tournaments/${active.id}/teams/manual`, manualTeam, getToken);
      setManualTeam({ squadCode: "", manualTeamName: "", groupName: "" });
      await refreshWorkspace(active.id);
      setNotice("Team added and approved. Regenerate fixtures if the schedule was cleared.");
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleTeamDecision(teamId, status) {
    try {
      await coachApi.patch(`/api/coach/tournaments/${active.id}/teams/${teamId}`, { status }, getToken);
      await refreshWorkspace(active.id);
      setNotice("Team updated. Regenerate fixtures if the schedule was cleared.");
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleTeamGroupChange(team, groupName) {
    if (!groupName || groupName === team.groupName) return;
    try {
      await coachApi.patch(
        `/api/coach/tournaments/${active.id}/teams/${team.id}`,
        { status: team.status, groupName },
        getToken,
      );
      await refreshWorkspace(active.id);
      setNotice("Group updated. Regenerate fixtures if the schedule was cleared.");
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleRemoveTeam(team) {
    if (!window.confirm(`Remove ${team.teamName}? Unplayed fixtures will be cleared and need to be regenerated.`)) return;
    try {
      await coachApi.delete(
        `/api/coach/tournaments/${active.id}/teams/${team.id}`,
        getToken,
      );
      await refreshWorkspace(active.id);
      setNotice(`${team.teamName} removed. Regenerate fixtures to update the schedule.`);
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleGenerateFixtures() {
    setError("");
    try {
      const res = await coachApi.post(`/api/coach/tournaments/${active.id}/fixtures/generate`, {}, getToken);
      await refreshWorkspace(active.id);
      setNotice(`Generated ${res.generatedCount} fixtures!`);
    } catch (e) {
      setError(e.message);
    }
  }

  async function handleSwapFixture(fixtureId, payload) {
    await coachApi.patch(`/api/coach/tournaments/${active.id}/fixtures/${fixtureId}`, payload, getToken);
    await refreshWorkspace(active.id);
    setNotice("Fixture updated!");
  }

  async function handleSaveScore(fixtureId, payload) {
    try {
      await coachApi.patch(`/api/coach/tournaments/${active.id}/fixtures/${fixtureId}/result`, payload, getToken);
      setNotice("Match score locked and recorded!");
      setError("");
      try {
        await refreshWorkspace(active.id);
      } catch (e) {
        setError(e.message);
      }
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  }

  const visibleFixtures = fixtures.filter((fixture) => (
    fixtureFilter === "ALL"
      || (fixtureFilter === "GROUP" && ["GROUP", "LEAGUE"].includes(fixture.stage))
      || (fixtureFilter === "THIRD_PLACE" && fixture.stage === "THIRD_PLACE")
      || (fixtureFilter.startsWith("ROUND-")
        && fixture.stage === "KNOCKOUT"
        && fixture.roundNumber === Number(fixtureFilter.slice(6)))
  ));
  const groupOptions = [...new Set([
    ...teams.map((team) => team.groupName).filter(Boolean),
    ...Array.from({ length: 8 }, (_, index) => `Group ${String.fromCharCode(65 + index)}`),
  ])].sort();
  const fixtureTabs = [
    { value: "ALL", label: "All" },
    ...(fixtures.some((fixture) => ["GROUP", "LEAGUE"].includes(fixture.stage))
      ? [{ value: "GROUP", label: "Group Stage" }]
      : []),
    ...[...new Set(
      fixtures.filter((fixture) => fixture.stage === "KNOCKOUT").map((fixture) => fixture.roundNumber),
    )].sort((a, b) => a - b).map((roundNumber) => ({
      value: `ROUND-${roundNumber}`,
      label: fixtures.find((fixture) => fixture.stage === "KNOCKOUT" && fixture.roundNumber === roundNumber)?.matchLabel
        || `Round ${roundNumber}`,
    })),
    ...(fixtures.some((fixture) => fixture.stage === "THIRD_PLACE")
      ? [{ value: "THIRD_PLACE", label: "Third Place Playoff" }]
      : []),
  ];

  return (
    <div className="space-y-6 text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-slate-400">Coach Workspace / Tournaments</p>
          <h1 className="text-3xl font-bold">Tournaments</h1>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setTopTab("mine")} className={`rounded-lg px-4 py-2 text-sm font-semibold ${topTab === "mine" ? "bg-emerald-500 text-slate-950" : "bg-[#141b16] text-slate-300"}`}>
            My Tournaments
          </button>
          <button onClick={() => setTopTab("available")} className={`rounded-lg px-4 py-2 text-sm font-semibold ${topTab === "available" ? "bg-emerald-500 text-slate-950" : "bg-[#141b16] text-slate-300"}`}>
            Available Tournaments
          </button>
        </div>
      </div>

      {notice && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">{notice}</div>}
      {error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}

      {topTab === "available" ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-400">Join with Squad:</span>
            <select value={joinSquadId} onChange={(e) => setJoinSquadId(e.target.value)} className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-1.5 text-sm">
              {mySquads.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.squadCode})</option>)}
            </select>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {available.map((t) => (
              <div key={t.id} className="rounded-xl border border-emerald-500/20 bg-[#141b16] p-4 space-y-2">
                <div className="flex justify-between text-xs font-bold text-emerald-400">
                  <span>{t.tournamentCode}</span>
                  <span>{t.ageCategory} • {t.format}</span>
                </div>
                <h3 className="text-lg font-bold">{t.name}</h3>
                <p className="text-xs text-slate-400">{t.location} • {t.approvedTeams || 0}/{t.maxTeams} Teams</p>
                <button onClick={() => handleJoinAvailable(t.id)} className="mt-2 rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-bold text-slate-950">
                  Request to Join
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Tournament Selector */}
          {myTournaments.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={active?.id || ""}
                onChange={(e) => {
                  setActive(myTournaments.find((t) => t.id === e.target.value));
                  setFixtureFilter("ALL");
                }}
                className="rounded-lg border border-[#354239] bg-[#141b16] px-3 py-2 text-sm"
              >
                {myTournaments.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.tournamentCode || "Draft"})</option>)}
              </select>
              {active?.tournamentCode && (
                <button
                  onClick={() => { navigator.clipboard.writeText(active.tournamentCode); setNotice(`Copied ${active.tournamentCode}`); }}
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-300"
                >
                  {active.tournamentCode} (Copy ID)
                </button>
              )}
              {active?.status !== "published" && (
                <button onClick={handlePublish} className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950">
                  Publish Tournament
                </button>
              )}
            </div>
          )}

          {active && (
            <>
              <div className="flex flex-wrap gap-2 border-b border-[#2a352e] pb-2">
                {["overview", "teams", "fixtures", "standings", "scorers"].map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setWorkspaceTab(tab)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold capitalize ${workspaceTab === tab ? "bg-emerald-500/20 text-emerald-300" : "text-slate-400 hover:text-white"}`}
                  >
                    {tab === "scorers" ? "Top Scorers" : tab}
                  </button>
                ))}
              </div>

              {workspaceTab === "overview" && (
                <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-5 space-y-2 text-sm">
                  <h2 className="text-xl font-bold">{active.name}</h2>
                  <p className="text-slate-400">{active.location} • {active.ageCategory || active.age_category} • {active.format}</p>
                  <p className="text-xs text-emerald-400">Status: {active.status}</p>
                </div>
              )}

              {workspaceTab === "teams" && (
                <div className="space-y-4">
                  <form onSubmit={handleAddManualTeam} className="grid gap-3 rounded-xl border border-[#2a352e] bg-[#141b16] p-4 md:grid-cols-4">
                    <input placeholder="Squad ID (SE-xxxx)" value={manualTeam.squadCode} onChange={(e) => setManualTeam({ ...manualTeam, squadCode: e.target.value })} className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm" />
                    <input placeholder="Or Manual Team Name" value={manualTeam.manualTeamName} onChange={(e) => setManualTeam({ ...manualTeam, manualTeamName: e.target.value })} className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm" />
                    <label className="text-xs text-slate-400">
                      Group (optional)
                      <input list="tournament-group-options" placeholder="e.g. Group A" value={manualTeam.groupName} onChange={(e) => setManualTeam({ ...manualTeam, groupName: e.target.value })} className="mt-1 w-full rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm text-slate-100" />
                    </label>
                    <datalist id="tournament-group-options">
                      {groupOptions.map((group) => <option key={group} value={group} />)}
                    </datalist>
                    <button type="submit" className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950">Add Team</button>
                  </form>
                  <p className="text-xs text-slate-400">
                    Approved teams: {teams.filter((team) => team.status === "APPROVED").length} / {active.maxTeams}
                    {" · "}Pending: {teams.filter((team) => team.status === "PENDING").length}
                  </p>
                  <div className="space-y-2">
                    {teams.map((tm) => (
                      <div key={tm.id} className="flex flex-col gap-3 rounded-lg border border-[#2a352e] bg-[#141b16] p-3 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <span className="font-semibold">{tm.teamName}</span>
                          <span className="ml-2 text-xs text-slate-400">{tm.squadCode || "Manual"} • {tm.status}</span>
                          <span className="ml-2 inline-flex rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-300">
                            {tm.groupName || "Unassigned"}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`Group for ${tm.teamName}`}
                            value={tm.groupName || ""}
                            onChange={(event) => handleTeamGroupChange(tm, event.target.value)}
                            className="min-w-32 rounded border border-[#354239] bg-[#0B1117] px-2 py-1 text-xs"
                          >
                            <option value="" disabled>Assign group</option>
                            {groupOptions.map((group) => <option key={group} value={group}>{group}</option>)}
                          </select>
                          {tm.status === "PENDING" && (
                            <>
                            <button onClick={() => handleTeamDecision(tm.id, "APPROVED")} className="rounded bg-emerald-500 px-3 py-1 text-xs font-bold text-slate-950">Approve</button>
                            <button onClick={() => handleTeamDecision(tm.id, "REJECTED")} className="rounded bg-red-500/20 px-3 py-1 text-xs text-red-300">Reject</button>
                            </>
                          )}
                          <button onClick={() => handleRemoveTeam(tm)} className="rounded border border-red-500/40 px-3 py-1 text-xs text-red-300 hover:bg-red-500/10">
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {workspaceTab === "fixtures" && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button onClick={handleGenerateFixtures} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950">
                      Auto-Generate Fixtures
                    </button>
                    <div className="max-w-full overflow-x-auto rounded-lg border border-[#2a352e] bg-[#141b16] p-1">
                      <div className="flex min-w-max gap-1">
                        {fixtureTabs.map((tab) => (
                        <button key={tab.value} onClick={() => setFixtureFilter(tab.value)} className={`whitespace-nowrap rounded px-3 py-1 text-xs font-bold ${fixtureFilter === tab.value ? "bg-emerald-500 text-slate-950" : "text-slate-400"}`}>
                          {tab.label}
                        </button>
                      ))}
                      </div>
                    </div>
                  </div>
                  {!visibleFixtures.length ? (
                    <p className="rounded-lg border border-[#2a352e] bg-[#141b16] p-4 text-sm text-slate-400">
                      No fixtures in this stage yet.
                    </p>
                  ) : <div className="grid gap-4 md:grid-cols-2">
                    {visibleFixtures.map((f) => (
                      <TournamentFixtureCard
                        key={f.id}
                        fixture={f}
                        tournamentName={active.name}
                        tournamentCode={active.tournamentCode || "ELV"}
                        teams={teams.filter((t) => t.status === "APPROVED")}
                        onSwap={handleSwapFixture}
                        onSaveScore={handleSaveScore}
                      />
                    ))}
                  </div>}
                </div>
              )}

              {workspaceTab === "standings" && (
                <div className="rounded-xl border border-[#2a352e] bg-[#141b16] overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#2a352e] bg-[#0B1117] text-xs uppercase text-slate-400">
                      <tr>
                        <th className="p-3">Team</th><th className="p-3">Group</th><th className="p-3">P</th>
                        <th className="p-3">W</th><th className="p-3">D</th><th className="p-3">L</th>
                        <th className="p-3">GD</th><th className="p-3">Pts</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#2a352e]">
                      {standings.map((s) => (
                        <tr key={s.teamId}>
                          <td className="p-3 font-semibold">{s.teamName}</td>
                          <td className="p-3 text-xs text-slate-400">{s.groupName || "—"}</td>
                          <td className="p-3">{s.played}</td><td className="p-3">{s.won}</td>
                          <td className="p-3">{s.drawn}</td><td className="p-3">{s.lost}</td>
                          <td className="p-3">{s.goalDiff}</td>
                          <td className="p-3 font-bold text-emerald-400">{s.points}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {workspaceTab === "scorers" && (
                <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-4 space-y-2">
                  {scorers.length === 0 ? (
                    <p className="text-sm text-slate-400">No goal scorers recorded yet.</p>
                  ) : (
                    scorers.map((p) => (
                      <div key={p.userId} className="flex justify-between rounded-lg bg-[#0B1117] p-3 text-sm">
                        <span>{p.displayName || p.username} <span className="text-xs text-slate-400">({p.playerUuid})</span></span>
                        <span className="font-bold text-emerald-400">{p.goals}G • {p.assists}A</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}