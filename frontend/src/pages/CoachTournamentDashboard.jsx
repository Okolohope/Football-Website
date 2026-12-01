import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getTournament } from "../services/coach";
import { coachApi } from "../services/elevnApi";
import { downloadFixtureCardAsImage } from "../utils/fixtureImageExport";
import "./CoachTournamentDashboard.css";

const tournamentIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const dashboardSections = [
  { id: "overview", label: "Overview" },
  { id: "teams", label: "Teams & Registration" },
  { id: "fixtures", label: "Fixtures" },
  { id: "results", label: "Results" },
  { id: "standings", label: "Standings" },
  { id: "statistics", label: "Top Scorers & Statistics" },
  { id: "staff", label: "Staff & Permissions" },
  { id: "settings", label: "Settings" },
];

const unavailableDescriptions = {
  staff: "Tournament staff management is coming soon. Planned roles include Tournament Owner, Tournament Administrator, Statistics Manager, and Match Official.",
  settings: "Tournament-specific settings are coming soon.",
};

function formatDate(value) {
  if (!value) return "Not provided";
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return "Not provided";
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function formatDateTime(value) {
  if (!value) return "Not returned by the service";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not returned by the service";
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function getLifecycleLabel(status) {
  return {
    draft: "Draft",
    published: "Published",
    in_progress: "In Progress",
    completed: "Completed",
    archived: "Archived",
  }[status] || status || "Unknown";
}

function isTournamentNotFound(errorMessage) {
  return /tournament not found|http 404|valid uuid/i.test(errorMessage);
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
  });
  const [scoreForm, setScoreForm] = useState({
    homeScore: fixture.homeScore ?? 0,
    awayScore: fixture.awayScore ?? 0,
  });

  return (
    <div className="rounded-xl border border-emerald-500/20 bg-[#141b16] p-4 space-y-3 text-slate-100">
      <div ref={cardRef} className="rounded-lg border border-emerald-500/30 bg-[#0B1117] p-4">
        <div className="flex items-center justify-between text-[11px] uppercase tracking-widest text-emerald-400">
          <span>{tournamentName} • {fixture.groupName || fixture.stage || "Match"}</span>
          <span>{tournamentCode}</span>
        </div>
        <div className="my-4 flex items-center justify-between gap-2 text-center">
          <div className="flex-1 text-base font-bold text-white">{fixture.homeTeamName}</div>
          <div className="rounded bg-emerald-500/15 px-3 py-1 text-sm font-extrabold text-emerald-300">
            {fixture.status === "COMPLETED" ? `${fixture.homeScore} - ${fixture.awayScore}` : "VS"}
          </div>
          <div className="flex-1 text-base font-bold text-white">{fixture.awayTeamName}</div>
        </div>
        <div className="flex items-center justify-between border-t border-white/10 pt-2 text-[11px] text-slate-400">
          <span>{fixture.kickoffAt ? new Date(fixture.kickoffAt).toLocaleString() : "Kickoff TBD"} • {fixture.venue || "Venue TBD"}</span>
          <span className="font-bold tracking-widest text-emerald-400">ELEVN</span>
        </div>
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={() => downloadFixtureCardAsImage(cardRef, `${tournamentCode}-${fixture.homeTeamName}-vs-${fixture.awayTeamName}`)}
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300"
        >
          Download Image
        </button>
        <button
          type="button"
          onClick={() => { setEditing((v) => !v); setScoring(false); }}
          className="rounded-lg bg-white/10 px-2.5 py-1 text-xs font-semibold text-slate-200"
        >
          Swap / Edit
        </button>
        <button
          type="button"
          onClick={() => { setScoring((v) => !v); setEditing(false); }}
          className="rounded-lg bg-emerald-500 px-2.5 py-1 text-xs font-bold text-slate-950"
        >
          Enter Score
        </button>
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
          <button
            type="button"
            onClick={async () => { await onSwap(fixture.id, swapForm); setEditing(false); }}
            className="md:col-span-2 rounded bg-emerald-500 py-1.5 text-xs font-bold text-slate-950"
          >
            Save Matchup Changes
          </button>
        </div>
      )}

      {scoring && (
        <div className="flex items-center gap-2 rounded-lg bg-[#0B1117] p-3">
          <input type="number" min="0" value={scoreForm.homeScore} onChange={(e) => setScoreForm({ ...scoreForm, homeScore: Number(e.target.value) })} className="w-16 rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-center text-sm" />
          <span className="text-xs text-slate-400">vs</span>
          <input type="number" min="0" value={scoreForm.awayScore} onChange={(e) => setScoreForm({ ...scoreForm, awayScore: Number(e.target.value) })} className="w-16 rounded border border-[#354239] bg-[#141b16] px-2 py-1 text-center text-sm" />
          <button
            type="button"
            onClick={async () => { await onSaveScore(fixture.id, scoreForm); setScoring(false); }}
            className="ml-auto rounded bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950"
          >
            Save Final Score
          </button>
        </div>
      )}
    </div>
  );
}

function CoachTournamentDashboard({ tournamentId, getToken }) {
  const hasValidTournamentId = tournamentIdPattern.test(tournamentId);
  const [tournament, setTournament] = useState(null);
  const [activeSection, setActiveSection] = useState("overview");
  const [isLoading, setIsLoading] = useState(hasValidTournamentId);
  const [isNotFound, setIsNotFound] = useState(!hasValidTournamentId);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);

  // Live workspace data
  const [teams, setTeams] = useState([]);
  const [fixtures, setFixtures] = useState([]);
  const [standings, setStandings] = useState([]);
  const [scorers, setScorers] = useState([]);
  const [manualTeam, setManualTeam] = useState({ squadCode: "", manualTeamName: "", groupName: "" });
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");

  const refreshWorkspace = useCallback(async () => {
    if (!hasValidTournamentId) return;
    try {
      const [tRes, fRes, sRes, scRes] = await Promise.all([
        coachApi.get(`/api/coach/tournaments/${tournamentId}/teams`, getToken).catch(() => ({ items: [] })),
        coachApi.get(`/api/coach/tournaments/${tournamentId}/fixtures`, getToken).catch(() => ({ items: [] })),
        coachApi.get(`/api/coach/tournaments/${tournamentId}/standings`, getToken).catch(() => ({ items: [] })),
        coachApi.get(`/api/coach/tournaments/${tournamentId}/top-scorers`, getToken).catch(() => ({ items: [] })),
      ]);
      setTeams(tRes.items || []);
      setFixtures(fRes.items || []);
      setStandings(sRes.items || []);
      setScorers(scRes.items || []);
    } catch (e) {
      setActionError(e.message);
    }
  }, [getToken, hasValidTournamentId, tournamentId]);

  useEffect(() => {
    if (!hasValidTournamentId) return undefined;

    let active = true;
    const loadTournament = async () => {
      try {
        const token = await getToken();
        const result = await getTournament(tournamentId, token);
        if (active) setTournament(result);
        await refreshWorkspace();
      } catch (requestError) {
        if (active) {
          const message = requestError.message || "Tournament details could not be loaded.";
          if (isTournamentNotFound(message)) {
            setIsNotFound(true);
          } else {
            setError(message);
          }
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };

    loadTournament();
    return () => {
      active = false;
    };
  }, [getToken, hasValidTournamentId, refreshWorkspace, retryCount, tournamentId]);

  const retryLoading = () => {
    setTournament(null);
    setIsNotFound(false);
    setError("");
    setIsLoading(true);
    setRetryCount((current) => current + 1);
  };

  const refreshTournamentBanner = async () => {
    const token = await getToken();
    const refreshedTournament = await getTournament(tournamentId, token);
    setTournament(refreshedTournament);
    return refreshedTournament.bannerUrl || null;
  };

  async function handleAddManualTeam(e) {
    e.preventDefault();
    setActionError("");
    setNotice("");
    try {
      await coachApi.post(`/api/coach/tournaments/${tournamentId}/teams/manual`, manualTeam, getToken);
      setManualTeam({ squadCode: "", manualTeamName: "", groupName: "" });
      await refreshWorkspace();
      setNotice("Team added and approved!");
    } catch (e) {
      setActionError(e.message);
    }
  }

  async function handleTeamDecision(teamId, status) {
    setActionError("");
    try {
      await coachApi.patch(`/api/coach/tournaments/${tournamentId}/teams/${teamId}`, { status }, getToken);
      await refreshWorkspace();
      setNotice(`Team marked as ${status}.`);
    } catch (e) {
      setActionError(e.message);
    }
  }

  async function handleGenerateFixtures() {
    setActionError("");
    setNotice("");
    try {
      const res = await coachApi.post(`/api/coach/tournaments/${tournamentId}/fixtures/generate`, {}, getToken);
      await refreshWorkspace();
      setNotice(`Generated ${res.generatedCount || 0} fixtures!`);
    } catch (e) {
      setActionError(e.message);
    }
  }

  async function handleSwapFixture(fixtureId, payload) {
    setActionError("");
    try {
      await coachApi.patch(`/api/coach/tournaments/${tournamentId}/fixtures/${fixtureId}`, payload, getToken);
      await refreshWorkspace();
      setNotice("Fixture updated!");
    } catch (e) {
      setActionError(e.message);
    }
  }

  async function handleSaveScore(fixtureId, payload) {
    setActionError("");
    try {
      await coachApi.patch(`/api/coach/tournaments/${tournamentId}/fixtures/${fixtureId}/result`, payload, getToken);
      await refreshWorkspace();
      setNotice("Match score saved — standings updated!");
    } catch (e) {
      setActionError(e.message);
    }
  }

  if (isLoading) {
    return (
      <TournamentDashboardState
        title="Loading tournament"
        message="Retrieving the saved tournament details..."
        backHref="/coach/tournaments"
      />
    );
  }

  if (isNotFound) {
    return (
      <TournamentDashboardState
        title="Tournament not found"
        message="This tournament could not be found, or you do not have access to it."
        backHref="/coach/tournaments"
      />
    );
  }

  if (error || !tournament) {
    return (
      <TournamentDashboardState
        title="Tournament unavailable"
        message={error || "Tournament details could not be loaded."}
        backHref="/coach/tournaments"
        onRetry={retryLoading}
      />
    );
  }

  const activeSectionLabel = dashboardSections.find(
    (section) => section.id === activeSection,
  )?.label;
  const completedFixtures = fixtures.filter((f) => f.status === "COMPLETED");
  const approvedTeams = teams.filter((t) => t.status === "APPROVED");

  return (
    <section
      className="coach-tournament-dashboard"
      aria-labelledby="coach-tournament-dashboard-title"
    >
      <div className="coach-tournament-dashboard__topline">
        <Link className="coach-tournament-dashboard__back-link" to="/coach/tournaments">
          <span aria-hidden="true">←</span> All tournaments
        </Link>
        <span className="coach-tournament-dashboard__eyebrow">TOURNAMENT WORKSPACE</span>
      </div>

      <header className="coach-tournament-dashboard__header">
        <div>
          <p className="coach-tournament-dashboard__eyebrow">{activeSectionLabel}</p>
          <h1 id="coach-tournament-dashboard-title">{tournament.name}</h1>
          <p className="coach-tournament-dashboard__intro">
            Manage this tournament from its dedicated workspace.
          </p>
        </div>
        <span
          className={`coach-tournament-dashboard__lifecycle is-${tournament.status}`}
          aria-label={`Tournament status: ${getLifecycleLabel(tournament.status)}`}
        >
          {getLifecycleLabel(tournament.status)}
        </span>
      </header>

      <nav className="coach-tournament-dashboard__navigation" aria-label="Tournament sections">
        {dashboardSections.map((section) => (
          <button
            type="button"
            key={section.id}
            className={activeSection === section.id ? "is-active" : ""}
            aria-pressed={activeSection === section.id}
            onClick={() => setActiveSection(section.id)}
          >
            {section.label}
          </button>
        ))}
      </nav>

      {notice && (
        <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">
          {notice}
        </div>
      )}
      {actionError && (
        <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">
          {actionError}
        </div>
      )}

      {activeSection === "overview" && (
        <TournamentOverview
          tournament={tournament}
          onRefreshBanner={refreshTournamentBanner}
        />
      )}

      {activeSection === "teams" && (
        <div className="space-y-4 text-slate-100">
          <form onSubmit={handleAddManualTeam} className="grid gap-3 rounded-xl border border-[#2a352e] bg-[#141b16] p-4 md:grid-cols-4">
            <input
              placeholder="Squad ID (SE-xxxx)"
              value={manualTeam.squadCode}
              onChange={(e) => setManualTeam({ ...manualTeam, squadCode: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm text-white"
            />
            <input
              placeholder="Or Manual Team Name"
              value={manualTeam.manualTeamName}
              onChange={(e) => setManualTeam({ ...manualTeam, manualTeamName: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm text-white"
            />
            <input
              placeholder="Group (optional)"
              value={manualTeam.groupName}
              onChange={(e) => setManualTeam({ ...manualTeam, groupName: e.target.value })}
              className="rounded-lg border border-[#354239] bg-[#0B1117] px-3 py-2 text-sm text-white"
            />
            <button type="submit" className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950">
              Add Team
            </button>
          </form>

          {teams.length === 0 ? (
            <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-6 text-center text-sm text-slate-400">
              No teams registered yet. Add a squad by Squad ID or enter a manual team name above.
            </div>
          ) : (
            <div className="space-y-2">
              {teams.map((tm) => (
                <div key={tm.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#2a352e] bg-[#141b16] p-3">
                  <div>
                    <span className="font-semibold text-white">{tm.teamName}</span>
                    <span className="ml-2 text-xs text-slate-400">
                      {tm.squadCode || "Manual"} • {tm.groupName || "Unassigned"} • {tm.status}
                    </span>
                  </div>
                  {tm.status === "PENDING" && (
                    <div className="flex gap-2">
                      <button type="button" onClick={() => handleTeamDecision(tm.id, "APPROVED")} className="rounded bg-emerald-500 px-3 py-1 text-xs font-bold text-slate-950">
                        Approve
                      </button>
                      <button type="button" onClick={() => handleTeamDecision(tm.id, "REJECTED")} className="rounded bg-red-500/20 px-3 py-1 text-xs text-red-300">
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeSection === "fixtures" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-400">
              Approved teams: <strong className="text-white">{approvedTeams.length}</strong>
            </p>
            <button type="button" onClick={handleGenerateFixtures} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950">
              Auto-Generate Fixtures
            </button>
          </div>
          {fixtures.length === 0 ? (
            <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-6 text-center text-sm text-slate-400">
              No fixtures yet. Approve at least 2 teams and click Auto-Generate Fixtures.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {fixtures.map((f) => (
                <TournamentFixtureCard
                  key={f.id}
                  fixture={f}
                  tournamentName={tournament.name}
                  tournamentCode={tournament.tournamentCode || "ELV"}
                  teams={approvedTeams}
                  onSwap={handleSwapFixture}
                  onSaveScore={handleSaveScore}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {activeSection === "results" && (
        <div className="space-y-4">
          {completedFixtures.length === 0 ? (
            <div className="rounded-xl border border-[#2a352e] bg-[#141b16] p-6 text-center text-sm text-slate-400">
              No completed match results yet. Enter scores from the Fixtures tab.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {completedFixtures.map((f) => (
                <TournamentFixtureCard
                  key={f.id}
                  fixture={f}
                  tournamentName={tournament.name}
                  tournamentCode={tournament.tournamentCode || "ELV"}
                  teams={approvedTeams}
                  onSwap={handleSwapFixture}
                  onSaveScore={handleSaveScore}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {activeSection === "standings" && (
        <div className="overflow-x-auto rounded-xl border border-[#2a352e] bg-[#141b16] text-slate-100">
          {standings.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-400">
              Standings will appear once teams are approved and match scores are recorded.
            </div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#2a352e] bg-[#0B1117] text-xs uppercase text-slate-400">
                <tr>
                  <th className="p-3">Team</th>
                  <th className="p-3">Group</th>
                  <th className="p-3">P</th>
                  <th className="p-3">W</th>
                  <th className="p-3">D</th>
                  <th className="p-3">L</th>
                  <th className="p-3">GD</th>
                  <th className="p-3">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2a352e]">
                {standings.map((s) => (
                  <tr key={s.teamId}>
                    <td className="p-3 font-semibold">{s.teamName}</td>
                    <td className="p-3 text-xs text-slate-400">{s.groupName || "—"}</td>
                    <td className="p-3">{s.played}</td>
                    <td className="p-3">{s.won}</td>
                    <td className="p-3">{s.drawn}</td>
                    <td className="p-3">{s.lost}</td>
                    <td className="p-3">{s.goalDiff}</td>
                    <td className="p-3 font-bold text-emerald-400">{s.points}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {activeSection === "statistics" && (
        <div className="space-y-2 rounded-xl border border-[#2a352e] bg-[#141b16] p-4 text-slate-100">
          {scorers.length === 0 ? (
            <p className="p-2 text-center text-sm text-slate-400">No goal scorers recorded yet.</p>
          ) : (
            scorers.map((p) => (
              <div key={p.userId} className="flex justify-between rounded-lg bg-[#0B1117] p-3 text-sm">
                <span>
                  {p.displayName || p.username}{" "}
                  <span className="text-xs text-slate-400">({p.playerUuid})</span>
                </span>
                <span className="font-bold text-emerald-400">
                  {p.goals}G • {p.assists}A
                </span>
              </div>
            ))
          )}
        </div>
      )}

      {(activeSection === "staff" || activeSection === "settings") && (
        <UnavailableSection
          title={activeSectionLabel}
          message={unavailableDescriptions[activeSection]}
        />
      )}
    </section>
  );
}

function TournamentOverview({ tournament, onRefreshBanner }) {
  const bannerUrl = typeof tournament.bannerUrl === "string" && tournament.bannerUrl
    ? tournament.bannerUrl
    : null;
  const [bannerRefreshAttemptedFor, setBannerRefreshAttemptedFor] = useState(null);
  const [bannerLoadFailed, setBannerLoadFailed] = useState(false);
  const [isRefreshingBanner, setIsRefreshingBanner] = useState(false);

  const handleBannerError = async () => {
    if (bannerRefreshAttemptedFor === tournament.id) {
      setBannerLoadFailed(true);
      return;
    }

    setBannerRefreshAttemptedFor(tournament.id);
    setIsRefreshingBanner(true);
    try {
      const refreshedUrl = await onRefreshBanner();
      if (!refreshedUrl || refreshedUrl === bannerUrl) {
        setBannerLoadFailed(true);
      }
    } catch {
      setBannerLoadFailed(true);
    } finally {
      setIsRefreshingBanner(false);
    }
  };

  return (
    <div className="coach-tournament-dashboard__overview">
      <section className="coach-tournament-dashboard__panel coach-tournament-dashboard__banner-panel">
        <div className="coach-tournament-dashboard__panel-heading">
          <div>
            <p className="coach-tournament-dashboard__eyebrow">TOURNAMENT OVERVIEW</p>
            <h2>{tournament.name}</h2>
          </div>
        </div>
        {bannerUrl && !bannerLoadFailed ? (
          <img
            className="coach-tournament-dashboard__banner"
            src={bannerUrl}
            alt={`${tournament.name} banner`}
            onError={handleBannerError}
          />
        ) : (
          <p className="coach-tournament-dashboard__banner-empty">
            {tournament.bannerKey
              ? "The tournament banner could not be loaded. Refresh tournament details to try again."
              : "No tournament banner is available."}
          </p>
        )}
        {isRefreshingBanner && (
          <p className="coach-tournament-dashboard__banner-empty" role="status">
            Refreshing the secure banner link...
          </p>
        )}
      </section>

      <section className="coach-tournament-dashboard__panel">
        <h2>Tournament Information</h2>
        <div className="coach-tournament-dashboard__information-grid">
          <InformationItem
            label="Description"
            value={tournament.description}
            isWide
          />
          <InformationItem label="Location" value={tournament.location} />
          <InformationItem label="Age category" value={tournament.ageCategory} />
          <InformationItem label="Tournament format" value={tournament.format} />
          <InformationItem label="Start date" value={formatDate(tournament.startDate)} />
          <InformationItem label="End date" value={formatDate(tournament.endDate)} />
          <InformationItem
            label="Registration deadline"
            value={formatDate(tournament.registrationDeadline)}
          />
          <InformationItem
            label="Maximum team capacity"
            value={Number.isInteger(tournament.maxTeams)
              ? `${tournament.maxTeams} teams`
              : null}
          />
          <InformationItem label="Organizer contact" value={tournament.organizerContact} />
          <InformationItem label="Created" value={formatDateTime(tournament.createdAt)} />
        </div>
      </section>
    </div>
  );
}

function InformationItem({ label, value, isWide = false }) {
  const displayValue = typeof value === "string" && value.trim()
    ? value
    : "Not provided";

  return (
    <div className={`coach-tournament-dashboard__information-item${isWide ? " is-wide" : ""}`}>
      <span>{label}</span>
      <strong>{displayValue}</strong>
    </div>
  );
}

function UnavailableSection({ title, message }) {
  return (
    <section className="coach-tournament-dashboard__placeholder">
      <span className="coach-tournament-dashboard__placeholder-mark" aria-hidden="true">✦</span>
      <p className="coach-tournament-dashboard__eyebrow">COMING SOON</p>
      <h2>{title}</h2>
      <p>{message}</p>
      <span className="coach-tournament-dashboard__placeholder-note">
        No data or actions are available in this section yet.
      </span>
    </section>
  );
}

function TournamentDashboardState({ title, message, backHref, onRetry }) {
  return (
    <section className="coach-tournament-dashboard__state" aria-live="polite">
      <p className="coach-tournament-dashboard__eyebrow">TOURNAMENT WORKSPACE</p>
      <h1>{title}</h1>
      <p>{message}</p>
      <div className="coach-tournament-dashboard__state-actions">
        {onRetry && (
          <button type="button" className="coach-tournament-dashboard__button" onClick={onRetry}>
            Retry
          </button>
        )}
        <Link className="coach-tournament-dashboard__button is-secondary" to={backHref}>
          Back to tournaments
        </Link>
      </div>
    </section>
  );
}

export default CoachTournamentDashboard;